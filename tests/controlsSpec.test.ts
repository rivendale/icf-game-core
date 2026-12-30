import { describe, expect, it } from "vitest";
import {
  FORTNITE_PLUS_ACTIONS,
  createHintCounter,
  createTapHoldTracker,
  filterContextHints,
  getRadialSliceCenterAngle,
  pickRadialSlice,
  resolveSmartPing,
  type ContextHint,
  type StorageLike,
} from "../src/index.js";

describe("ICF Fortnite+ controlsSpec", () => {
  it("exposes immutable FORTNITE_PLUS_ACTIONS (including nested codes) without RB hotbar collision", () => {
    const expectedCore = [
      "move",
      "look",
      "fire",
      "aim",
      "jump",
      "sprint",
      "crouch",
      "reload",
      "interact",
      "hotbar",
      "map",
      "pause",
    ] as const;
    const expectedCommand = [
      "smartPing",
      "dangerPing",
      "commandWheel",
      "mapPing",
    ] as const;

    for (const id of expectedCore) {
      const spec = FORTNITE_PLUS_ACTIONS[id];
      expect(spec.id).toBe(id);
      expect(spec.category).toBe("core");
      expect(spec.desktop.length).toBeGreaterThan(0);
      expect(spec.gamepad.length).toBeGreaterThan(0);
      expect(spec.touch.length).toBeGreaterThan(0);
      expect(Object.isFrozen(spec)).toBe(true);
      if (spec.codes) {
        expect(Object.isFrozen(spec.codes)).toBe(true);
      }
    }

    for (const id of expectedCommand) {
      const spec = FORTNITE_PLUS_ACTIONS[id];
      expect(spec.id).toBe(id);
      expect(spec.category).toBe("command");
      expect(Object.isFrozen(spec)).toBe(true);
      if (spec.codes) {
        expect(Object.isFrozen(spec.codes)).toBe(true);
      }
    }

    expect(Object.isFrozen(FORTNITE_PLUS_ACTIONS)).toBe(true);
    expect(FORTNITE_PLUS_ACTIONS.hotbar.gamepad).not.toContain("RB");
    expect(FORTNITE_PLUS_ACTIONS.crouch.codes).toEqual(["KeyC"]);
    expect(FORTNITE_PLUS_ACTIONS.mapPing.codes).toBeUndefined();
    expect(FORTNITE_PLUS_ACTIONS.smartPing.desktop).toContain("MMB");
    expect(FORTNITE_PLUS_ACTIONS.smartPing.gamepad).toContain("RB");
    expect(FORTNITE_PLUS_ACTIONS.smartPing.touch).toContain("PING");
    expect(FORTNITE_PLUS_ACTIONS.dangerPing.gesture).toBe("double_tap");
    expect(FORTNITE_PLUS_ACTIONS.commandWheel.desktop).toContain("V");
    expect(FORTNITE_PLUS_ACTIONS.commandWheel.desktop).toContain("Q");
    expect(FORTNITE_PLUS_ACTIONS.mapPing.desktop).toContain("M");
  });

  it("picks radial slices clockwise from 12 o'clock across 4/6/8 slices, exact boundaries, deadzone, and invalid args", () => {
    // 4 slices: 0=Top(N), 1=Right(E), 2=Bottom(S), 3=Left(W)
    expect(pickRadialSlice(0, -40, 4)).toBe(0);
    expect(pickRadialSlice(40, 0, 4)).toBe(1);
    expect(pickRadialSlice(0, 40, 4)).toBe(2);
    expect(pickRadialSlice(-40, 0, 4)).toBe(3);

    // 8 slices: N=0, NE=1, E=2, SE=3, S=4, SW=5, W=6, NW=7
    expect(pickRadialSlice(0, -50, 8)).toBe(0);
    expect(pickRadialSlice(50, -50, 8)).toBe(1);
    expect(pickRadialSlice(50, 0, 8)).toBe(2);
    expect(pickRadialSlice(50, 50, 8)).toBe(3);
    expect(pickRadialSlice(0, 50, 8)).toBe(4);
    expect(pickRadialSlice(-50, 50, 8)).toBe(5);
    expect(pickRadialSlice(-50, 0, 8)).toBe(6);
    expect(pickRadialSlice(-50, -50, 8)).toBe(7);

    // 6 slices around the clock + exact clockwise boundaries (e.g. +X axis is boundary between 1 and 2 -> 2)
    for (let i = 0; i < 6; i += 1) {
      const a = -Math.PI / 2 + (i * Math.PI * 2) / 6;
      expect(pickRadialSlice(Math.cos(a) * 60, Math.sin(a) * 60, 6)).toBe(i);
    }
    expect(pickRadialSlice(1, 0, 6)).toBe(2);
    expect(pickRadialSlice(-1, 0, 6)).toBe(5);

    // Exact clockwise boundaries across 4, 6, and 8 slices advance consistently to the clockwise slice
    for (const sliceCount of [4, 6, 8]) {
      const step = (Math.PI * 2) / sliceCount;
      for (let i = 0; i < sliceCount; i += 1) {
        const boundaryAngle = -Math.PI / 2 + (i - 0.5) * step;
        expect(
          pickRadialSlice(Math.cos(boundaryAngle) * 50, Math.sin(boundaryAngle) * 50, sliceCount)
        ).toBe(i);
      }
    }

    // Sub-boundary check around -3*PI/4 (NW diagonal for 4 slices)
    expect(pickRadialSlice(-10, -10, 4)).toBe(0);
    expect(pickRadialSlice(-10.01, -9.99, 4)).toBe(3);
    expect(pickRadialSlice(-9.99, -10.01, 4)).toBe(0);

    // Deadzone checks (origin always -1; explicit deadzonePx inclusive)
    expect(pickRadialSlice(0, 0, 4)).toBe(-1);
    expect(pickRadialSlice(0, 0, 4, 0)).toBe(-1);
    expect(pickRadialSlice(10, -10, 4, 20)).toBe(-1);
    expect(pickRadialSlice(0, -20, 4, 20)).toBe(-1);
    expect(pickRadialSlice(0, -21, 4, 20)).toBe(0);

    // Invalid argument guards
    expect(pickRadialSlice(Number.NaN, -10, 4)).toBe(-1);
    expect(pickRadialSlice(10, Number.POSITIVE_INFINITY, 4)).toBe(-1);
    expect(pickRadialSlice(10, -10, 0)).toBe(-1);
    expect(pickRadialSlice(10, -10, -4)).toBe(-1);
    expect(pickRadialSlice(10, -10, 4.5)).toBe(-1);
    expect(pickRadialSlice(10, -10, Number.NaN)).toBe(-1);
    expect(pickRadialSlice(10, -10, 4, -1)).toBe(-1);
    expect(pickRadialSlice(10, -10, 4, Number.NaN)).toBe(-1);
  });

  it("computes getRadialSliceCenterAngle starting at -PI/2, rejects out-of-range indices, and round-trips", () => {
    expect(getRadialSliceCenterAngle(0, 4)).toBeCloseTo(-Math.PI / 2, 10);
    expect(getRadialSliceCenterAngle(1, 4)).toBeCloseTo(0, 10);
    expect(getRadialSliceCenterAngle(2, 4)).toBeCloseTo(Math.PI / 2, 10);
    expect(getRadialSliceCenterAngle(3, 4)).toBeCloseTo(Math.PI, 10);

    for (const sliceCount of [4, 6, 8]) {
      for (let i = 0; i < sliceCount; i += 1) {
        const angle = getRadialSliceCenterAngle(i, sliceCount);
        expect(pickRadialSlice(Math.cos(angle), Math.sin(angle), sliceCount)).toBe(i);
        expect(
          pickRadialSlice(Math.cos(angle) * 64, Math.sin(angle) * 64, sliceCount, 16)
        ).toBe(i);
      }
    }

    expect(Number.isNaN(getRadialSliceCenterAngle(-1, 4))).toBe(true);
    expect(Number.isNaN(getRadialSliceCenterAngle(4, 4))).toBe(true);
    expect(Number.isNaN(getRadialSliceCenterAngle(1.5, 4))).toBe(true);
    expect(Number.isNaN(getRadialSliceCenterAngle(0, 0))).toBe(true);
    expect(Number.isNaN(getRadialSliceCenterAngle(0, -3))).toBe(true);
    expect(Number.isNaN(getRadialSliceCenterAngle(0, 4.5))).toBe(true);
    expect(Number.isNaN(getRadialSliceCenterAngle(Number.NaN, 4))).toBe(true);
  });

  it("discriminates tap, double_tap (including exact 350ms boundary), hold_release, cancel, and invalid/backwards up", () => {
    const tracker = createTapHoldTracker(220, 350);

    // Up without down -> ignore
    expect(tracker.up(100)).toEqual({ kind: "ignore", durationMs: 0 });
    expect(tracker.isHoldActive(100)).toBe(false);

    // Single tap (< 220ms)
    expect(tracker.down(1000)).toBe(true);
    // Duplicate down while held must not overwrite downAtMs
    expect(tracker.down(1150)).toBe(false);
    expect(tracker.isHoldActive(1219)).toBe(false);
    expect(tracker.up(1120)).toEqual({ kind: "tap", durationMs: 120 });

    // Second tap within 350ms -> double_tap
    expect(tracker.down(1250)).toBe(true);
    expect(tracker.up(1320)).toEqual({ kind: "double_tap", durationMs: 70 });

    // Third quick tap after double_tap starts fresh -> tap (not double_tap)
    expect(tracker.down(1380)).toBe(true);
    expect(tracker.up(1430)).toEqual({ kind: "tap", durationMs: 50 });

    // Exact 350ms double-tap boundary (inclusive) vs 351ms (exclusive)
    const boundaryTracker = createTapHoldTracker(220, 350);
    expect(boundaryTracker.down(0)).toBe(true);
    expect(boundaryTracker.up(50)).toEqual({ kind: "tap", durationMs: 50 });
    expect(boundaryTracker.down(350)).toBe(true);
    expect(boundaryTracker.up(400)).toEqual({ kind: "double_tap", durationMs: 50 });

    expect(boundaryTracker.down(1000)).toBe(true);
    expect(boundaryTracker.up(1050)).toEqual({ kind: "tap", durationMs: 50 });
    expect(boundaryTracker.down(1360)).toBe(true);
    expect(boundaryTracker.up(1401)).toEqual({ kind: "tap", durationMs: 41 });

    // Hold (>= 220ms) -> hold_release and clears double-tap history
    expect(tracker.down(2000)).toBe(true);
    expect(tracker.isHoldActive(2219)).toBe(false);
    expect(tracker.isHoldActive(2220)).toBe(true);
    expect(tracker.up(2260)).toEqual({ kind: "hold_release", durationMs: 260 });
    expect(tracker.isHoldActive(2500)).toBe(false);

    // Quick tap immediately after hold_release -> tap, not double_tap
    expect(tracker.down(2300)).toBe(true);
    expect(tracker.up(2350)).toEqual({ kind: "tap", durationMs: 50 });

    // Cancel aborts active hold and clears pending tap history
    expect(tracker.down(2400)).toBe(true);
    expect(tracker.isHoldActive(2700)).toBe(true);
    tracker.cancel();
    expect(tracker.isHoldActive(2700)).toBe(false);
    expect(tracker.up(2750)).toEqual({ kind: "ignore", durationMs: 0 });

    // up(NaN) clears pressed state and recovers cleanly on next press
    expect(tracker.down(Number.NaN)).toBe(false);
    expect(tracker.down(3000)).toBe(true);
    expect(tracker.up(Number.NaN)).toEqual({ kind: "ignore", durationMs: 0 });
    expect(tracker.isHoldActive(3500)).toBe(false);
    expect(tracker.down(3100)).toBe(true);
    expect(tracker.up(3150)).toEqual({ kind: "tap", durationMs: 50 });

    // Backwards release clock (down(0), up(50), down(500), up(200)) clears pressed & lastTapAtMs
    const clockTracker = createTapHoldTracker(220, 350);
    expect(clockTracker.down(0)).toBe(true);
    expect(clockTracker.up(50)).toEqual({ kind: "tap", durationMs: 50 });
    expect(clockTracker.down(500)).toBe(true);
    expect(clockTracker.isHoldActive(400)).toBe(false);
    expect(clockTracker.isHoldActive(Number.POSITIVE_INFINITY)).toBe(false);
    expect(clockTracker.up(200)).toEqual({ kind: "ignore", durationMs: 0 });
    expect(clockTracker.down(220)).toBe(true);
    expect(clockTracker.up(260)).toEqual({ kind: "tap", durationMs: 40 });
  });

  it("maps raycast targets and double-tap into semantic smart pings", () => {
    expect(resolveSmartPing(null)).toBeNull();
    expect(resolveSmartPing(null, true)).toBeNull();
    expect(resolveSmartPing({ kind: "sky" })).toBeNull();
    expect(resolveSmartPing({ kind: "sky" }, true)).toBeNull();

    expect(resolveSmartPing({ kind: "enemy" })).toBe("enemy");
    expect(resolveSmartPing({ kind: "ally" })).toBe("help");
    expect(resolveSmartPing({ kind: "objective_friendly" })).toBe("defend");
    expect(resolveSmartPing({ kind: "objective_enemy" })).toBe("attack");
    expect(resolveSmartPing({ kind: "objective_neutral" })).toBe("attack");
    expect(resolveSmartPing({ kind: "ground" })).toBe("move");

    for (const kind of [
      "enemy",
      "ally",
      "objective_friendly",
      "objective_enemy",
      "objective_neutral",
      "ground",
    ] as const) {
      expect(resolveSmartPing({ kind }, true)).toBe("danger");
    }
  });

  it("tracks hint counts safely across normal, asymmetric write-fail, malformed, omitted, and inaccessible default storage", () => {
    const store = new Map<string, string>();
    const memStorage: StorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
      removeItem: (k) => void store.delete(k),
    };

    const c1 = createHintCounter("hint:ping", 3, memStorage);
    expect(c1.count()).toBe(0);
    expect(c1.shouldShow()).toBe(true);
    expect(c1.recordUse()).toBe(1);
    expect(c1.recordUse()).toBe(2);
    expect(c1.shouldShow()).toBe(true);
    expect(c1.recordUse()).toBe(3);
    expect(c1.shouldShow()).toBe(false);

    // Persists across separate counter instance
    const c2 = createHintCounter("hint:ping", 3, memStorage);
    expect(c2.count()).toBe(3);
    expect(c2.shouldShow()).toBe(false);
    c2.reset();
    expect(c2.count()).toBe(0);
    expect(c2.shouldShow()).toBe(true);
    expect(c1.count()).toBe(0);
    expect(c1.recordUse()).toBe(1);

    // Strict persisted count parsing rejects partial/negative/decimal strings
    for (const bad of ["3junk", "-1", "1.5", "not-a-number", " 2"]) {
      store.set("hint:corrupt", bad);
      const cCorrupt = createHintCounter("hint:corrupt", 2, memStorage);
      expect(cCorrupt.count()).toBe(0);
      expect(cCorrupt.shouldShow()).toBe(true);
    }

    // Asymmetric failure: read succeeds ("2"), setItem throws -> switches to authoritative memoryCount
    const writeFailStorage: StorageLike = {
      getItem: () => "2",
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    const cWriteFail = createHintCounter("hint:asym-write", 3, writeFailStorage);
    expect(cWriteFail.count()).toBe(2);
    expect(cWriteFail.shouldShow()).toBe(true);
    expect(cWriteFail.recordUse()).toBe(3);
    expect(cWriteFail.count()).toBe(3);
    expect(cWriteFail.shouldShow()).toBe(false);

    // Asymmetric failure: read succeeds ("2"), removeItem throws on reset -> stays 0 in memory
    const cResetFail = createHintCounter("hint:asym-reset", 3, writeFailStorage);
    expect(cResetFail.count()).toBe(2);
    cResetFail.reset();
    expect(cResetFail.count()).toBe(0);
    expect(cResetFail.shouldShow()).toBe(true);

    // Infinity cap disables retirement in counter and returns all matching hints in filter
    const cInf = createHintCounter("hint:inf", Infinity, memStorage);
    cInf.recordUse();
    expect(cInf.shouldShow()).toBe(true);
    expect(filterContextHints([{ id: "a", label: "A", states: ["on_foot"] }, { id: "b", label: "B", states: ["on_foot"] }], "on_foot", Infinity).length).toBe(2);

    // reset() still attempts removeItem after a quota-full setItem failure
    let removed = false;
    const quotaStorage: StorageLike = {
      getItem: () => "9",
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        removed = true;
      },
    };
    const cQuota = createHintCounter("hint:quota", 3, quotaStorage);
    cQuota.recordUse();
    cQuota.reset();
    expect(removed).toBe(true);

    // Omitted / null storage works in-memory without throwing
    const cNoStorage = createHintCounter("hint:none", 2, null);
    expect(cNoStorage.shouldShow()).toBe(true);
    cNoStorage.recordUse();
    cNoStorage.recordUse();
    expect(cNoStorage.count()).toBe(2);
    expect(cNoStorage.shouldShow()).toBe(false);
    cNoStorage.reset();
    expect(cNoStorage.count()).toBe(0);

    // Inaccessible default globalThis.localStorage getter when storage argument is omitted
    const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });
    try {
      const cDefaultBlocked = createHintCounter("hint:blocked", 2);
      expect(cDefaultBlocked.count()).toBe(0);
      expect(cDefaultBlocked.shouldShow()).toBe(true);
      expect(cDefaultBlocked.recordUse()).toBe(1);
      expect(cDefaultBlocked.recordUse()).toBe(2);
      expect(cDefaultBlocked.shouldShow()).toBe(false);
      cDefaultBlocked.reset();
      expect(cDefaultBlocked.count()).toBe(0);
    } finally {
      if (prevDescriptor) {
        Object.defineProperty(globalThis, "localStorage", prevDescriptor);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }

    // Zero cap never shows
    const cZero = createHintCounter("hint:zero", 0, memStorage);
    expect(cZero.shouldShow()).toBe(false);
  });

  it("filters context hints by active state, priority (including non-finite), malformed states, and maxCount", () => {
    const hints: ContextHint[] = [
      { id: "fire", label: "Fire", binding: "LMB", states: ["on_foot", "scoped"], priority: 90 },
      { id: "ping", label: "Smart Ping", binding: "MMB", states: ["*"], priority: 40 },
      { id: "reload", label: "Reload", binding: "R", states: ["on_foot", "in_cover"], priority: 80 },
      { id: "wheel", label: "Command Wheel", binding: "Hold V", states: ["on_foot"], priority: 70 },
      { id: "boost", label: "Turbo", binding: "Shift", states: ["in_vehicle"], priority: 100 },
      { id: "hidden", label: "Hidden Hint", binding: "H", states: ["on_foot"], priority: 999, visible: false },
      { id: "crouch", label: "Crouch", binding: "C", states: ["on_foot"], priority: 50 },
      { id: "spectate", label: "Next Ally", binding: "Space", states: ["dead"], priority: 100 },
    ];

    const onFoot = filterContextHints(hints, "on_foot");
    expect(onFoot.map((h) => h.id)).toEqual(["fire", "reload", "wheel", "crouch"]);

    const inVehicle = filterContextHints(hints, "in_vehicle", 4);
    expect(inVehicle.map((h) => h.id)).toEqual(["boost", "ping"]);

    const dead = filterContextHints(hints, "dead", 2);
    expect(dead.map((h) => h.id)).toEqual(["spectate", "ping"]);

    expect(filterContextHints(hints, "on_foot", 0)).toEqual([]);
    expect(filterContextHints(hints, "on_foot", -2)).toEqual([]);

    // Non-finite priority normalization ([1, NaN, 100] with maxCount = 1 -> [100]) + malformed states guard
    const withNonFinite: ContextHint[] = [
      { id: "low", label: "Low", states: ["on_foot"], priority: 1 },
      { id: "nan", label: "NaN", states: ["on_foot"], priority: Number.NaN },
      { id: "high", label: "High", states: ["on_foot"], priority: 100 },
      { id: "malformed", label: "Bad", states: null as unknown as string[], priority: 999 },
    ];
    expect(filterContextHints(withNonFinite, "on_foot", 1).map((h) => h.id)).toEqual(["high"]);
    expect(filterContextHints(withNonFinite, "on_foot", 4).map((h) => h.id)).toEqual([
      "high",
      "low",
      "nan",
    ]);

    // Tie-break preserves original order
    const tied: ContextHint[] = [
      { id: "a", label: "A", states: ["on_foot"], priority: 10 },
      { id: "b", label: "B", states: ["on_foot"], priority: 10 },
      { id: "c", label: "C", states: ["on_foot"] },
    ];
    expect(filterContextHints(tied, "on_foot", 3).map((h) => h.id)).toEqual(["a", "b", "c"]);
  });
});
