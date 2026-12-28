import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  AdaptiveDprController,
  MIN_TOUCH_TARGET_PX,
  StudioAudioEngine,
  VirtualStickController,
  auditTouchTargets,
  buildJoinShareUrl,
  buildWorldRelayWsUrl,
  computeReconnectDelayMs,
  createVersionedSaveStore,
  decodeWorldSnapshot,
  distanceAttenuatedGain,
  encodeWorldSnapshot,
  generateRoomCode,
  isSoftwareRendererHint,
  normalizeRoomCode,
  parseJoinRoomFromSearch,
  playProceduralChime,
  playProceduralTone,
  rectsOverlap,
  updateBestRecord,
  type SynthAudioContextLike,
  type SynthGainLike,
  type SynthOscillatorLike,
} from "../src/index.js";

describe("@icf/game-core v0.2 extensions", () => {
  it("tracks circular virtual stick clamping, deadzone, multi-pointer lock, and reset", () => {
    const stick = new VirtualStickController({ radiusPx: 50, deadzone: 0.2 });
    expect(stick.start(1, 100, 100)).toBe(true);
    expect(stick.start(2, 200, 200)).toBe(false);

    // Inside deadzone (5 / 50 = 0.1 < 0.2)
    stick.move(1, 105, 100);
    expect(stick.getSample().magnitude).toBe(0);
    expect(stick.getSample().x).toBe(0);

    // Clamped past radius horizontally and diagonally (true circular clamp, not per-axis box clamp)
    stick.move(1, 220, 100);
    expect(stick.getSample().magnitude).toBeCloseTo(1, 5);
    expect(stick.getSample().x).toBeCloseTo(1, 5);
    expect(stick.getSample().y).toBeCloseTo(0, 5);

    stick.move(1, 200, 200);
    expect(stick.getSample().magnitude).toBeCloseTo(1, 5);
    expect(stick.getSample().x).toBeCloseTo(Math.SQRT1_2, 5);
    expect(stick.getSample().y).toBeCloseTo(Math.SQRT1_2, 5);

    expect(stick.end(2)).toBe(false);
    expect(stick.end(1)).toBe(true);
    expect(stick.getSample()).toEqual({ active: false, x: 0, y: 0, magnitude: 0, pointerId: null });
  });

  it("audits >=44px touch targets and HUD panel non-overlap", () => {
    expect(MIN_TOUCH_TARGET_PX).toBe(44);
    expect(
      rectsOverlap(
        { left: 0, top: 0, right: 40, bottom: 40 },
        { left: 39, top: 39, right: 80, bottom: 80 }
      )
    ).toBe(true);
    expect(
      rectsOverlap(
        { left: 0, top: 0, right: 40, bottom: 40 },
        { left: 40, top: 0, right: 80, bottom: 40 }
      )
    ).toBe(false);
    // Zero-area collapsed rect inside another rect must NOT report positive-area overlap
    expect(
      rectsOverlap(
        { left: 0, top: 20, right: 100, bottom: 80 },
        { left: 0, top: 50, right: 100, bottom: 50 }
      )
    ).toBe(false);
    expect(
      auditTouchTargets(
        [{ label: "Btn", width: 50, height: 60, rect: { left: 0, top: 20, right: 50, bottom: 80 } }],
        [{ left: 0, top: 50, right: 100, bottom: 50 }]
      ).ok
    ).toBe(true);

    const res = auditTouchTargets(
      [
        { label: "Board", width: 88, height: 48, rect: { left: 10, top: 100, right: 98, bottom: 148 } },
        { label: "Tiny", width: 32, height: 32, rect: { left: 10, top: 0, right: 42, bottom: 32 } },
      ],
      [{ left: 0, top: 0, right: 390, bottom: 60 }]
    );
    expect(res.ok).toBe(false);
    expect(res.undersized).toEqual(["Tiny (32x32)"]);
    expect(res.overlappingHud).toEqual(["Tiny"]);
  });

  it("handles versioned save load/migration, quota failures, and best record updates", () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    };
    mem.set("save:v2", JSON.stringify({ v: 1, data: { best: 45, legacy: true } }));

    const store = createVersionedSaveStore({
      storageKey: "save:v2",
      version: 2,
      defaultData: () => ({ best: null as number | null }),
      migrate: (raw) => ({ best: (raw as { best?: number }).best ?? null }),
      storage,
    });
    expect(store.load()).toEqual({ best: 45 });
    expect(store.save({ best: 38 })).toBe(true);
    expect(store.load()).toEqual({ best: 38 });
    expect(store.clear()).toBe(true);
    expect(mem.has("save:v2")).toBe(false);
    expect(store.load()).toEqual({ best: null });

    // Stored `data: null` migrates `null` directly instead of wrapping `{ v, data, updatedAt }`
    mem.set("save:nullv", JSON.stringify({ v: 1, data: null, updatedAt: 1 }));
    let migratedInput: unknown = "unset";
    const nullMigrateStore = createVersionedSaveStore({
      storageKey: "save:nullv",
      version: 2,
      defaultData: () => ({ best: 0 }),
      migrate: (raw) => {
        migratedInput = raw;
        return { best: raw === null ? -1 : 99 };
      },
      storage,
    });
    expect(nullMigrateStore.load()).toEqual({ best: -1 });
    expect(migratedInput).toBeNull();

    expect(updateBestRecord(45, 38, "min")).toEqual({ best: 38, improved: true });
    expect(updateBestRecord(38, 42, "min")).toEqual({ best: 38, improved: false });
    expect(updateBestRecord(10, 25, "max")).toEqual({ best: 25, improved: true });
    expect(updateBestRecord(Number.NaN, Number.NaN, "max")).toEqual({ best: null, improved: false });

    const throwingStore = createVersionedSaveStore({
      storageKey: "save:quota",
      version: 1,
      defaultData: () => ({ best: 7 }),
      storage: {
        getItem: () => {
          throw new Error("SecurityError");
        },
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      },
    });
    expect(throwingStore.load()).toEqual({ best: 7 });
    expect(throwingStore.save({ best: 9 })).toBe(false);
  });

  it("detects CPU software renderers, calculates distance gain, and schedules procedural chimes cleanly", () => {
    expect(isSoftwareRendererHint("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))")).toBe(true);
    expect(isSoftwareRendererHint("llvmpipe (LLVM 15.0.7, 256 bits)")).toBe(true);
    expect(isSoftwareRendererHint("softpipe")).toBe(true);
    expect(isSoftwareRendererHint("ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0)")).toBe(true);
    expect(isSoftwareRendererHint("Microsoft Direct3D12 (WARP)")).toBe(true);
    expect(isSoftwareRendererHint("AMD Radeon RX 6700 XT")).toBe(false);

    expect(distanceAttenuatedGain(0, 10)).toBe(1);
    expect(distanceAttenuatedGain(10, 10)).toBe(0);
    expect(distanceAttenuatedGain(5, 10, 0.1, 1)).toBeCloseTo(0.55, 5);
    expect(distanceAttenuatedGain(Number.POSITIVE_INFINITY, 100, 2)).toBe(1);
    expect(distanceAttenuatedGain(100, 100, 2)).toBe(1);
    expect(distanceAttenuatedGain(5, 10, 0.2, Number.NaN)).toBeCloseTo(0.2 + 0.8 * Math.pow(0.5, 1.5), 5);
    expect(distanceAttenuatedGain(0, 10, 0.2, Number.POSITIVE_INFINITY)).toBe(1);

    // Compile-time + runtime routing check: real DOM AudioContext matches public signatures AND getBusNode("action") receives procedural tones
    const _verifyDomAudioTypes = (nativeCtx: AudioContext) => {
      const engine = new StudioAudioEngine({ contextFactory: () => nativeCtx });
      playProceduralTone(nativeCtx, { freqHz: 440 });
      playProceduralTone(engine.getContext(), { freqHz: 520 }, engine.getBusNode("action") ?? undefined);
      return engine;
    };
    void _verifyDomAudioTypes;

    const connectedTargets: unknown[] = [];
    let started = 0;
    let disconnected = 0;
    const busDest = { connect: (d: unknown) => d, disconnect: () => {} };
    const fakeCtx: SynthAudioContextLike = {
      state: "running",
      currentTime: 2,
      destination: { connect: (d) => d, disconnect: () => {} },
      createOscillator(): SynthOscillatorLike {
        const osc: SynthOscillatorLike = {
          type: "sine",
          frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          onended: null,
          connect: (d) => d,
          disconnect: () => {
            disconnected += 1;
          },
          start() {
            started += 1;
          },
          stop() {
            osc.onended?.(undefined as never);
          },
        };
        return osc;
      },
      createGain(): SynthGainLike {
        return {
          gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect(d: unknown) {
            connectedTargets.push(d);
            return d;
          },
          disconnect: () => {
            disconnected += 1;
          },
        };
      },
    };
    expect(playProceduralTone(fakeCtx, { freqHz: 440, endFreqHz: 520 }, busDest)).toBe(true);
    expect(connectedTargets).toContain(busDest);
    expect(playProceduralTone(fakeCtx, { freqHz: 440, type: "custom" as never })).toBe(false);
    expect(playProceduralChime(fakeCtx, [330, 392, 494])).toBe(3);
    expect(started).toBe(4);
    expect(disconnected).toBe(8);
  });

  it("round-trips binary icf-world-mp snapshots and validates room join URLs", () => {
    const code = generateRoomCode(() => 0.25);
    expect(normalizeRoomCode(code.toLowerCase())).toBe(code);
    expect(normalizeRoomCode("BAD!")).toBeNull();
    expect(parseJoinRoomFromSearch(`?join=${code.toLowerCase()}`)).toBe(code);
    expect(buildJoinShareUrl("https://ridgecity.icf.games/", code)).toBe(
      `https://ridgecity.icf.games/?join=${code}`
    );
    expect(buildJoinShareUrl("javascript:alert(1)//", code)).toBeNull();
    expect(
      buildWorldRelayWsUrl("https://icf-world-mp.example.workers.dev/#menu", "ridgecity", code)
    ).toBe(`wss://icf-world-mp.example.workers.dev/ws?game=ridgecity&room=${code}`);
    expect(buildWorldRelayWsUrl("localhost:8787", "ridgecity", code)).toBeNull();
    expect(computeReconnectDelayMs(3, { baseMs: 500, maxMs: 10000, jitterRatio: 0 })).toBe(4000);
    expect(computeReconnectDelayMs(10, { baseMs: 600, maxMs: 15000 }, () => 1)).toBe(15000);
    expect(new AdaptiveDprController({ devicePixelRatio: 0.75 }).getDpr()).toBeCloseTo(0.75, 5);
    expect(new AdaptiveDprController({ devicePixelRatio: 0.33 }).getDpr()).toBeCloseTo(0.33, 5);
    expect(new AdaptiveDprController({ devicePixelRatio: 1, minDpr: 1.5 }).getDpr()).toBe(1);

    const fracCtrl = new AdaptiveDprController({ devicePixelRatio: 1.3333, trialIntervalMs: 0 });
    expect(fracCtrl.getDpr()).toBeCloseTo(1.3333, 4);
    for (let i = 0; i < 60; i++) fracCtrl.recordFrame(16.67);
    expect(fracCtrl.isTrialActive()).toBe(false);
    expect(fracCtrl.getDpr()).toBeCloseTo(1.3333, 4);
    fracCtrl.reset();
    expect(fracCtrl.getDpr()).toBeCloseTo(1.3333, 4);

    const trialCtrl = new AdaptiveDprController({ devicePixelRatio: 1.6, initialDpr: 1.5 });
    for (let i = 0; i < 320 && !trialCtrl.isTrialActive(); i++) trialCtrl.recordFrame(16.67);
    expect(trialCtrl.isTrialActive()).toBe(true);
    expect(trialCtrl.getDpr()).toBeCloseTo(1.6, 5);
    for (let i = 0; i < 12; i++) trialCtrl.recordFrame(25);
    expect(trialCtrl.isTrialActive()).toBe(false);
    expect(trialCtrl.getDpr()).toBeCloseTo(1.5, 5);

    const glitchCtrl = new AdaptiveDprController({ devicePixelRatio: 2 });
    for (let i = 0; i < 11; i++) glitchCtrl.recordFrame(16.67);
    glitchCtrl.recordFrame(60);
    expect(glitchCtrl.getDpr()).toBe(2);

    const epochMs = 1767000000123.5;
    const encoded = encodeWorldSnapshot({
      tick: 42,
      serverTime: epochMs,
      players: [
        { slotId: 2, x: 12.25, y: 0.5, z: -44.75, yaw: 1.5, speed: 18, mode: 1, vehicleKind: 3, colorIdx: 4, flags: 7 },
        { slotId: 9, x: -8.5, y: 3.25, z: 19.5, yaw: -0.75, speed: 24.5, mode: 2, vehicleKind: 5, colorIdx: 11, flags: 99 },
      ],
    });
    const decoded = decodeWorldSnapshot(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded!.tick).toBe(42);
    expect(decoded!.serverTime).toBe(epochMs);
    expect(decoded!.players).toHaveLength(2);
    expect(decoded!.players[0]).toMatchObject({ slotId: 2, mode: 1, vehicleKind: 3, colorIdx: 4, flags: 7 });
    expect(decoded!.players[0]!.x).toBeCloseTo(12.25, 4);
    expect(decoded!.players[0]!.y).toBeCloseTo(0.5, 4);
    expect(decoded!.players[0]!.z).toBeCloseTo(-44.75, 4);
    expect(decoded!.players[0]!.yaw).toBeCloseTo(1.5, 4);
    expect(decoded!.players[0]!.speed).toBeCloseTo(18, 4);
    expect(decoded!.players[1]).toMatchObject({ slotId: 9, mode: 2, vehicleKind: 5, colorIdx: 11, flags: 99 });
    expect(decoded!.players[1]!.x).toBeCloseTo(-8.5, 4);
    expect(decoded!.players[1]!.y).toBeCloseTo(3.25, 4);
    expect(decoded!.players[1]!.z).toBeCloseTo(19.5, 4);
    expect(decoded!.players[1]!.yaw).toBeCloseTo(-0.75, 4);
    expect(decoded!.players[1]!.speed).toBeCloseTo(24.5, 4);
    expect(encoded.byteLength).toBe(15 + 2 * 28);
    expect(decodeWorldSnapshot(encoded.slice(0, 5))).toBeNull();
    // Trailing garbage bytes or mismatched player count header must be rejected
    const withTrailingByte = new Uint8Array(encoded.byteLength + 1);
    withTrailingByte.set(encoded, 0);
    expect(decodeWorldSnapshot(withTrailingByte)).toBeNull();
    const forgedCount = new Uint8Array(encoded);
    forgedCount[13] = 1;
    expect(decodeWorldSnapshot(forgedCount)).toBeNull();

    // Extreme finite float64 inputs (1e39) clamp cleanly so float32 overflow never invalidates the snapshot
    const extremeEncoded = encodeWorldSnapshot({
      tick: 99,
      serverTime: epochMs,
      players: [{ slotId: 1, x: 1e39, y: -1e39, z: 0, yaw: 0, speed: 1e39, mode: 0, vehicleKind: 0, colorIdx: 0, flags: 0 }],
    });
    const extremeDecoded = decodeWorldSnapshot(extremeEncoded);
    expect(extremeDecoded).not.toBeNull();
    expect(Number.isFinite(extremeDecoded!.players[0]!.x)).toBe(true);
  });

  it("scaffolds 2D/3D projects cleanly, builds 2D without three, and enforces fail-closed QA leak checks", { timeout: 30000 }, () => {
    const removeDirBottomUp = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) removeDirBottomUp(full);
        else fs.unlinkSync(full);
      }
      fs.rmdirSync(dir);
    };

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "icf-core-cli-"));
    const proj2d = path.join(tmpRoot, "demo-2d");
    const repoModules = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../node_modules");
    const binDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin");
    try {
      execFileSync(process.execPath, [
        path.join(binDir, "create-icf-game.mjs"),
        proj2d,
        "--name",
        "demo-2d",
        "--title",
        "</title><script>alert(1)</script>",
        "--mode",
        "2d",
      ]);
      expect(fs.existsSync(path.join(proj2d, "src/core/icf/toon.ts"))).toBe(false);
      expect(fs.readFileSync(path.join(proj2d, "index.html"), "utf8")).not.toContain("<script>alert(1)</script>");
      expect(fs.readFileSync(path.join(proj2d, "public/privacy.html"), "utf8")).not.toContain("<script>alert(1)</script>");
      expect(fs.readFileSync(path.join(proj2d, "public/tos.html"), "utf8")).not.toContain("<script>alert(1)</script>");
      expect(fs.readFileSync(path.join(proj2d, "src/core/icf/renderer.ts"), "utf8")).not.toContain('from "three"');

      // Construct an isolated node_modules WITHOUT three or @types/three to prove 2D builds genuinely free of three
      const isolatedMods = path.join(proj2d, "node_modules");
      fs.mkdirSync(isolatedMods, { recursive: true });
      for (const ent of fs.readdirSync(repoModules, { withFileTypes: true })) {
        if (ent.name === "three") continue;
        if (ent.name === "@types") {
          const typesDir = path.join(isolatedMods, "@types");
          fs.mkdirSync(typesDir, { recursive: true });
          for (const tEnt of fs.readdirSync(path.join(repoModules, "@types"), { withFileTypes: true })) {
            if (tEnt.name === "three") continue;
            fs.symlinkSync(path.join(repoModules, "@types", tEnt.name), path.join(typesDir, tEnt.name));
          }
          continue;
        }
        fs.symlinkSync(path.join(repoModules, ent.name), path.join(isolatedMods, ent.name));
      }
      execFileSync(path.join(repoModules, ".bin/tsc"), ["--noEmit"], { cwd: proj2d });
      execFileSync(path.join(repoModules, ".bin/vite"), ["build"], { cwd: proj2d });

      const cleanQa = execFileSync(
        process.execPath,
        [path.join(binDir, "icf-qa.mjs"), "--assert-no-qa-leak", path.join(proj2d, "dist")],
        { encoding: "utf8" }
      );
      expect(JSON.parse(cleanQa).ok).toBe(true);

      // Positive leak hits for __qa* AND globalThis.__GAME__ / bracketed __GAME__, including .cjs bundles
      for (const bad of ["window.__qaPose = () => {};\n", "globalThis.__GAME__={};\n", 'w["__GAME__"]={};\n']) {
        const leakFile = path.join(proj2d, "dist/leaked.cjs");
        fs.writeFileSync(leakFile, bad);
        expect(() =>
          execFileSync(process.execPath, [
            path.join(binDir, "icf-qa.mjs"),
            "--assert-no-qa-leak",
            path.join(proj2d, "dist"),
          ], { stdio: "pipe" })
        ).toThrow();
        fs.unlinkSync(leakFile);
      }

      // Symlinked directory inside scanned dist MUST fail closed (never silently skipped)
      const extDir = path.join(tmpRoot, "ext-leak");
      fs.mkdirSync(extDir, { recursive: true });
      fs.writeFileSync(path.join(extDir, "secret.js"), "window.__qaPose=1;\n");
      const symAssets = path.join(proj2d, "dist/sym-assets");
      fs.symlinkSync(extDir, symAssets);
      expect(() =>
        execFileSync(process.execPath, [
          path.join(binDir, "icf-qa.mjs"),
          "--assert-no-qa-leak",
          path.join(proj2d, "dist"),
        ], { stdio: "pipe" })
      ).toThrow();
      fs.unlinkSync(symAssets);

      // Conflicting --url/--dist OR --assert-no-qa-leak paired with browser-only flags MUST fail closed
      let conflictErr = "";
      try {
        execFileSync(
          process.execPath,
          [path.join(binDir, "icf-qa.mjs"), "--url", "http://127.0.0.1:1/", "--dist", path.join(proj2d, "dist")],
          { encoding: "utf8", stdio: "pipe" }
        );
      } catch (err) {
        conflictErr = String((err as { stderr?: unknown }).stderr ?? "");
      }
      expect(conflictErr).toContain("Specify either --url or --dist, not both");

      for (const singleFlag of [["--wait-ms", "100"], ["--min-font-px", "16"], ["--canvas"]]) {
        let errText = "";
        try {
          execFileSync(
            process.execPath,
            [path.join(binDir, "icf-qa.mjs"), "--assert-no-qa-leak", path.join(proj2d, "dist"), ...singleFlag],
            { encoding: "utf8", stdio: "pipe" }
          );
        } catch (err) {
          errText = String((err as { stderr?: unknown }).stderr ?? "");
        }
        expect(errText).toContain("require --url or --dist");
      }

      // icf-sync --check-no-three rejects comments/multiline/template-literal/toon dependencies without false-positives on "threeish"
      const checkDir = path.join(tmpRoot, "no-three-check");
      fs.mkdirSync(checkDir, { recursive: true });
      const checkFile = path.join(checkDir, "probe.ts");
      for (const badCode of [
        'import(/* @vite-ignore */ "three");\n',
        'import "thr\\u0065e";\n',
        "import(`three/addons/${'x'}.js`);\n",
        'export * from "./toon.js";\n',
        'export * from"three/webgpu";\n',
      ]) {
        fs.writeFileSync(checkFile, badCode);
        expect(() =>
          execFileSync(process.execPath, [path.join(binDir, "icf-sync.mjs"), "--check-no-three", checkDir], { stdio: "pipe" })
        ).toThrow();
      }
      fs.writeFileSync(checkFile, 'const doc = \'import { Scene } from "three";\'; const s = import("threeish"); void doc; void s;\n');
      // Also invoke via a bin-style symlink to verify realpath-based isCliEntry detection runs main()
      const symBin = path.join(tmpRoot, "icf-sync");
      fs.symlinkSync(path.join(binDir, "icf-sync.mjs"), symBin);
      const okCheck = execFileSync(
        process.execPath,
        [symBin, "--check-no-three", checkDir],
        { encoding: "utf8", stdio: "pipe" }
      );
      expect(JSON.parse(okCheck).ok).toBe(true);

      // Mid-chain ENOSPC after creating src/ rolls back every created directory cleanly (zero leftover src/)
      const enospcRoot = path.join(tmpRoot, "enospc-sync");
      fs.mkdirSync(enospcRoot, { recursive: true });
      const syncPath = path.join(binDir, "icf-sync.mjs");
      let enospcFailed = false;
      try {
        execFileSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `import fs from "node:fs"; import { pathToFileURL } from "node:url";
const orig = fs.mkdirSync; let calls = 0;
fs.mkdirSync = (...args) => { calls += 1; if (calls === 2) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); return orig(...args); };
process.argv = [process.execPath, ${JSON.stringify(syncPath)}, ${JSON.stringify(enospcRoot)}];
await import(pathToFileURL(${JSON.stringify(syncPath)}).href);`,
          ],
          { stdio: "pipe" }
        );
      } catch {
        enospcFailed = true;
      }
      expect(enospcFailed).toBe(true);
      expect(fs.existsSync(path.join(enospcRoot, "src"))).toBe(false);

      // create-icf-game validates explicit --name against npm naming rules (including builtins) and leaves zero partial dir on rejection
      for (const badName of ["My Game", "node_modules", "favicon.ico", "fs", "http", "demo~", "a".repeat(215)]) {
        const badPkgDir = path.join(tmpRoot, `bad-pkg-${badName.length}`);
        expect(() =>
          execFileSync(process.execPath, [path.join(binDir, "create-icf-game.mjs"), badPkgDir, "--name", badName], {
            stdio: "pipe",
          })
        ).toThrow();
        expect(fs.existsSync(badPkgDir)).toBe(false);
      }

      // Scaffold and build a genuine 3D project and verify its `three` dependency & build succeed
      const proj3d = path.join(tmpRoot, "demo-3d");
      execFileSync(process.execPath, [path.join(binDir, "create-icf-game.mjs"), proj3d, "--name", "demo-3d", "--mode", "3d"], {
        stdio: "pipe",
      });
      const pkg3d = JSON.parse(fs.readFileSync(path.join(proj3d, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>;
      };
      expect(pkg3d.dependencies?.three).toBe("0.188.0");
      fs.symlinkSync(repoModules, path.join(proj3d, "node_modules"));
      execFileSync(path.join(repoModules, ".bin/tsc"), ["--noEmit"], { cwd: proj3d });
      execFileSync(path.join(repoModules, ".bin/vite"), ["build"], { cwd: proj3d });

      // icf-sync rejects unknown flags, directory symlinks, AND dangling file symlinks without creating outside files
      expect(() =>
        execFileSync(process.execPath, [path.join(binDir, "icf-sync.mjs"), proj2d, "--nothree"], { stdio: "pipe" })
      ).toThrow();
      const outsideDir = path.join(tmpRoot, "outside");
      fs.mkdirSync(outsideDir, { recursive: true });
      const symTarget = path.join(tmpRoot, "sym-proj");
      fs.mkdirSync(path.join(symTarget, "src/core"), { recursive: true });
      fs.symlinkSync(outsideDir, path.join(symTarget, "src/core/icf"));
      expect(() =>
        execFileSync(process.execPath, [path.join(binDir, "icf-sync.mjs"), symTarget], { stdio: "pipe" })
      ).toThrow();
      expect(fs.readdirSync(outsideDir)).toHaveLength(0);

      const danglingProj = path.join(tmpRoot, "dangling-proj");
      fs.mkdirSync(path.join(danglingProj, "src/core/icf"), { recursive: true });
      fs.symlinkSync(path.join(outsideDir, "created-via-dangling.ts"), path.join(danglingProj, "src/core/icf/save.ts"));
      expect(() =>
        execFileSync(process.execPath, [path.join(binDir, "icf-sync.mjs"), danglingProj], { stdio: "pipe" })
      ).toThrow();
      expect(fs.existsSync(path.join(outsideDir, "created-via-dangling.ts"))).toBe(false);

      // Unknown flags on icf-sync must leave zero directories behind on a nonexistent target
      const absentProj = path.join(tmpRoot, "never-created-sync");
      expect(() =>
        execFileSync(process.execPath, [path.join(binDir, "icf-sync.mjs"), absentProj, "--bad-flag"], { stdio: "pipe" })
      ).toThrow();
      expect(fs.existsSync(absentProj)).toBe(false);

      // Invalid numeric CLI flags, flag-swallowing options & missing leak directories MUST fail closed
      let minFontErr = "";
      try {
        execFileSync(
          process.execPath,
          [path.join(binDir, "icf-qa.mjs"), "--dist", path.join(proj2d, "dist"), "--min-font-selector", "a", "--min-font-px", "abc"],
          { encoding: "utf8", stdio: "pipe" }
        );
      } catch (err) {
        minFontErr = String((err as { stderr?: unknown }).stderr ?? "");
      }
      expect(minFontErr).toContain("requires a finite positive number");

      let missingValErr = "";
      try {
        execFileSync(
          process.execPath,
          [path.join(binDir, "icf-qa.mjs"), "--dist", path.join(proj2d, "dist"), "--out", "--canvas"],
          { encoding: "utf8", stdio: "pipe" }
        );
      } catch (err) {
        missingValErr = String((err as { stderr?: unknown }).stderr ?? "");
      }
      expect(missingValErr).toContain("requires a non-empty value");

      expect(() =>
        execFileSync(process.execPath, [
          path.join(binDir, "icf-qa.mjs"),
          "--assert-no-qa-leak",
          path.join(tmpRoot, "does-not-exist"),
        ])
      ).toThrow();

      // Switching from full 3D sync to --no-three without local edits cleans up stale toon.ts cleanly
      execFileSync(process.execPath, [path.join(binDir, "icf-sync.mjs"), proj2d]);
      expect(fs.existsSync(path.join(proj2d, "src/core/icf/toon.ts"))).toBe(true);
      execFileSync(process.execPath, [path.join(binDir, "icf-sync.mjs"), proj2d, "--no-three"]);
      expect(fs.existsSync(path.join(proj2d, "src/core/icf/toon.ts"))).toBe(false);

      // Re-sync 3D, edit toon.ts, and verify unforced --no-three refuses with exact message without writing renderer.ts / index.ts
      execFileSync(process.execPath, [path.join(binDir, "icf-sync.mjs"), proj2d]);
      expect(fs.existsSync(path.join(proj2d, "src/core/icf/toon.ts"))).toBe(true);
      fs.appendFileSync(path.join(proj2d, "src/core/icf/toon.ts"), "// edited toon\n");
      const rendBefore = fs.readFileSync(path.join(proj2d, "src/core/icf/renderer.ts"), "utf8");
      const idxBefore = fs.readFileSync(path.join(proj2d, "src/core/icf/index.ts"), "utf8");
      let staleErr = "";
      try {
        execFileSync(process.execPath, [path.join(binDir, "icf-sync.mjs"), proj2d, "--no-three"], {
          encoding: "utf8",
          stdio: "pipe",
        });
      } catch (err) {
        staleErr = String((err as { stderr?: unknown }).stderr ?? "");
      }
      expect(staleErr).toContain("Refusing to remove locally modified");
      expect(fs.existsSync(path.join(proj2d, "src/core/icf/toon.ts"))).toBe(true);
      expect(fs.readFileSync(path.join(proj2d, "src/core/icf/renderer.ts"), "utf8")).toBe(rendBefore);
      expect(fs.readFileSync(path.join(proj2d, "src/core/icf/index.ts"), "utf8")).toBe(idxBefore);

      execFileSync(process.execPath, [path.join(binDir, "icf-sync.mjs"), proj2d, "--no-three", "--force"]);
      expect(fs.existsSync(path.join(proj2d, "src/core/icf/toon.ts"))).toBe(false);

      // Local edit guard in icf-sync refuses silent overwrite unless --force, and --force restores clean contents
      fs.appendFileSync(path.join(proj2d, "src/core/icf/mobile.ts"), "// local edit\n");
      let modErr = "";
      try {
        execFileSync(process.execPath, [path.join(binDir, "icf-sync.mjs"), proj2d, "--no-three"], {
          encoding: "utf8",
          stdio: "pipe",
        });
      } catch (err) {
        modErr = String((err as { stderr?: unknown }).stderr ?? "");
      }
      expect(modErr).toContain("Refusing to overwrite locally modified");
      execFileSync(process.execPath, [path.join(binDir, "icf-sync.mjs"), proj2d, "--no-three", "--force"]);
      expect(fs.readFileSync(path.join(proj2d, "src/core/icf/mobile.ts"), "utf8")).not.toContain("// local edit");
    } finally {
      removeDirBottomUp(tmpRoot);
    }
  });

  it("catches ImportTypeNode and ImportEqualsDeclaration in icf-sync no-three AST check", () => {
    const syncPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/icf-sync.mjs");
    const out = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { hasForbiddenNoThreeImport } from ${JSON.stringify(syncPath)};
         console.log(JSON.stringify({
           importType: hasForbiddenNoThreeImport('export type S = import("three").Scene;'),
           importEquals: hasForbiddenNoThreeImport('import T = require("three");'),
           localHelper: hasForbiddenNoThreeImport('export type S = import("./threeHelper").Scene;'),
         }));`,
      ],
      { encoding: "utf8" }
    );
    expect(JSON.parse(out.trim())).toEqual({
      importType: true,
      importEquals: true,
      localHelper: false,
    });
  });

  it("keeps circle/polygon clip-path targets and fixed elements inside zero-height overflow:hidden ancestors visible in both icf-qa walkers", () => {
    const qaPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/icf-qa.mjs");
    const qaSrc = fs.readFileSync(qaPath, "utf8");
    const evalScript = `
      const src = ${JSON.stringify(qaSrc)};
      const m1 = src.match(/const establishesFixedCB = \\(st\\) => \\{[\\s\\S]*?const getCanvasClippedBox = \\(node\\) => \\{[\\s\\S]*?return \\{ width: Math\\.max\\(0, box\\.right - box\\.left\\), height: Math\\.max\\(0, box\\.bottom - box\\.top\\) \\};\\s*\\};/);
      const m2 = src.match(/\\n          const establishesFixedCB = \\(st\\) => \\{[\\s\\S]*?const getVisibleClipRect = \\(el\\) => \\{[\\s\\S]*?height: Math\\.max\\(0, box\\.bottom - box\\.top\\),\\s*\\};\\s*\\};/);
      if (!m1 || !m2) throw new Error("missing helper block(s): m1=" + !!m1 + " m2=" + !!m2);
      const parsePx = (v) => { const n = Number.parseFloat(v); return Number.isFinite(n) && n > 0 ? n : 0; };
      const runSuite = (label, code, walkerName) => {
        const styles = new WeakMap();
        const mk = (tag, st, r, parent = null) => {
          const rect = { ...r, width: r.right - r.left, height: r.bottom - r.top };
          const el = { tag, nodeType: 1, parentElement: parent, getBoundingClientRect: () => rect };
          styles.set(el, st);
          return el;
        };
        const docEl = { nodeType: 1, parentElement: null, getBoundingClientRect: () => ({ left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844 }) };
        const bodyEl = { nodeType: 1, parentElement: docEl, getBoundingClientRect: () => ({ left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844 }) };
        styles.set(docEl, { overflowX: "visible", overflowY: "visible", clipPath: "none" });
        styles.set(bodyEl, { overflowX: "visible", overflowY: "visible", clipPath: "none" });
        globalThis.document = { documentElement: docEl, body: bodyEl };
        globalThis.window = { innerHeight: 844, innerWidth: 390 };
        globalThis.getComputedStyle = (el) => styles.get(el) || { overflowX: "visible", overflowY: "visible", clipPath: "none", position: "static" };
        const expectedW = 390;
        const fn = label === "canvas"
          ? new Function("expectedW", code + "; return { " + walkerName + ", applyCssClipPath, establishesFixedCB };")
          : new Function("parsePx", "expectedW", code + "; return { " + walkerName + ", applyCssClipPath, establishesFixedCB };");
        const { applyCssClipPath, establishesFixedCB, [walkerName]: walk } = label === "canvas" ? fn(expectedW) : fn(parsePx, expectedW);
        const base = { left: 10, top: 10, right: 74, bottom: 74 };
        const baseR = { ...base, width: 64, height: 64 };
        const nonEmptyShapes = [
          "circle(at 20px 20px)",
          "ellipse()",
          "ellipse(at 50% 50%)",
          "circle(calc(50% - 4px))",
          "circle(50% at 50% 50%)",
          "polygon(50% 0%, 100% 100%, 0% 100%)",
        ].map((cp) => {
          const b = applyCssClipPath(base, baseR, cp);
          return b.right - b.left > 0 && b.bottom - b.top > 0;
        });
        const zeroShapes = ["circle(0px)", "ellipse(0px 0px)", "polygon()", 'path("")'].map((cp) => {
          const b = applyCssClipPath(base, baseR, cp);
          return b.right - b.left === 0 || b.bottom - b.top === 0;
        });
        const zeroH = mk("div", { overflowX: "hidden", overflowY: "hidden", clipPath: "none", transform: "none" }, { left: 0, top: 0, right: 390, bottom: 0 }, bodyEl);
        const fixedEl = mk("canvas", { position: "fixed", clipPath: "none" }, { left: 0, top: 0, right: 390, bottom: 844 }, zeroH);
        const fixedWrap = mk("div", { position: "fixed", overflowX: "visible", overflowY: "visible", clipPath: "none" }, { left: 0, top: 0, right: 390, bottom: 844 }, zeroH);
        const staticChild = mk("button", { position: "static", clipPath: "none" }, { left: 300, top: 700, right: 364, bottom: 764 }, fixedWrap);
        const clippedAnc = mk("div", { position: "static", overflowX: "visible", overflowY: "visible", clipPath: "inset(100%)" }, { left: 0, top: 0, right: 390, bottom: 844 }, bodyEl);
        const fixedInClip = mk("button", { position: "fixed", clipPath: "none" }, { left: 10, top: 10, right: 74, bottom: 74 }, clippedAnc);
        const translatedAnc = mk("div", { position: "static", overflowX: "hidden", overflowY: "hidden", translate: "10px 0", clipPath: "none" }, { left: 0, top: 0, right: 390, bottom: 0 }, bodyEl);
        const fixedInTranslate = mk("canvas", { position: "fixed", clipPath: "none" }, { left: 0, top: 0, right: 390, bottom: 844 }, translatedAnc);
        return {
          label,
          allNonEmpty: nonEmptyShapes.every(Boolean),
          allZero: zeroShapes.every(Boolean),
          fixedH: walk(fixedEl).height,
          staticInFixedH: walk(staticChild).height,
          fixedInClipH: walk(fixedInClip).height,
          fixedInTranslateH: walk(fixedInTranslate).height,
          translateCB: establishesFixedCB({ translate: "10px 0" }),
          rotateCB: establishesFixedCB({ rotate: "45deg" }),
          scaleCB: establishesFixedCB({ scale: "1.2" }),
        };
      };
      console.log(JSON.stringify([
        runSuite("canvas", m1[0], "getCanvasClippedBox"),
        runSuite("hud", m2[0], "getVisibleClipRect"),
      ]));
    `;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", evalScript], { encoding: "utf8" });
    expect(JSON.parse(out.trim())).toEqual([
      {
        label: "canvas",
        allNonEmpty: true,
        allZero: true,
        fixedH: 844,
        staticInFixedH: 64,
        fixedInClipH: 0,
        fixedInTranslateH: 0,
        translateCB: true,
        rotateCB: true,
        scaleCB: true,
      },
      {
        label: "hud",
        allNonEmpty: true,
        allZero: true,
        fixedH: 844,
        staticInFixedH: 64,
        fixedInClipH: 0,
        fixedInTranslateH: 0,
        translateCB: true,
        rotateCB: true,
        scaleCB: true,
      },
    ]);
  });
});
