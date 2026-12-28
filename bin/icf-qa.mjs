#!/usr/bin/env node
/**
 * Shared headless Playwright QA runner for ICF Games & static web builds.
 * Checks desktop + mobile portrait/compact/landscape viewports, console/page errors,
 * horizontal overflow against target viewport width, >=44px touch targets, min text size,
 * real rendered canvas pixel buffer, and fail-closed built-bundle __qa / __GAME__ scanning.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function requireValue(argv, idx, flag) {
  const val = argv[idx];
  if (val === undefined || val === "") {
    throw new Error(`Flag ${flag} requires a non-empty value`);
  }
  return val;
}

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
    else if (k === "--url") args.url = requireValue(argv, ++i, k);
    else if (k === "--dist") args.dist = requireValue(argv, ++i, k);
    else if (k === "--out") args.out = requireValue(argv, ++i, k);
    else if (k === "--wait-ms") args.waitMs = Number(requireValue(argv, ++i, k));
    else if (k === "--canvas") args.canvas = true;
    else if (k === "--touch-selector") args.touchSelector = requireValue(argv, ++i, k);
    else if (k === "--hud-selector") args.hudSelector = requireValue(argv, ++i, k);
    else if (k === "--min-font-selector") args.minFontSelector = requireValue(argv, ++i, k);
    else if (k === "--min-font-px") args.minFontPx = Number(requireValue(argv, ++i, k));
    else if (k === "--assert-no-qa-leak") args.assertNoQaLeak = requireValue(argv, ++i, k);
    else if (k === "--click-selector") args.clickSelector = requireValue(argv, ++i, k);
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
  const root = path.resolve(dir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`QA leak scan directory does not exist: ${root}`);
  }
  let scannedFiles = 0;
  const hits = [];
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (/\.(js|mjs|html)$/i.test(ent.name)) {
        scannedFiles += 1;
        const text = fs.readFileSync(full, "utf8");
        if (/__qa[A-Za-z0-9_]*|window\.__GAME__/.test(text)) {
          hits.push(path.relative(root, full));
        }
      }
    }
  }
  if (scannedFiles === 0) {
    throw new Error(`QA leak scan found zero .js/.mjs/.html files in ${root}`);
  }
  return { hits, scannedFiles };
}

function startStaticServer(rootDir) {
  const rawRoot = path.resolve(rootDir);
  if (!fs.existsSync(rawRoot) || !fs.statSync(rawRoot).isDirectory()) {
    return Promise.reject(new Error(`Static root does not exist: ${rawRoot}`));
  }
  const rootReal = fs.realpathSync(rawRoot);
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let reqPath;
      try {
        reqPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
      } catch {
        res.writeHead(400);
        res.end("Bad Request");
        return;
      }
      const safeRel = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, "");
      let target = path.join(rootReal, safeRel === "/" ? "index.html" : safeRel);
      if (!target.startsWith(rootReal + path.sep) && target !== rootReal) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      if (fs.existsSync(target)) {
        try {
          const st = fs.statSync(target);
          if (st.isDirectory()) target = path.join(target, "index.html");
        } catch {
          res.writeHead(500);
          res.end("Stat failed");
          return;
        }
      }
      if (!fs.existsSync(target)) {
        // Return genuine 404 for asset/extension URLs so missing JS/CSS/GLB/PNG fails loudly.
        if (path.extname(safeRel) !== "") {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        const fallback = path.join(rootReal, "index.html");
        if (!fs.existsSync(fallback)) {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        target = fallback;
      }
      let realTarget;
      try {
        realTarget = fs.realpathSync(target);
      } catch {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      if (!realTarget.startsWith(rootReal + path.sep) && realTarget !== rootReal) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      const ext = path.extname(realTarget).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream" });
      const stream = fs.createReadStream(realTarget);
      stream.on("error", () => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      stream.pipe(res);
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
  throw new Error("Could not locate playwright module. Install playwright or set ICF_PLAYWRIGHT_PATH.");
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(String(err));
    process.exit(1);
  }
  if (args.help) {
    console.log(
      "Usage: icf-qa (--url <url> | --dist <dir>) [--canvas] [--touch-selector <css>] [--hud-selector <css>] [--min-font-selector <css>] [--min-font-px 16] [--click-selector <css>] [--assert-no-qa-leak <dist>] [--out <dir>]"
    );
    process.exit(0);
  }
  if (!args.url && !args.dist && !args.assertNoQaLeak) {
    console.error("Missing required target: pass --url, --dist, or --assert-no-qa-leak.");
    process.exit(1);
  }

  let leakScan = { hits: [], scannedFiles: 0 };
  if (args.assertNoQaLeak) {
    try {
      leakScan = scanDirForQaLeak(args.assertNoQaLeak);
    } catch (err) {
      console.error(JSON.stringify({ ok: false, stage: "qa-leak-scan", error: String(err) }, null, 2));
      process.exit(1);
    }
    if (leakScan.hits.length > 0) {
      console.error(JSON.stringify({ ok: false, stage: "qa-leak-scan", ...leakScan }, null, 2));
      process.exit(1);
    }
    if (!args.url && !args.dist) {
      console.log(JSON.stringify({ ok: true, stage: "qa-leak-scan", ...leakScan }, null, 2));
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

      let clickFound = true;
      if (args.clickSelector) {
        const btn = page.locator(args.clickSelector).first();
        if (!(await btn.count())) {
          clickFound = false;
        } else {
          await btn.click();
          await page.waitForTimeout(400);
        }
      }

      let canvasScreenshotBytes = 0;
      if (args.canvas) {
        const canvasLoc = page.locator("canvas").first();
        if (await canvasLoc.count()) {
          const shot = await canvasLoc.screenshot();
          canvasScreenshotBytes = shot.byteLength;
        }
      }

      const metrics = await page.evaluate(
        ({ expectedW, checkCanvas, touchSel, hudSel, fontSel, minFontPx }) => {
          const overflowX = document.documentElement.scrollWidth > expectedW + 1;
          let canvasBoxOk = true;
          let canvasPainted = true;
          if (checkCanvas) {
            const c = document.querySelector("canvas");
            if (!c) {
              canvasBoxOk = false;
              canvasPainted = false;
            } else {
              const r = c.getBoundingClientRect();
              canvasBoxOk = r.width >= 32 && r.height >= 32 && c.width >= 32 && c.height >= 32;
              const ctx2d = c.getContext("2d");
              if (ctx2d) {
                const sample = ctx2d.getImageData(
                  0,
                  0,
                  Math.min(16, c.width),
                  Math.min(16, c.height)
                ).data;
                let anyAlpha = false;
                for (let i = 3; i < sample.length; i += 4) {
                  if (sample[i] > 0) {
                    anyAlpha = true;
                    break;
                  }
                }
                canvasPainted = anyAlpha;
              }
            }
          }
          const touchIssues = [];
          const hudRects = hudSel
            ? [...document.querySelectorAll(hudSel)].map((el) => el.getBoundingClientRect())
            : [];
          let touchMatched = 0;
          if (touchSel) {
            const matched = document.querySelectorAll(touchSel);
            touchMatched = matched.length;
            if (matched.length === 0) touchIssues.push("missing-selector");
            for (const el of matched) {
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
            const fontEls = document.querySelectorAll(fontSel);
            if (fontEls.length === 0) {
              smallFonts.push(-1);
            } else {
              for (const el of fontEls) {
                const fsPx = Number.parseFloat(getComputedStyle(el).fontSize);
                if (Number.isFinite(fsPx) && fsPx < minFontPx) {
                  smallFonts.push(fsPx);
                }
              }
            }
          }
          return { overflowX, canvasBoxOk, canvasPainted, touchMatched, touchIssues, smallFonts };
        },
        {
          expectedW: vp.width,
          checkCanvas: args.canvas,
          touchSel: vp.hasTouch ? args.touchSelector : "",
          hudSel: args.hudSelector,
          fontSel: args.minFontSelector,
          minFontPx: args.minFontPx,
        }
      );

      const canvasOk = !args.canvas || (metrics.canvasBoxOk && metrics.canvasPainted && canvasScreenshotBytes > 100);
      if (args.out) {
        fs.mkdirSync(args.out, { recursive: true });
        await page.screenshot({ path: path.join(args.out, `${vp.name}.png`) });
      }
      await context.close();

      report.push({
        viewport: vp.name,
        consoleErrors,
        pageErrors,
        clickFound,
        overflowX: metrics.overflowX,
        canvasOk,
        canvasScreenshotBytes,
        touchIssues: metrics.touchIssues,
        smallFonts: metrics.smallFonts,
        ok:
          consoleErrors.length === 0 &&
          pageErrors.length === 0 &&
          clickFound &&
          !metrics.overflowX &&
          canvasOk &&
          metrics.touchIssues.length === 0 &&
          metrics.smallFonts.length === 0,
      });
    }

    const allOk = report.every((r) => r.ok);
    console.log(JSON.stringify({ ok: allOk, url: targetUrl, leakScan, report }, null, 2));
    await cleanup();
    process.exit(allOk ? 0 : 1);
  } catch (err) {
    console.error(err);
    await cleanup();
    process.exit(1);
  }
}

main();
