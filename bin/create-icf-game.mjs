#!/usr/bin/env node
/**
 * Scaffold a new ICF Games Vite + TypeScript repository with @icf/game-core synced,
 * Three.js r188 (or 2D Canvas), SHA-pinned CI workflow, OG/manifest/legal baseline,
 * and passing starter Vitest suite.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// npm package naming rules: URL-safe lowercase characters only, <= 214 chars, no leading '.'/'_', no '~', not reserved or Node builtin.
const VALID_PKG_NAME_RE =
  /^(?:@[a-z0-9-][a-z0-9._-]*\/)?[a-z0-9-][a-z0-9._-]*$/;
const BANNED_PKG_NAMES = new Set([
  "node_modules",
  "favicon.ico",
  ...builtinModules.map((m) => m.replace(/^node:/, "")),
]);

function isValidNpmPackageName(name) {
  return (
    typeof name === "string" &&
    name.length >= 1 &&
    name.length <= 214 &&
    !name.startsWith(".") &&
    !name.startsWith("_") &&
    !BANNED_PKG_NAMES.has(name) &&
    VALID_PKG_NAME_RE.test(name)
  );
}

function assertNotSymlinkPath(filePath) {
  try {
    if (fs.lstatSync(filePath).isSymbolicLink()) {
      throw new Error(`Refusing symlink target in create-icf-game: ${filePath}`);
    }
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return;
    }
    throw err;
  }
}

function requireValue(argv, idx, flag) {
  const val = argv[idx];
  if (val === undefined || val === "" || val.startsWith("--")) {
    throw new Error(`Flag ${flag} requires a non-empty value`);
  }
  return val;
}

function parseArgs(argv) {
  const out = { dir: "", name: "", title: "", mode: "3d" };
  let explicitName = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--name") {
      out.name = requireValue(argv, ++i, a);
      explicitName = true;
    } else if (a === "--title") {
      out.title = requireValue(argv, ++i, a);
    } else if (a === "--mode") {
      out.mode = requireValue(argv, ++i, a).toLowerCase();
    } else if (!a.startsWith("-") && !out.dir) {
      out.dir = a;
    } else {
      throw new Error(`Unknown arg: ${a}`);
    }
  }
  if (!out.dir) {
    throw new Error(
      "Usage: create-icf-game <target-dir> [--name slug] [--title Title] [--mode 3d|2d]"
    );
  }
  if (out.mode !== "3d" && out.mode !== "2d") {
    throw new Error(`Invalid --mode "${out.mode}": expected "3d" or "2d".`);
  }
  if (!explicitName) {
    const derived = path
      .basename(path.resolve(out.dir))
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    out.name = derived && isValidNpmPackageName(derived) ? derived : "icf-game";
  } else if (!isValidNpmPackageName(out.name)) {
    throw new Error(
      `Invalid --name "${out.name}": must be a valid npm package name (<=214 chars, URL-safe lowercase, not reserved).`
    );
  }
  if (!out.title) {
    out.title = out.name.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return out;
}

function cleanupCreatedEntries(createdFiles, createdDirs) {
  for (let i = createdFiles.length - 1; i >= 0; i -= 1) {
    try {
      if (fs.existsSync(createdFiles[i])) fs.unlinkSync(createdFiles[i]);
    } catch {
      // best-effort cleanup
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
}

function main() {
  const cfg = parseArgs(process.argv.slice(2));
  const root = path.resolve(cfg.dir);
  assertNotSymlinkPath(root);
  const existedBefore = fs.existsSync(root);
  if (existedBefore && fs.readdirSync(root).length > 0) {
    throw new Error(`Target directory is non-empty: ${root}`);
  }
  const syncBin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "icf-sync.mjs");
  const safeTitle = escapeHtml(cfg.title);
  const createdFiles = [];
  const createdDirs = [];
  const ensureDir = (dirPath) => {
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
  const write = (file, text) => {
    ensureDir(path.dirname(file));
    createdFiles.push(file);
    fs.writeFileSync(file, text, "utf8");
  };

  try {
    ensureDir(path.join(root, "src/core/icf"));

  const deps = cfg.mode === "3d" ? { three: "0.188.0" } : {};
  const devDeps = {
    ...(cfg.mode === "3d" ? { "@types/three": "0.188.0" } : {}),
    typescript: "~5.8.0",
    vite: "^6.2.0",
    vitest: "^3.0.9",
  };

  write(
    path.join(root, "package.json"),
    JSON.stringify(
      {
        name: cfg.name,
        version: "0.1.0",
        private: true,
        type: "module",
        scripts: {
          dev: "vite",
          typecheck: "tsc --noEmit",
          test: "vitest run",
          build: "tsc --noEmit && vite build",
          preview: "vite preview",
        },
        dependencies: deps,
        devDependencies: devDeps,
      },
      null,
      2
    ) + "\n"
  );

  write(
    path.join(root, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          lib: ["ES2022", "DOM", "DOM.Iterable"],
          strict: true,
          noUncheckedIndexedAccess: true,
          noEmit: true,
          skipLibCheck: true,
          isolatedModules: true,
        },
        include: ["src", "tests"],
      },
      null,
      2
    ) + "\n"
  );

  write(
    path.join(root, "index.html"),
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>${safeTitle} — ICF Games</title>
  <meta name="description" content="${safeTitle} — playable browser game by ICF Games." />
  <meta property="og:title" content="${safeTitle}" />
  <meta property="og:type" content="website" />
  <meta name="twitter:card" content="summary_large_image" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <link rel="manifest" href="/site.webmanifest" />
</head>
<body style="margin:0;overflow:hidden;background:#0e141b;color:#f4f1ea;font-family:system-ui,sans-serif">
  <canvas id="game" style="display:block;width:100vw;height:100dvh;touch-action:none"></canvas>
  <footer style="position:fixed;right:12px;bottom:8px;font-size:12px;opacity:.75">
    <a href="/privacy.html" style="color:inherit">Privacy</a> · <a href="/tos.html" style="color:inherit">Terms</a>
  </footer>
  <script type="module" src="/src/main.ts"></script>
</body>
</html>
`
  );

  write(
    path.join(root, "public/favicon.svg"),
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#0e141b"/><path d="M18 46 32 14l14 32-14-8z" fill="#e5a93c"/></svg>\n`
  );

  write(
    path.join(root, "public/site.webmanifest"),
    JSON.stringify(
      {
        name: cfg.title,
        short_name: cfg.title,
        start_url: "/",
        display: "standalone",
        background_color: "#0e141b",
        theme_color: "#0e141b",
      },
      null,
      2
    ) + "\n"
  );

  write(
    path.join(root, "public/privacy.html"),
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Privacy — ${safeTitle}</title><h1>Privacy Policy</h1><p>ICF Games titles run locally in your browser without behavioral ad trackers.</p></html>\n`
  );
  write(
    path.join(root, "public/tos.html"),
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Terms — ${safeTitle}</title><h1>Terms of Service</h1><p>Provided as-is by ICF Games.</p></html>\n`
  );

  const mainTs =
    cfg.mode === "3d"
      ? `import { WebGLRenderer, Scene, PerspectiveCamera, Color, Timer, Mesh, BoxGeometry, MeshBasicMaterial } from "three";
import { AdaptiveDprController, FrameClock, InputController, StudioAudioEngine, createRendererConfig } from "./core/icf/index.js";

const canvas = document.getElementById("game") as HTMLCanvasElement;
const renderer = new WebGLRenderer({ canvas, antialias: true });
const cfg = createRendererConfig();
const dpr = new AdaptiveDprController({ maxDpr: cfg.pixelRatio });
renderer.setPixelRatio(dpr.getDpr());
renderer.setSize(window.innerWidth, window.innerHeight, false);

const scene = new Scene();
scene.background = new Color("#111923");
const camera = new PerspectiveCamera(55, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 200);
camera.position.set(0, 2, 5);
const marker = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ color: "#e5a93c" }));
marker.rotation.set(0.4, 0.6, 0);
scene.add(marker);

const input = new InputController({ canvas });
const audio = new StudioAudioEngine();
if (typeof window !== "undefined") {
  input.attach(window, document, canvas);
  audio.attachUnlockListeners(window);
}
const timer = new Timer();
const clock = new FrameClock();
let prevNow = 0;

window.addEventListener("resize", () => {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
  camera.updateProjectionMatrix();
});

function loop(now: number) {
  const frameMs = prevNow > 0 ? Math.max(1, now - prevNow) : 16.67;
  prevNow = now;
  const nextDpr = dpr.recordFrame(frameMs);
  if (Math.abs(nextDpr - renderer.getPixelRatio()) > 0.01) {
    renderer.setPixelRatio(nextDpr);
  }
  clock.stepFromTimer(timer, (dt) => {
    marker.rotation.y += dt * 0.6;
  }, now);
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
`
      : `import { FrameClock, InputController, StudioAudioEngine } from "./core/icf/index.js";

const canvas = document.getElementById("game") as HTMLCanvasElement;
const ctx = canvas.getContext("2d")!;
const input = new InputController({ canvas });
const audio = new StudioAudioEngine();
if (typeof window !== "undefined") {
  input.attach(window, document, canvas);
  audio.attachUnlockListeners(window);
}
const clock = new FrameClock();
let prevMs = performance.now();

function loop(now: number) {
  const dt = Math.max(0, (now - prevMs) / 1000);
  prevMs = now;
  clock.step(dt, () => {});
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  ctx.fillStyle = "#111923";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#e5a93c";
  ctx.fillRect(Math.floor(canvas.width / 2) - 24, Math.floor(canvas.height / 2) - 24, 48, 48);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
`;

  write(path.join(root, "src/main.ts"), mainTs);

  write(
    path.join(root, "tests/smoke.test.ts"),
    `import { describe, expect, it } from "vitest";
import { VirtualStickController, createLegalLinks, createVersionedSaveStore, distanceAttenuatedGain } from "../src/core/icf/index.js";

describe(${JSON.stringify(cfg.name + " core starter")}, () => {
  it("provides COPPA-safe links, stick clamping, attenuation, and save fallback", () => {
    expect(createLegalLinks().trackingEnabled).toBe(false);
    const stick = new VirtualStickController({ radiusPx: 40 });
    stick.start(1, 0, 0);
    stick.move(1, 80, 0);
    expect(stick.getSample().x).toBeCloseTo(1, 5);
    expect(distanceAttenuatedGain(100, 100)).toBe(0);
    const store = createVersionedSaveStore({ storageKey: "k", version: 1, defaultData: () => ({ best: null as number | null }), storage: null });
    expect(store.load().best).toBeNull();
  });
});
`
  );

  write(
    path.join(root, ".github/workflows/ci.yml"),
    `name: CI
on:
  pull_request:
  push:
    branches: [main]

jobs:
  check:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
        with:
          persist-credentials: false
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0
        with:
          node-version: "22"
      - name: Install dependencies
        run: |
          if [ -f package-lock.json ]; then
            npm ci
          else
            npm install --no-audit --no-fund
          fi
      - run: npm run typecheck
      - run: npm test
      - run: npm run build
`
  );

    const syncArgs = cfg.mode === "2d" ? [syncBin, root, "--no-three"] : [syncBin, root];
    execFileSync(process.execPath, syncArgs, { stdio: "inherit" });
    console.log(JSON.stringify({ ok: true, dir: root, mode: cfg.mode }));
  } catch (err) {
    cleanupCreatedEntries(createdFiles, createdDirs);
    throw err;
  }
}

main();
