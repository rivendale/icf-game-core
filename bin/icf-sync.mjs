#!/usr/bin/env node
/**
 * Sync clean zero-sibling-dependency TypeScript core modules from icf-game-core/src
 * into <target-repo>/src/core/icf so GitHub Actions CI builds never fail on
 * local `file:` dependency paths. Refuses to overwrite locally modified synced
 * files unless `--force` is passed. Pass `--no-three` for pure 2D Canvas games.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ALL_CORE_FILES = [
  "index.ts",
  "input.ts",
  "renderer.ts",
  "audio.ts",
  "toon.ts",
  "portalShell.ts",
  "mobile.ts",
  "save.ts",
  "sfx.ts",
  "worldMp.ts",
];

function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

const NO_THREE_FORBIDDEN_RE =
  /(?:\bfrom\s+|import\s*\(?\s*|require\s*\(\s*)["'](?:three(?:\/[^"']*)?|\.\/toon(?:\.(?:js|ts))?)["']/;

function stripThreeFromRenderer(raw) {
  const target = 'import { ACESFilmicToneMapping, type ToneMapping } from "three";';
  if (!raw.includes(target)) {
    throw new Error("icf-sync: stripThreeFromRenderer failed to find Three import in renderer.ts");
  }
  const stripped = raw.replace(
    target,
    "const ACESFilmicToneMapping = 4;\ntype ToneMapping = number;"
  );
  if (NO_THREE_FORBIDDEN_RE.test(stripped)) {
    throw new Error("icf-sync: stripThreeFromRenderer left a residual Three import in renderer.ts");
  }
  return stripped;
}

function stripToonFromIndex(raw) {
  const re = /\nexport\s+(?:\{[^}]*\}|\*)\s+from\s+["']\.\/toon(?:\.(?:js|ts))?["'];?\n?/;
  if (!re.test(raw)) {
    throw new Error("icf-sync: stripToonFromIndex failed to find toon export in index.ts");
  }
  const stripped = raw.replace(re, "\n");
  if (NO_THREE_FORBIDDEN_RE.test(stripped)) {
    throw new Error("icf-sync: stripToonFromIndex left a residual toon reference in index.ts");
  }
  return stripped;
}

function assertNotSymlink(filePath) {
  try {
    if (fs.lstatSync(filePath).isSymbolicLink()) {
      throw new Error(`Refusing symlink destination in icf-sync: ${filePath}`);
    }
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return;
    }
    throw err;
  }
}

function writeNoFollowUtf8(filePath, text) {
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_TRUNC |
    (fs.constants.O_NOFOLLOW ?? 0);
  const fd = fs.openSync(filePath, flags, 0o644);
  try {
    fs.writeFileSync(fd, text, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function assertContainedRealPath(rootReal, destPath) {
  const rel = path.relative(rootReal, fs.realpathSync(destPath));
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Destination escapes target repository: ${destPath}`);
  }
}

function main() {
  const args = process.argv.slice(2);
  let tsExt = false;
  let noThree = false;
  let force = false;
  const positional = [];
  for (const a of args) {
    if (a === "--ts-ext") tsExt = true;
    else if (a === "--no-three") noThree = true;
    else if (a === "--force") force = true;
    else if (a === "--help" || a === "-h") {
      console.log("Usage: icf-sync <target-repo-dir> [--ts-ext] [--no-three] [--force]");
      process.exit(0);
    } else if (a.startsWith("-")) {
      console.error(`Unknown flag: ${a}`);
      process.exit(2);
    } else {
      positional.push(a);
    }
  }
  if (positional.length !== 1 || !positional[0]) {
    console.error("Usage: icf-sync <target-repo-dir> [--ts-ext] [--no-three] [--force]");
    process.exit(2);
  }
  const targetRepo = positional[0];
  const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
  const repoAbs = path.resolve(targetRepo);
  assertNotSymlink(repoAbs);
  const srcSub = path.join(repoAbs, "src");
  const coreSub = path.join(srcSub, "core");
  const outDir = path.join(coreSub, "icf");
  for (const d of [srcSub, coreSub, outDir]) {
    assertNotSymlink(d);
  }

  const manifestPath = path.join(outDir, ".icf-manifest.json");
  assertNotSymlink(manifestPath);
  const prevManifestRaw = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, "utf8") : null;
  const prevManifest = prevManifestRaw !== null ? JSON.parse(prevManifestRaw) : {};

  const files = noThree ? ALL_CORE_FILES.filter((f) => f !== "toon.ts") : ALL_CORE_FILES;
  const header = "// Synced from @icf/game-core via icf-sync. Do not edit manually without upstreaming.\n";
  const pendingWrites = [];
  const nextManifest = {};
  const backups = new Map();

  for (const file of files) {
    let raw = fs.readFileSync(path.join(srcDir, file), "utf8");
    if (noThree && file === "renderer.ts") raw = stripThreeFromRenderer(raw);
    if (noThree && file === "index.ts") raw = stripToonFromIndex(raw);
    const content = tsExt
      ? raw.replace(/from "\.\/([A-Za-z0-9_]+)\.js";/g, 'from "./$1.ts";')
      : raw;
    if (noThree && NO_THREE_FORBIDDEN_RE.test(content)) {
      throw new Error(`icf-sync: module ${file} retains forbidden three/toon dependency under --no-three`);
    }
    const fullText = header + content;
    const dest = path.join(outDir, file);
    assertNotSymlink(dest);
    const exists = fs.existsSync(dest);
    const existingText = exists ? fs.readFileSync(dest, "utf8") : null;
    backups.set(dest, existingText);
    if (!force && existingText !== null) {
      const recordedHash = prevManifest[file];
      const existingHash = sha256(existingText);
      if (existingText !== fullText && (!recordedHash || existingHash !== recordedHash)) {
        throw new Error(
          `Refusing to overwrite locally modified ${dest}. Re-run with --force to replace.`
        );
      }
    }
    pendingWrites.push({ dest, fullText });
    nextManifest[file] = sha256(fullText);
  }

  const staleToon = path.join(outDir, "toon.ts");
  assertNotSymlink(staleToon);
  let removeStaleToon = false;
  if (noThree && fs.existsSync(staleToon)) {
    const existingToon = fs.readFileSync(staleToon, "utf8");
    backups.set(staleToon, existingToon);
    const recordedToon = prevManifest["toon.ts"];
    if (!force && (!recordedToon || sha256(existingToon) !== recordedToon)) {
      throw new Error(
        `Refusing to remove locally modified ${staleToon} under --no-three. Re-run with --force to replace.`
      );
    }
    removeStaleToon = true;
  }

  const createdDirs = [];
  const ensureTrackedDir = (dirPath) => {
    const missing = [];
    let cur = dirPath;
    while (!fs.existsSync(cur)) {
      missing.push(cur);
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    if (missing.length > 0) {
      fs.mkdirSync(dirPath, { recursive: true });
      for (let i = missing.length - 1; i >= 0; i -= 1) {
        createdDirs.push(missing[i]);
      }
    }
  };

  backups.set(manifestPath, prevManifestRaw);
  try {
    ensureTrackedDir(repoAbs);
    const repoReal = fs.realpathSync(repoAbs);
    ensureTrackedDir(outDir);
    assertContainedRealPath(repoReal, outDir);
    for (const { dest, fullText } of pendingWrites) {
      assertNotSymlink(dest);
      writeNoFollowUtf8(dest, fullText);
    }
    if (removeStaleToon) {
      assertNotSymlink(staleToon);
      fs.unlinkSync(staleToon);
    }
    assertNotSymlink(manifestPath);
    writeNoFollowUtf8(manifestPath, JSON.stringify(nextManifest, null, 2) + "\n");
  } catch (err) {
    for (const [filePath, prevText] of backups.entries()) {
      try {
        assertNotSymlink(filePath);
        if (prevText === null) {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } else {
          writeNoFollowUtf8(filePath, prevText);
        }
      } catch {
        // best-effort rollback
      }
    }
    for (let i = createdDirs.length - 1; i >= 0; i -= 1) {
      try {
        if (fs.existsSync(createdDirs[i]) && fs.readdirSync(createdDirs[i]).length === 0) {
          fs.rmdirSync(createdDirs[i]);
        }
      } catch {
        // best-effort cleanup
      }
    }
    throw err;
  }
  console.log(JSON.stringify({ ok: true, outDir, noThree, synced: files }, null, 2));
}

main();
