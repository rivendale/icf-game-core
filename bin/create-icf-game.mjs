#!/usr/bin/env node
/**
 * Scaffold a new ICF Games Vite + TypeScript repository with @icf/game-core synced,
 * Three.js r188 (or 2D Canvas), SHA-pinned CI workflow, OG/manifest/legal baseline,
 * and passing starter Vitest suite.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

function parseArgs(argv) {
  const out = { dir: "", name: "", title: "", mode: "3d" };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--name") out.name = argv[++i] ?? "";
    else if (a === "--title") out.title = argv[++i] ?? "";
    else if (a === "--mode") out.mode = argv[++i] ?? "3d";
    else if (!a.startsWith("--") && !out.dir) out.dir = a;
    else throw new Error(`Unknown arg: ${a}`);
  }
  if (!out.dir) throw new Error("Usage: create-icf-game <target-dir> [--name slug] [--title Title] [--mode 3d|2d]");
  if (!out.name) out.name = path.basename(path.resolve(out.dir)).toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  if (!out.title) out.title = out.name.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return out;
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
}

function main() {
  const cfg = parseArgs(process.argv.slice(2));
  const root = path.resolve(cfg.dir);
  if (fs.existsSync(root) && fs.readdirSync(root).length > 0) {
    throw new Error(`Target directory is non-empty: ${root}`);
  }
  const syncBin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "icf-sync.mjs");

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
  <title>${cfg.title} — ICF Games</title>
  <meta name="description" content="${cfg.title} — playable browser game by ICF Games." />
  <meta property="og:title" content="${cfg.title}" />
  <meta property="og:type" content="website" />
  <meta name="twitter:card" content="summary_large_image" />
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
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Privacy — ${cfg.title}</title><h1>Privacy Policy</h1><p>ICF Games titles run locally in your browser without behavioral ad trackers.</p></html>\n`
  );
  write(
    path.join(root, "public/tos.html"),
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Terms — ${cfg.title}</title><h1>Terms of Service</h1><p>Provided as-is by ICF Games.</p></html>\n`
  );

  const mainTs =
    cfg.mode === "3d"
      ? `import { WebGLRenderer, Scene, PerspectiveCamera, Color, Timer } from "three";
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
camera.position.set(0, 3, 6);

const input = new InputController({ canvas });
const audio = new StudioAudioEngine();
if (typeof window !== "undefined") {
  input.attach(window, document, canvas);
  audio.attachUnlockListeners(window);
}
const timer = new Timer();
const clock = new FrameClock();

window.addEventListener("resize", () => {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
  camera.updateProjectionMatrix();
});

function loop(now: number) {
  clock.stepFromTimer(timer, () => {
    // Fixed simulation step (<= 1/90s)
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
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
`;

  write(path.join(root, "src/main.ts"), mainTs);

  write(
    path.join(root, "tests/smoke.test.ts"),
    `import { describe, expect, it } from "vitest";
import { VirtualStickController, createLegalLinks, createVersionedSaveStore, distanceAttenuatedGain } from "../src/core/icf/index.js";

describe("${cfg.name} core starter", () => {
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
      - uses: actions/checkout@b4ffde65f46336ab88eb53be808477a3936bae11 # v4.1.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@60edb5dd545a775178f52524783378180af0d1f8 # v4.0.2
        with:
          node-version: "22"
          cache: npm
      - run: npm ci
      - run: npm run typecheck
      - run: npm test
      - run: npm run build
`
  );

  execFileSync(process.execPath, [syncBin, root], { stdio: "inherit" });
  console.log(JSON.stringify({ ok: true, dir: root, mode: cfg.mode }));
}

main();
