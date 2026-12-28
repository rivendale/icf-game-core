#!/usr/bin/env node
/**
 * Shared headless Playwright QA runner for ICF Games & static web builds.
 * Checks desktop + mobile portrait/compact/landscape viewports, console/page errors,
 * horizontal overflow, >=44px touch targets, min text size, canvas rendering, and
 * optional built-bundle __qa / __GAME__ leak scanning.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function parseArgs(argv) {
  const args = {
    url: "",
    dist: "",
    out: "",
    waitMs: 700,
    canvas: false,
    touchSelector: "",
    hudSelector: "",
    minFontSelector: "",
    minFontPx: 16,
    assertNoQaLeak: "",
    clickSelector: "",
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === "--help" || k === "-h") args.help = true;
    else if (k === "--url") args.url = argv[++i] ?? "";
    else if (k === "--dist") args.dist = argv[++i] ?? "";
    else if (k === "--out") args.out = argv[++i] ?? "";
    else if (k === "--wait-ms") args.waitMs = Number(argv[++i] ?? 700);
    else if (k === "--canvas") args.canvas = true;
    else if (k === "--touch-selector") args.touchSelector = argv[++i] ?? "";
    else if (k === "--hud-selector") args.hudSelector = argv[++i] ?? "";
    else if (k === "--min-font-selector") args.minFontSelector = argv[++i] ?? "";
    else if (k === "--min-font-px") args.minFontPx = Number(argv[++i] ?? 16);
    else if (k === "--assert-no-qa-leak") args.assertNoQaLeak = argv[++i] ?? "";
    else if (k === "--click-selector") args.clickSelector = argv[++i] ?? "";
    else throw new Error(`Unknown flag: ${k}`);
  }
  return args;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".glb": "model/gltf-binary",
  ".wasm": "application/wasm",
};

function scanDirForQaLeak(dir) {
  const hits = [];
  const stack = [path.resolve(dir)];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || !fs.existsSync(cur)) continue;
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (/\.(js|mjs|html)$/i.test(ent.name)) {
        const text = fs.readFileSync(full, "utf8");
        if (/__qa[A-Za-z0-9_]*|window\.__GAME__/.test(text)) {
          hits.push(path.relative(dir, full));
        }
      }
    }
  }
  return hits;
}

function startStaticServer(rootDir) {
  const root = path.resolve(rootDir);
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
      const safeRel = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, "");
      let target = path.join(root, safeRel === "/" ? "index.html" : safeRel);
      if (!target.startsWith(root)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
        target = path.join(target, "index.html");
      }
      if (!fs.existsSync(target)) {
        const fallback = path.join(root, "index.html");
        if (!fs.existsSync(fallback)) {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        target = fallback;
      }
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream" });
      fs.createReadStream(target).pipe(res);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind server"));
        return;
      }
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

async function resolvePlaywright() {
  const candidates = [
    process.env.ICF_PLAYWRIGHT_PATH,
    "playwright",
    path.join(process.cwd(), "node_modules/playwright"),
  ].filter(Boolean);
  for (const mod of candidates) {
    try {
      return require(mod);
    } catch {
      // try next
    }
  }
  throw new Error("Could not locate playwright module. Pass node_modules containing playwright.");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.url && !args.dist && !args.assertNoQaLeak)) {
    console.log(
      "Usage: icf-qa (--url <url> | --dist <dir>) [--canvas] [--touch-selector <css>] [--hud-selector <css>] [--min-font-selector <css>] [--min-font-px 16] [--click-selector <css>] [--assert-no-qa-leak <dist>] [--out <dir>]"
    );
    process.exit(0);
  }

  let leakHits = [];
  if (args.assertNoQaLeak) {
    leakHits = scanDirForQaLeak(args.assertNoQaLeak);
    if (leakHits.length > 0) {
      console.error(JSON.stringify({ ok: false, stage: "qa-leak-scan", files: leakHits }, null, 2));
      process.exit(1);
    }
    if (!args.url && !args.dist) {
      console.log(JSON.stringify({ ok: true, stage: "qa-leak-scan", files: [] }, null, 2));
      process.exit(0);
    }
  }

  let serverHandle = null;
  let browser = null;

  const cleanup = async () => {
    try {
      if (browser) await browser.close();
    } catch {
      // ignore
    }
    try {
      if (serverHandle) serverHandle.server.close();
    } catch {
      // ignore
    }
  };

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      cleanup().finally(() => process.exit(128));
    });
  }

  try {
    let targetUrl = args.url;
    if (!targetUrl && args.dist) {
      serverHandle = await startStaticServer(args.dist);
      targetUrl = serverHandle.url;
    }
    const { chromium } = await resolvePlaywright();
    const execPath = fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined;
    browser = await chromium.launch({
      ...(execPath ? { executablePath: execPath } : {}),
      headless: true,
      args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"],
    });

    const viewports = [
      { name: "desktop", width: 1280, height: 800, hasTouch: false },
      { name: "mobile390", width: 390, height: 844, hasTouch: true },
      { name: "mobile360", width: 360, height: 640, hasTouch: true },
      { name: "landscape", width: 800, height: 360, hasTouch: true },
    ];

    const report = [];
    for (const vp of viewports) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        hasTouch: vp.hasTouch,
        isMobile: vp.hasTouch,
      });
      const page = await context.newPage();
      const consoleErrors = [];
      const pageErrors = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      page.on("pageerror", (err) => {
        pageErrors.push(String(err));
      });

      await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
      await page.waitForTimeout(args.waitMs);
      if (args.clickSelector) {
        const btn = page.locator(args.clickSelector).first();
        if (await btn.count()) {
          await btn.click();
          await page.waitForTimeout(400);
        }
      }

      const metrics = await page.evaluate(
        ({ checkCanvas, touchSel, hudSel, fontSel, minFontPx }) => {
          const overflowX = document.documentElement.scrollWidth > window.innerWidth + 1;
          let canvasOk = true;
          if (checkCanvas) {
            const c = document.querySelector("canvas");
            if (!c) canvasOk = false;
            else {
              const r = c.getBoundingClientRect();
              canvasOk = r.width >= 32 && r.height >= 32;
            }
          }
          const touchIssues = [];
          const hudRects = hudSel
            ? [...document.querySelectorAll(hudSel)].map((el) => el.getBoundingClientRect())
            : [];
          if (touchSel) {
            for (const el of document.querySelectorAll(touchSel)) {
              const r = el.getBoundingClientRect();
              if (r.width === 0 && r.height === 0) continue;
              if (r.width < 44 || r.height < 44) {
                touchIssues.push(`small:${Math.round(r.width)}x${Math.round(r.height)}`);
              }
              for (const h of hudRects) {
                if (r.left < h.right && r.right > h.left && r.top < h.bottom && r.bottom > h.top) {
                  touchIssues.push("overlap-hud");
                }
              }
            }
          }
          const smallFonts = [];
          if (fontSel) {
            for (const el of document.querySelectorAll(fontSel)) {
              const fsPx = Number.parseFloat(getComputedStyle(el).fontSize);
              if (Number.isFinite(fsPx) && fsPx < minFontPx) {
                smallFonts.push(fsPx);
              }
            }
          }
          return { overflowX, canvasOk, touchIssues, smallFonts };
        },
        {
          checkCanvas: args.canvas,
          touchSel: vp.hasTouch ? args.touchSelector : "",
          hudSel: args.hudSelector,
          fontSel: args.minFontSelector,
          minFontPx: args.minFontPx,
        }
      );

      if (args.out) {
        fs.mkdirSync(args.out, { recursive: true });
        await page.screenshot({ path: path.join(args.out, `${vp.name}.png`) });
      }
      await context.close();

      report.push({
        viewport: vp.name,
        consoleErrors,
        pageErrors,
        ...metrics,
        ok:
          consoleErrors.length === 0 &&
          pageErrors.length === 0 &&
          !metrics.overflowX &&
          metrics.canvasOk &&
          metrics.touchIssues.length === 0 &&
          metrics.smallFonts.length === 0,
      });
    }

    const allOk = report.every((r) => r.ok);
    console.log(JSON.stringify({ ok: allOk, url: targetUrl, leakHits, report }, null, 2));
    await cleanup();
    process.exit(allOk ? 0 : 1);
  } catch (err) {
    console.error(err);
    await cleanup();
    process.exit(1);
  }
}

main();
