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

function stripThreeFromRenderer(raw) {
  return raw.replace(
    'import { ACESFilmicToneMapping, type ToneMapping } from "three";',
    "const ACESFilmicToneMapping = 4;\ntype ToneMapping = number;"
  );
}

function stripToonFromIndex(raw) {
  return raw.replace(/\nexport \{[^}]*\} from "\.\/toon\.js";\n/, "\n");
}

function main() {
  const args = process.argv.slice(2);
  const tsExt = args.includes("--ts-ext");
  const noThree = args.includes("--no-three");
  const force = args.includes("--force");
  const filtered = args.filter((a) => !a.startsWith("--"));
  const targetRepo = filtered[0];
  if (!targetRepo) {
    console.error("Usage: icf-sync <target-repo-dir> [--ts-ext] [--no-three] [--force]");
    process.exit(2);
  }
  const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
  const outDir = path.resolve(targetRepo, "src/core/icf");
  fs.mkdirSync(outDir, { recursive: true });

  const manifestPath = path.join(outDir, ".icf-manifest.json");
  const prevManifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    : {};

  const files = noThree ? ALL_CORE_FILES.filter((f) => f !== "toon.ts") : ALL_CORE_FILES;
  const header = "// Synced from @icf/game-core via icf-sync. Do not edit manually without upstreaming.\n";
  const pendingWrites = [];
  const nextManifest = {};

  for (const file of files) {
    let raw = fs.readFileSync(path.join(srcDir, file), "utf8");
    if (noThree && file === "renderer.ts") raw = stripThreeFromRenderer(raw);
    if (noThree && file === "index.ts") raw = stripToonFromIndex(raw);
    const content = tsExt
      ? raw.replace(/from "\.\/([A-Za-z0-9_]+)\.js";/g, 'from "./$1.ts";')
      : raw;
    const fullText = header + content;
    const dest = path.join(outDir, file);
    if (!force && fs.existsSync(dest)) {
      const existingText = fs.readFileSync(dest, "utf8");
      const recordedHash = prevManifest[file];
      const existingHash = sha256(existingText);
      if (existingText !== fullText && (!recordedHash || existingHash !== recordedHash)) {
        console.error(
          `Refusing to overwrite locally modified ${dest}. Re-run with --force to replace.`
        );
        process.exit(1);
      }
    }
    pendingWrites.push({ dest, fullText });
    nextManifest[file] = sha256(fullText);
  }

  const staleToon = path.join(outDir, "toon.ts");
  let removeStaleToon = false;
  if (noThree && fs.existsSync(staleToon)) {
    const existingToon = fs.readFileSync(staleToon, "utf8");
    const recordedToon = prevManifest["toon.ts"];
    if (!force && (!recordedToon || sha256(existingToon) !== recordedToon)) {
      console.error(
        `Refusing to remove locally modified ${staleToon} under --no-three. Re-run with --force to replace.`
      );
      process.exit(1);
    }
    removeStaleToon = true;
  }

  for (const { dest, fullText } of pendingWrites) {
    fs.writeFileSync(dest, fullText, "utf8");
  }
  if (removeStaleToon) {
    fs.unlinkSync(staleToon);
  }
  fs.writeFileSync(manifestPath, JSON.stringify(nextManifest, null, 2) + "\n", "utf8");
  console.log(JSON.stringify({ ok: true, outDir, noThree, synced: files }, null, 2));
}

main();
