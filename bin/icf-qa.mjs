#!/usr/bin/env node
/**
 * Shared headless Playwright QA runner for ICF Games & static web builds.
 * Checks desktop + mobile portrait/compact/landscape viewports, console/page errors,
 * horizontal overflow against target viewport width, >=44px touch targets, min text size,
 * real rendered canvas pixel content (2D + WebGL/WebGPU), and fail-closed __qa / __GAME__ checks.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function requireValue(argv, idx, flag) {
  const val = argv[idx];
  if (val === undefined || val === "" || val.startsWith("--")) {
    throw new Error(`Flag ${flag} requires a non-empty value`);
  }
  return val;
}

function requireFinitePositive(raw, flag) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`Flag ${flag} requires a finite positive number (got "${raw}")`);
  }
  return n;
}

function requireFiniteNonNegative(raw, flag) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Flag ${flag} requires a finite non-negative number (got "${raw}")`);
  }
  return n;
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
    hasBrowserFlag: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === "--help" || k === "-h") args.help = true;
    else if (k === "--url") args.url = requireValue(argv, ++i, k);
    else if (k === "--dist") args.dist = requireValue(argv, ++i, k);
    else if (k === "--out") {
      args.out = requireValue(argv, ++i, k);
      args.hasBrowserFlag = true;
    } else if (k === "--wait-ms") {
      args.waitMs = requireFiniteNonNegative(requireValue(argv, ++i, k), k);
      args.hasBrowserFlag = true;
    } else if (k === "--canvas") {
      args.canvas = true;
      args.hasBrowserFlag = true;
    } else if (k === "--touch-selector") {
      args.touchSelector = requireValue(argv, ++i, k);
      args.hasBrowserFlag = true;
    } else if (k === "--hud-selector") {
      args.hudSelector = requireValue(argv, ++i, k);
      args.hasBrowserFlag = true;
    } else if (k === "--min-font-selector") {
      args.minFontSelector = requireValue(argv, ++i, k);
      args.hasBrowserFlag = true;
    } else if (k === "--min-font-px") {
      args.minFontPx = requireFinitePositive(requireValue(argv, ++i, k), k);
      args.hasBrowserFlag = true;
    } else if (k === "--assert-no-qa-leak") args.assertNoQaLeak = requireValue(argv, ++i, k);
    else if (k === "--click-selector") {
      args.clickSelector = requireValue(argv, ++i, k);
      args.hasBrowserFlag = true;
    } else throw new Error(`Unknown flag: ${k}`);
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

const QA_LEAK_RE = /__qa[A-Za-z0-9_]*|\b__GAME__\b/;

function scanDirForQaLeak(dir) {
  const root = path.resolve(dir);
  if (!fs.existsSync(root)) {
    throw new Error(`QA leak scan directory does not exist: ${root}`);
  }
  const rootStat = fs.lstatSync(root);
  if (rootStat.isSymbolicLink()) {
    throw new Error(`QA leak scan directory must not be a symlink: ${root}`);
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`QA leak scan target is not a directory: ${root}`);
  }
  let scannedFiles = 0;
  const hits = [];
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isSymbolicLink()) {
        throw new Error(`Refusing symlink inside QA leak scan directory: ${full}`);
      }
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (/\.(js|mjs|cjs|html)$/i.test(ent.name)) {
        scannedFiles += 1;
        const text = fs.readFileSync(full, "utf8");
        if (QA_LEAK_RE.test(text)) {
          hits.push(path.relative(root, full));
        }
      }
    }
  }
  if (scannedFiles === 0) {
    throw new Error(`QA leak scan found zero .js/.mjs/.cjs/.html files in ${root}`);
  }
  return { hits, scannedFiles };
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decode an 8-bit PNG screenshot buffer and verify it has rendered visible pixels
 * and >1 distinct color (detects completely blank or uniform unpainted WebGL/2D canvases).
 */
function inspectPngBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 32) return { painted: false, distinctColors: 0 };
  const sig = "89504e470d0a1a0a";
  if (buf.subarray(0, 8).toString("hex") !== sig) return { painted: false, distinctColors: 0 };

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd > buf.length) break;
    if (type === "IHDR" && len >= 13) {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf.readUInt8(dataStart + 8);
      colorType = buf.readUInt8(dataStart + 9);
    } else if (type === "IDAT") {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }
  if (!width || !height || bitDepth !== 8 || idatChunks.length === 0) {
    return { painted: false, distinctColors: 0 };
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!bpp) {
    throw new Error(`Unsupported PNG colorType ${colorType} (expected 2 RGB or 6 RGBA)`);
  }

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  if (raw.length < (stride + 1) * height) return { painted: false, distinctColors: 0 };

  const prev = new Uint8Array(stride);
  const curr = new Uint8Array(stride);
  const colors = new Set();
  let opaquePixels = 0;

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    for (let x = 0; x < stride; x += 1) {
      const val = raw[rowStart + 1 + x];
      const a = x >= bpp ? curr[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      if (filter === 0) curr[x] = val;
      else if (filter === 1) curr[x] = (val + a) & 0xff;
      else if (filter === 2) curr[x] = (val + b) & 0xff;
      else if (filter === 3) curr[x] = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) curr[x] = (val + paethPredictor(a, b, c)) & 0xff;
      else return { painted: false, distinctColors: 0 };
    }
    for (let px = 0; px < width; px += 1) {
      const idx = px * bpp;
      const al = bpp === 4 ? curr[idx + 3] : 255;
      if (al === 0) continue;
      opaquePixels += 1;
      const r = curr[idx];
      const g = curr[idx + 1];
      const bl = curr[idx + 2];
      colors.add(`${r},${g},${bl},${al}`);
      if (colors.size >= 8 && opaquePixels > 0) {
        return { painted: true, distinctColors: colors.size };
      }
    }
    prev.set(curr);
  }
  return { painted: opaquePixels > 0 && colors.size > 1, distinctColors: colors.size };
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
      const stream = fs.createReadStream(realTarget);
      let opened = false;
      stream.once("open", () => {
        opened = true;
        if (!res.headersSent) {
          res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream" });
        }
        stream.pipe(res);
      });
      stream.on("error", () => {
        if (!opened && !res.headersSent) {
          res.writeHead(500);
          res.end("Read failed");
        } else {
          res.destroy();
        }
      });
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
  if (args.url && args.dist) {
    console.error("Specify either --url or --dist, not both.");
    process.exit(1);
  }
  if (!args.url && !args.dist && args.hasBrowserFlag) {
    console.error(
      "Browser verification flags (--canvas, --wait-ms, --min-font-px, --touch-selector, --hud-selector, --min-font-selector, --click-selector, --out) require --url or --dist."
    );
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

      let pngCheck = { painted: true, distinctColors: 0, bytes: 0 };
      let canvasVisibleBeforeIso = true;
      if (args.canvas) {
        const canvasLoc = page.locator("canvas").first();
        if (await canvasLoc.count()) {
          const isoState = await page.evaluate(() => {
            const establishesFixedCB = (st) => {
              if (!st) return false;
              if (st.transform && st.transform !== "none") return true;
              if (st.translate && st.translate !== "none") return true;
              if (st.rotate && st.rotate !== "none") return true;
              if (st.scale && st.scale !== "none") return true;
              if (st.perspective && st.perspective !== "none") return true;
              if (st.filter && st.filter !== "none") return true;
              if (st.backdropFilter && st.backdropFilter !== "none") return true;
              const contain = st.contain || "";
              if (/\b(?:layout|paint|strict|content)\b/.test(contain)) return true;
              const wc = st.willChange || "";
              if (/\b(?:transform|perspective|filter|backdrop-filter)\b/.test(wc)) return true;
              return false;
            };
            const applyCssClipPath = (box, elRect, clipPath) => {
              if (!clipPath || clipPath === "none") return box;
              const toPx = (tok, dim) => {
                if (!tok) return 0;
                const val = Number.parseFloat(tok);
                if (!Number.isFinite(val)) return 0;
                return tok.endsWith("%") ? (val / 100) * dim : val;
              };
              const insetMatch = clipPath.match(/^inset\(([^)]+)\)/i);
              if (insetMatch) {
                const rawParts = insetMatch[1].split(/\bround\b/i)[0].trim().split(/\s+/);
                const t = rawParts[0] ?? "0";
                const r = rawParts[1] ?? t;
                const b = rawParts[2] ?? t;
                const l = rawParts[3] ?? r;
                const cl = elRect.left + toPx(l, elRect.width);
                const ct = elRect.top + toPx(t, elRect.height);
                const cr = elRect.right - toPx(r, elRect.width);
                const cb = elRect.bottom - toPx(b, elRect.height);
                return {
                  left: Math.max(box.left, cl),
                  top: Math.max(box.top, ct),
                  right: Math.min(box.right, cr),
                  bottom: Math.min(box.bottom, cb),
                };
              }
              if (/^(?:circle|ellipse)\(.*\b(?:calc|min|max|clamp)\(/i.test(clipPath)) {
                return box;
              }
              const circleMatch = clipPath.match(/^circle\(([^)]*)\)/i);
              if (circleMatch) {
                const body = circleMatch[1].trim();
                const [rPart, posPart] = (" " + body).split(/\s+at\s+/i);
                const rTok = (rPart || "").trim().toLowerCase();
                if (!rTok || rTok === "closest-side" || rTok === "farthest-side") return box;
                const diag = Math.hypot(elRect.width, elRect.height) / Math.SQRT2;
                const rPx = rTok.endsWith("%") ? (Number.parseFloat(rTok) / 100) * diag : Number.parseFloat(rTok);
                if (!Number.isFinite(rPx)) return box;
                if (rPx <= 0) {
                  return { left: box.left, top: box.top, right: box.left, bottom: box.top };
                }
                const posToks = posPart ? posPart.trim().split(/\s+/) : ["50%", "50%"];
                const cx = elRect.left + toPx(posToks[0] ?? "50%", elRect.width);
                const cy = elRect.top + toPx(posToks[1] ?? "50%", elRect.height);
                return {
                  left: Math.max(box.left, cx - rPx),
                  top: Math.max(box.top, cy - rPx),
                  right: Math.min(box.right, cx + rPx),
                  bottom: Math.min(box.bottom, cy + rPx),
                };
              }
              const ellipseMatch = clipPath.match(/^ellipse\(([^)]*)\)/i);
              if (ellipseMatch) {
                const body = ellipseMatch[1].trim();
                const [rPart, posPart] = (" " + body).split(/\s+at\s+/i);
                const rToks = (rPart || "").trim().split(/\s+/);
                const rxTok = (rToks[0] || "").toLowerCase();
                const ryTok = (rToks[1] || rxTok).toLowerCase();
                if (!rxTok || rxTok === "closest-side" || rxTok === "farthest-side" || ryTok === "closest-side" || ryTok === "farthest-side") {
                  return box;
                }
                const rx = rxTok.endsWith("%") ? (Number.parseFloat(rxTok) / 100) * elRect.width : Number.parseFloat(rxTok);
                const ry = ryTok.endsWith("%") ? (Number.parseFloat(ryTok) / 100) * elRect.height : Number.parseFloat(ryTok);
                if (!Number.isFinite(rx) || !Number.isFinite(ry)) return box;
                if (rx <= 0 || ry <= 0) {
                  return { left: box.left, top: box.top, right: box.left, bottom: box.top };
                }
                const posToks = posPart ? posPart.trim().split(/\s+/) : ["50%", "50%"];
                const cx = elRect.left + toPx(posToks[0] ?? "50%", elRect.width);
                const cy = elRect.top + toPx(posToks[1] ?? "50%", elRect.height);
                return {
                  left: Math.max(box.left, cx - rx),
                  top: Math.max(box.top, cy - ry),
                  right: Math.min(box.right, cx + rx),
                  bottom: Math.min(box.bottom, cy + ry),
                };
              }
              if (/^polygon\(\s*\)$/i.test(clipPath) || /^path\(\s*["']?\s*["']?\s*\)$/i.test(clipPath)) {
                return { left: box.left, top: box.top, right: box.left, bottom: box.top };
              }
              return box;
            };
            const parsePx = (v) => {
              const n = Number.parseFloat(v);
              return Number.isFinite(n) && n > 0 ? n : 0;
            };
            const isCssVisible = (node) => {
              const st = getComputedStyle(node);
              if (st.visibility !== "visible") return false;
              let cur = node;
              while (cur && cur.nodeType === 1) {
                const nst = getComputedStyle(cur);
                if (nst.display === "none" || Number.parseFloat(nst.opacity) === 0) {
                  return false;
                }
                cur = cur.parentElement;
              }
              return true;
            };
            const getCanvasClippedBox = (node) => {
              const nr = node.getBoundingClientRect();
              const selfSt = getComputedStyle(node);
              let box = applyCssClipPath(
                { left: nr.left, top: nr.top, right: nr.right, bottom: nr.bottom },
                nr,
                selfSt.clipPath
              );
              let isFixed = selfSt.position === "fixed";
              let cur = node.parentElement;
              while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
                const cst = getComputedStyle(cur);
                const ar = cur.getBoundingClientRect();
                box = applyCssClipPath(box, ar, cst.clipPath);
                if (!isFixed || establishesFixedCB(cst)) {
                  if (cst.overflowX !== "visible") {
                    box.left = Math.max(box.left, ar.left + parsePx(cst.borderLeftWidth));
                    box.right = Math.min(box.right, ar.right - parsePx(cst.borderRightWidth));
                  }
                  if (cst.overflowY !== "visible") {
                    box.top = Math.max(box.top, ar.top + parsePx(cst.borderTopWidth));
                    box.bottom = Math.min(box.bottom, ar.bottom - parsePx(cst.borderBottomWidth));
                  }
                  isFixed = cst.position === "fixed";
                }
                cur = cur.parentElement;
              }
              return { width: Math.max(0, box.right - box.left), height: Math.max(0, box.bottom - box.top) };
            };
            const target = document.querySelector("canvas");
            if (!target) return { visible: false };
            const clippedBox = getCanvasClippedBox(target);
            if (!isCssVisible(target) || clippedBox.width < 32 || clippedBox.height < 32) {
              return { visible: false };
            }
            const saved = new Map();
            for (const el of document.querySelectorAll("*")) {
              saved.set(el, el.getAttribute("style"));
              el.style.setProperty("transition", "none", "important");
              if (el !== target) {
                el.style.setProperty("visibility", "hidden", "important");
              }
            }
            let anc = target.parentElement;
            while (anc && anc.nodeType === 1) {
              anc.style.setProperty("overflow", "visible", "important");
              anc.style.setProperty("border-radius", "0", "important");
              anc.style.setProperty("opacity", "1", "important");
              anc = anc.parentElement;
            }
            if (!saved.has(document.documentElement)) {
              saved.set(document.documentElement, document.documentElement.getAttribute("style"));
            }
            document.documentElement.style.setProperty("background", "transparent", "important");
            document.documentElement.style.setProperty("background-image", "none", "important");
            if (document.body) {
              if (!saved.has(document.body)) {
                saved.set(document.body, document.body.getAttribute("style"));
              }
              document.body.style.setProperty("background", "transparent", "important");
              document.body.style.setProperty("background-image", "none", "important");
            }
            window.__icfQaSavedStyles = [...saved.entries()];
            const st = target.style;
            st.setProperty("transition", "none", "important");
            st.setProperty("visibility", "visible", "important");
            st.setProperty("opacity", "1", "important");
            st.setProperty("background", "transparent", "important");
            st.setProperty("background-image", "none", "important");
            st.setProperty("border", "none", "important");
            st.setProperty("outline", "none", "important");
            st.setProperty("box-shadow", "none", "important");
            st.setProperty("border-radius", "0", "important");
            return { visible: true };
          });
          if (!isoState.visible) {
            canvasVisibleBeforeIso = false;
            pngCheck = { painted: false, distinctColors: 0, bytes: 0 };
          } else {
            let shot;
            try {
              shot = await canvasLoc.screenshot({ omitBackground: true });
            } finally {
              await page.evaluate(() => {
                const saved = window.__icfQaSavedStyles;
                if (Array.isArray(saved)) {
                  for (const [el, prev] of saved) {
                    if (prev === null || prev === undefined) el.removeAttribute("style");
                    else el.setAttribute("style", prev);
                  }
                  delete window.__icfQaSavedStyles;
                }
              });
            }
            const parsed = inspectPngBuffer(shot);
            pngCheck = { ...parsed, bytes: shot.byteLength };
          }
        } else {
          pngCheck = { painted: false, distinctColors: 0, bytes: 0 };
        }
      }

      const metrics = await page.evaluate(
        ({ expectedW, checkCanvas, touchSel, hudSel, fontSel, minFontPx }) => {
          const overflowX = document.documentElement.scrollWidth > expectedW + 1;
          let canvasBoxOk = true;
          if (checkCanvas) {
            const c = document.querySelector("canvas");
            if (!c) {
              canvasBoxOk = false;
            } else {
              const r = c.getBoundingClientRect();
              canvasBoxOk = r.width >= 32 && r.height >= 32 && c.width >= 32 && c.height >= 32;
            }
          }
          const parsePx = (v) => {
            const n = Number.parseFloat(v);
            return Number.isFinite(n) && n > 0 ? n : 0;
          };
          const isChainVisible = (el) => {
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return false;
            if (getComputedStyle(el).visibility !== "visible") return false;
            let cur = el;
            while (cur && cur.nodeType === 1) {
              const cst = getComputedStyle(cur);
              if (cst.display === "none" || Number.parseFloat(cst.opacity) === 0) {
                return false;
              }
              cur = cur.parentElement;
            }
            return true;
          };
          const establishesFixedCB = (st) => {
            if (!st) return false;
            if (st.transform && st.transform !== "none") return true;
            if (st.translate && st.translate !== "none") return true;
            if (st.rotate && st.rotate !== "none") return true;
            if (st.scale && st.scale !== "none") return true;
            if (st.perspective && st.perspective !== "none") return true;
            if (st.filter && st.filter !== "none") return true;
            if (st.backdropFilter && st.backdropFilter !== "none") return true;
            const contain = st.contain || "";
            if (/\b(?:layout|paint|strict|content)\b/.test(contain)) return true;
            const wc = st.willChange || "";
            if (/\b(?:transform|perspective|filter|backdrop-filter)\b/.test(wc)) return true;
            return false;
          };
          const applyCssClipPath = (box, elRect, clipPath) => {
            if (!clipPath || clipPath === "none") return box;
            const toPx = (tok, dim) => {
              if (!tok) return 0;
              const val = Number.parseFloat(tok);
              if (!Number.isFinite(val)) return 0;
              return tok.endsWith("%") ? (val / 100) * dim : val;
            };
            const insetMatch = clipPath.match(/^inset\(([^)]+)\)/i);
            if (insetMatch) {
              const rawParts = insetMatch[1].split(/\bround\b/i)[0].trim().split(/\s+/);
              const t = rawParts[0] ?? "0";
              const r = rawParts[1] ?? t;
              const b = rawParts[2] ?? t;
              const l = rawParts[3] ?? r;
              return {
                left: Math.max(box.left, elRect.left + toPx(l, elRect.width)),
                top: Math.max(box.top, elRect.top + toPx(t, elRect.height)),
                right: Math.min(box.right, elRect.right - toPx(r, elRect.width)),
                bottom: Math.min(box.bottom, elRect.bottom - toPx(b, elRect.height)),
              };
            }
            if (/^(?:circle|ellipse)\(.*\b(?:calc|min|max|clamp)\(/i.test(clipPath)) {
              return box;
            }
            const circleMatch = clipPath.match(/^circle\(([^)]*)\)/i);
            if (circleMatch) {
              const body = circleMatch[1].trim();
              const [rPart, posPart] = (" " + body).split(/\s+at\s+/i);
              const rTok = (rPart || "").trim().toLowerCase();
              if (!rTok || rTok === "closest-side" || rTok === "farthest-side") return box;
              const diag = Math.hypot(elRect.width, elRect.height) / Math.SQRT2;
              const rPx = rTok.endsWith("%") ? (Number.parseFloat(rTok) / 100) * diag : Number.parseFloat(rTok);
              if (!Number.isFinite(rPx)) return box;
              if (rPx <= 0) {
                return { left: box.left, top: box.top, right: box.left, bottom: box.top };
              }
              const posToks = posPart ? posPart.trim().split(/\s+/) : ["50%", "50%"];
              const cx = elRect.left + toPx(posToks[0] ?? "50%", elRect.width);
              const cy = elRect.top + toPx(posToks[1] ?? "50%", elRect.height);
              return {
                left: Math.max(box.left, cx - rPx),
                top: Math.max(box.top, cy - rPx),
                right: Math.min(box.right, cx + rPx),
                bottom: Math.min(box.bottom, cy + rPx),
              };
            }
            const ellipseMatch = clipPath.match(/^ellipse\(([^)]*)\)/i);
            if (ellipseMatch) {
              const body = ellipseMatch[1].trim();
              const [rPart, posPart] = (" " + body).split(/\s+at\s+/i);
              const rToks = (rPart || "").trim().split(/\s+/);
              const rxTok = (rToks[0] || "").toLowerCase();
              const ryTok = (rToks[1] || rxTok).toLowerCase();
              if (!rxTok || rxTok === "closest-side" || rxTok === "farthest-side" || ryTok === "closest-side" || ryTok === "farthest-side") {
                return box;
              }
              const rx = rxTok.endsWith("%") ? (Number.parseFloat(rxTok) / 100) * elRect.width : Number.parseFloat(rxTok);
              const ry = ryTok.endsWith("%") ? (Number.parseFloat(ryTok) / 100) * elRect.height : Number.parseFloat(ryTok);
              if (!Number.isFinite(rx) || !Number.isFinite(ry)) return box;
              if (rx <= 0 || ry <= 0) {
                return { left: box.left, top: box.top, right: box.left, bottom: box.top };
              }
              const posToks = posPart ? posPart.trim().split(/\s+/) : ["50%", "50%"];
              const cx = elRect.left + toPx(posToks[0] ?? "50%", elRect.width);
              const cy = elRect.top + toPx(posToks[1] ?? "50%", elRect.height);
              return {
                left: Math.max(box.left, cx - rx),
                top: Math.max(box.top, cy - ry),
                right: Math.min(box.right, cx + rx),
                bottom: Math.min(box.bottom, cy + ry),
              };
            }
            if (/^polygon\(\s*\)$/i.test(clipPath) || /^path\(\s*["']?\s*["']?\s*\)$/i.test(clipPath)) {
              return { left: box.left, top: box.top, right: box.left, bottom: box.top };
            }
            return box;
          };
          const getVisibleClipRect = (el) => {
            const r = el.getBoundingClientRect();
            const selfSt = getComputedStyle(el);
            let box = applyCssClipPath(
              { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
              r,
              selfSt.clipPath
            );
            let isFixed = selfSt.position === "fixed";
            let hasFixedAnc = isFixed || selfSt.position === "sticky";
            const docSt = getComputedStyle(document.documentElement);
            const bodySt = document.body ? getComputedStyle(document.body) : null;
            const xClipDoc =
              docSt.overflowX === "hidden" ||
              docSt.overflowX === "clip" ||
              (bodySt && (bodySt.overflowX === "hidden" || bodySt.overflowX === "clip"));
            const yClipDoc =
              docSt.overflowY === "hidden" ||
              docSt.overflowY === "clip" ||
              (bodySt && (bodySt.overflowY === "hidden" || bodySt.overflowY === "clip"));
            let cur = el.parentElement;
            while (cur && cur.nodeType === 1) {
              const cst = getComputedStyle(cur);
              if (cst.position === "fixed" || cst.position === "sticky") {
                hasFixedAnc = true;
              }
              const ar = cur.getBoundingClientRect();
              box = applyCssClipPath(box, ar, cst.clipPath);
              if (!isFixed || establishesFixedCB(cst)) {
                if (
                  cur !== document.documentElement &&
                  cur !== document.body &&
                  (cst.overflowX !== "visible" || cst.overflowY !== "visible")
                ) {
                  if (cst.overflowX !== "visible") {
                    box.left = Math.max(box.left, ar.left + parsePx(cst.borderLeftWidth));
                    box.right = Math.min(box.right, ar.right - parsePx(cst.borderRightWidth));
                  }
                  if (cst.overflowY !== "visible") {
                    box.top = Math.max(box.top, ar.top + parsePx(cst.borderTopWidth));
                    box.bottom = Math.min(box.bottom, ar.bottom - parsePx(cst.borderBottomWidth));
                  }
                }
                isFixed = cst.position === "fixed";
              }
              cur = cur.parentElement;
            }
            if (hasFixedAnc || xClipDoc || box.left < 0) {
              box.left = Math.max(box.left, 0);
              box.right = Math.min(box.right, expectedW);
            }
            if (hasFixedAnc || yClipDoc || box.top < 0) {
              box.top = Math.max(box.top, 0);
              box.bottom = Math.min(box.bottom, window.innerHeight);
            }
            return {
              left: box.left,
              top: box.top,
              right: box.right,
              bottom: box.bottom,
              width: Math.max(0, box.right - box.left),
              height: Math.max(0, box.bottom - box.top),
            };
          };
          const touchIssues = [];
          const hudClippedRects = hudSel
            ? [...document.querySelectorAll(hudSel)]
                .filter(isChainVisible)
                .map(getVisibleClipRect)
                .filter((hr) => hr.width > 0 && hr.height > 0)
            : [];
          const hudMissing = Boolean(hudSel) && hudClippedRects.length === 0;
          if (touchSel) {
            const matched = document.querySelectorAll(touchSel);
            let visibleCount = 0;
            for (const el of matched) {
              if (!isChainVisible(el)) {
                continue;
              }
              const r = el.getBoundingClientRect();
              visibleCount += 1;
              const clipped = getVisibleClipRect(el);
              if (clipped.width < 44 || clipped.height < 44) {
                touchIssues.push("offscreen-fixed-target");
              }
              if (r.width < 44 || r.height < 44) {
                touchIssues.push(`small:${Math.round(r.width)}x${Math.round(r.height)}`);
              }
              for (const h of hudClippedRects) {
                const ow = Math.min(clipped.right, h.right) - Math.max(clipped.left, h.left);
                const oh = Math.min(clipped.bottom, h.bottom) - Math.max(clipped.top, h.top);
                if (ow > 0 && oh > 0) {
                  touchIssues.push("overlap-hud");
                }
              }
            }
            if (visibleCount === 0) touchIssues.push("missing-visible-touch-target");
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
          return { overflowX, canvasBoxOk, hudMissing, touchIssues, smallFonts };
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

      const canvasOk = !args.canvas || (canvasVisibleBeforeIso && metrics.canvasBoxOk && pngCheck.painted);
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
        canvasPainted: pngCheck.painted,
        canvasDistinctColors: pngCheck.distinctColors,
        hudMissing: metrics.hudMissing,
        touchIssues: metrics.touchIssues,
        smallFonts: metrics.smallFonts,
        ok:
          consoleErrors.length === 0 &&
          pageErrors.length === 0 &&
          clickFound &&
          !metrics.overflowX &&
          canvasOk &&
          !metrics.hudMissing &&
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
