#!/usr/bin/env node
/**
 * Sync clean zero-sibling-dependency TypeScript core modules from icf-game-core/src
 * into <target-repo>/src/core/icf so GitHub Actions CI builds never fail on
 * local `file:` dependency paths.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CORE_FILES = [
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

function main() {
  const args = process.argv.slice(2);
  const tsExt = args.includes("--ts-ext");
  const filtered = args.filter((a) => !a.startsWith("--"));
  const targetRepo = filtered[0];
  if (!targetRepo) {
    console.error("Usage: icf-sync <target-repo-dir> [--ts-ext]");
    process.exit(2);
  }
  const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
  const outDir = path.resolve(targetRepo, "src/core/icf");
  fs.mkdirSync(outDir, { recursive: true });

  const synced = [];
  for (const file of CORE_FILES) {
    const raw = fs.readFileSync(path.join(srcDir, file), "utf8");
    const content = tsExt
      ? raw.replace(/from "\.\/([A-Za-z0-9_]+)\.js";/g, 'from "./$1.ts";')
      : raw;
    const header = "// Synced from @icf/game-core via icf-sync. Do not edit manually without upstreaming.\n";
    fs.writeFileSync(path.join(outDir, file), header + content, "utf8");
    synced.push(file);
  }
  console.log(JSON.stringify({ ok: true, outDir, synced }, null, 2));
}

main();
