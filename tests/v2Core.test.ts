import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  AdaptiveDprController,
  MIN_TOUCH_TARGET_PX,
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

    // Clamped past radius
    stick.move(1, 220, 100);
    expect(stick.getSample().magnitude).toBeCloseTo(1, 5);
    expect(stick.getSample().x).toBeCloseTo(1, 5);
    expect(stick.getSample().y).toBeCloseTo(0, 5);

    expect(stick.end(2)).toBe(false);
    expect(stick.end(1)).toBe(true);
    expect(stick.getSample().active).toBe(false);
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

    expect(updateBestRecord(45, 38, "min")).toEqual({ best: 38, improved: true });
    expect(updateBestRecord(38, 42, "min")).toEqual({ best: 38, improved: false });
    expect(updateBestRecord(10, 25, "max")).toEqual({ best: 25, improved: true });
  });

  it("detects CPU software renderers, calculates distance gain, and schedules procedural chimes cleanly", () => {
    expect(isSoftwareRendererHint("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))")).toBe(true);
    expect(isSoftwareRendererHint("llvmpipe (LLVM 15.0.7, 256 bits)")).toBe(true);
    expect(isSoftwareRendererHint("AMD Radeon RX 6700 XT")).toBe(false);

    expect(distanceAttenuatedGain(0, 10)).toBe(1);
    expect(distanceAttenuatedGain(10, 10)).toBe(0);
    expect(distanceAttenuatedGain(5, 10, 0.1, 1)).toBeCloseTo(0.55, 5);

    let started = 0;
    let disconnected = 0;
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
            osc.onended?.();
          },
        };
        return osc;
      },
      createGain(): SynthGainLike {
        return {
          gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect: (d) => d,
          disconnect: () => {
            disconnected += 1;
          },
        };
      },
    };
    expect(playProceduralTone(fakeCtx, { freqHz: 440, endFreqHz: 520 })).toBe(true);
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
    expect(buildWorldRelayWsUrl("https://icf-world-mp.example.workers.dev", "ridgecity", code)).toBe(
      `wss://icf-world-mp.example.workers.dev/ws?game=ridgecity&room=${code}`
    );
    expect(computeReconnectDelayMs(3, { baseMs: 500, maxMs: 10000, jitterRatio: 0 })).toBe(4000);
    expect(new AdaptiveDprController({ devicePixelRatio: 0.75 }).getDpr()).toBeCloseTo(0.75, 5);
    expect(new AdaptiveDprController({ devicePixelRatio: 0.33 }).getDpr()).toBeCloseTo(0.33, 5);
    expect(new AdaptiveDprController({ devicePixelRatio: 1, minDpr: 1.5 }).getDpr()).toBe(1);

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

    const encoded = encodeWorldSnapshot({
      tick: 42,
      serverTime: 123.5,
      players: [
        { slotId: 2, x: 12.25, y: 0.5, z: -44.75, yaw: 1.5, speed: 18, mode: 1, vehicleKind: 3, colorIdx: 4, flags: 7 },
      ],
    });
    const decoded = decodeWorldSnapshot(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded!.tick).toBe(42);
    expect(decoded!.players[0]).toMatchObject({ slotId: 2, mode: 1, vehicleKind: 3, colorIdx: 4, flags: 7 });
    expect(decoded!.players[0]!.x).toBeCloseTo(12.25, 4);
    expect(decoded!.players[0]!.z).toBeCloseTo(-44.75, 4);
    expect(decodeWorldSnapshot(encoded.slice(0, 5))).toBeNull();
  });

  it("scaffolds a valid game project via create-icf-game and verifies icf-qa leak scan", () => {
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
    const projDir = path.join(tmpRoot, "demo-game");
    const binDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin");
    try {
      execFileSync(process.execPath, [
        path.join(binDir, "create-icf-game.mjs"),
        projDir,
        "--name",
        "demo-game",
        "--mode",
        "2d",
      ]);
      expect(fs.existsSync(path.join(projDir, "src/core/icf/index.ts"))).toBe(true);
      expect(fs.existsSync(path.join(projDir, "src/core/icf/mobile.ts"))).toBe(true);
      expect(fs.existsSync(path.join(projDir, ".github/workflows/ci.yml"))).toBe(true);

      const qaOut = execFileSync(
        process.execPath,
        [path.join(binDir, "icf-qa.mjs"), "--assert-no-qa-leak", path.join(projDir, "src")],
        { encoding: "utf8" }
      );
      expect(JSON.parse(qaOut).ok).toBe(true);
    } finally {
      removeDirBottomUp(tmpRoot);
    }
  });
});
