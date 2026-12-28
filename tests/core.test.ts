import { BoxGeometry, BackSide, NearestFilter, Timer } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AdaptiveDprController,
  DisposeRegistry,
  FrameClock,
  InputController,
  MAX_FIXED_STEP_SEC,
  StudioAudioEngine,
  TuneRegistry,
  createInkOutlineMesh,
  createLegalLinks,
  createRendererConfig,
  createSteppedGradientMap,
  registerPoseHook,
  type AudioContextLike,
  type BufferSourceNodeLike,
  type DynamicsCompressorNodeLike,
  type GainNodeLike,
  type StereoPannerNodeLike,
} from "../src/index.js";

class MockEmitter {
  private readonly listeners = new Map<string, Set<(ev: any) => void>>();

  addEventListener(type: string, fn: (ev: any) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (ev: any) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  emit(type: string, ev: any = {}): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(ev);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function makeMockAudioContext() {
  const nodesDisconnected: string[] = [];
  const createdSources: BufferSourceNodeLike[] = [];
  const createdGains: GainNodeLike[] = [];
  const createdLimiters: DynamicsCompressorNodeLike[] = [];
  const createdPanners: StereoPannerNodeLike[] = [];

  const makeParam = (initial = 0) => ({
    value: initial,
    setTargetAtTime(target: number) {
      this.value = target;
    },
  });

  const ctx: AudioContextLike = {
    state: "suspended",
    currentTime: 0,
    destination: {
      connect: (d) => d,
      disconnect: () => nodesDisconnected.push("destination"),
    },
    async resume() {
      ctx.state = "running";
    },
    createGain(): GainNodeLike {
      const g: GainNodeLike = {
        gain: makeParam(1),
        connect: (d) => d,
        disconnect: () => nodesDisconnected.push("gain"),
      };
      createdGains.push(g);
      return g;
    },
    createDynamicsCompressor(): DynamicsCompressorNodeLike {
      const c: DynamicsCompressorNodeLike = {
        threshold: makeParam(0),
        knee: makeParam(0),
        ratio: makeParam(1),
        attack: makeParam(0),
        release: makeParam(0),
        connect: (d) => d,
        disconnect: () => nodesDisconnected.push("compressor"),
      };
      createdLimiters.push(c);
      return c;
    },
    createStereoPanner(): StereoPannerNodeLike {
      const p: StereoPannerNodeLike = {
        pan: makeParam(0),
        connect: (d) => d,
        disconnect: () => nodesDisconnected.push("panner"),
      };
      createdPanners.push(p);
      return p;
    },
    createBufferSource(): BufferSourceNodeLike {
      const s: BufferSourceNodeLike = {
        buffer: null,
        playbackRate: makeParam(1),
        loop: false,
        onended: null,
        start: () => {},
        stop: () => {},
        connect: (d) => d,
        disconnect: () => nodesDisconnected.push("source"),
      };
      createdSources.push(s);
      return s;
    },
  };

  return { ctx, nodesDisconnected, createdSources, createdGains, createdLimiters, createdPanners };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("InputController", () => {
  it("gates pointer/touch to canvas target and clears on blur/visibilitychange/pause", () => {
    const win = new MockEmitter();
    const doc = Object.assign(new MockEmitter(), { hidden: false });
    const canvas = new MockEmitter();
    const hudButton = { id: "hud" };

    const input = new InputController({
      canvas,
      bindings: { jump: "Space", fire: "KeyF" },
    });
    input.attach(win, doc, canvas);

    win.emit("keydown", { code: "Space" });
    expect(input.isActionDown("jump")).toBe(true);

    // Non-canvas pointerdown must be ignored
    canvas.emit("pointerdown", { target: hudButton, clientX: 50, clientY: 60, button: 0 });
    expect(input.getPointerState().down).toBe(false);

    // Canvas pointerdown activates
    canvas.emit("pointerdown", { target: canvas, clientX: 120, clientY: 80, button: 0, pointerId: 1 });
    expect(input.getPointerState().down).toBe(true);
    expect(input.getPointerState().x).toBe(120);

    // Blur clears held state
    win.emit("blur");
    expect(input.isActionDown("jump")).toBe(false);
    expect(input.getPointerState().down).toBe(false);

    // Editable inputs (e.g. search or roster textareas) must never trigger game shortcuts
    const preventInInput = vi.fn();
    win.emit("keydown", {
      code: "Space",
      target: { tagName: "INPUT", isContentEditable: false },
      preventDefault: preventInInput,
    });
    expect(input.isActionDown("jump")).toBe(false);
    expect(preventInInput).not.toHaveBeenCalled();

    // Off-canvas HUD multi-touch release does not stick targetTouches on canvas
    canvas.emit("touchstart", { target: canvas, touches: { length: 2 }, targetTouches: { length: 1 } });
    expect(input.getTouchCount()).toBe(1);
    canvas.emit("touchend", { target: canvas, touches: { length: 1 }, targetTouches: { length: 0 } });
    expect(input.getTouchCount()).toBe(0);

    // Visibility hidden clears held state
    win.emit("keydown", { code: "KeyF" });
    canvas.emit("touchstart", { target: canvas, touches: { length: 2 } });
    expect(input.isActionDown("fire")).toBe(true);
    expect(input.getTouchCount()).toBe(2);
    doc.hidden = true;
    doc.emit("visibilitychange");
    expect(input.isActionDown("fire")).toBe(false);
    expect(input.getTouchCount()).toBe(0);

    // Pause blocks input and clears active keys (must remain cleared on resume!)
    doc.hidden = false;
    win.emit("keydown", { code: "Space" });
    expect(input.isActionDown("jump")).toBe(true);
    input.setPaused(true);
    expect(input.isActionDown("jump")).toBe(false);
    win.emit("keydown", { code: "Space" });
    expect(input.isActionDown("jump")).toBe(false);

    // Paused touchend must keep touchCount 0 and not leave phantom touches on resume
    input.setPaused(false);
    expect(input.isActionDown("jump")).toBe(false);
    canvas.emit("touchstart", { target: canvas, touches: { length: 2 }, targetTouches: { length: 2 } });
    expect(input.getTouchCount()).toBe(2);
    input.setPaused(true);
    canvas.emit("touchend", { target: canvas, touches: { length: 1 }, targetTouches: { length: 1 } });
    expect(input.getTouchCount()).toBe(0);
    input.setPaused(false);
    expect(input.getTouchCount()).toBe(0);

    input.detach();
  });

  it("ignores second-finger pointerdown, prevents default on bound nav keys, and rebinds on setCanvas()", () => {
    const win = new MockEmitter();
    const doc = Object.assign(new MockEmitter(), { hidden: false });
    const canvas1 = new MockEmitter();
    const canvas2 = new MockEmitter();

    const input = new InputController({
      canvas: canvas1,
      bindings: { jump: "Space", up: "ArrowUp" },
    });
    input.attach(win, doc, canvas1);

    // Two-finger pointerdown must not steal activePointerId
    canvas1.emit("pointerdown", { target: canvas1, clientX: 10, clientY: 20, button: 0, pointerId: 1 });
    canvas1.emit("pointerdown", { target: canvas1, clientX: 99, clientY: 88, button: 0, pointerId: 2 });
    expect(input.getPointerState().activePointerId).toBe(1);
    expect(input.getPointerState().x).toBe(10);

    // Bound navigation keys call preventDefault; unbound keys do not
    const spacePrevent = vi.fn();
    const tabPrevent = vi.fn();
    win.emit("keydown", { code: "Space", preventDefault: spacePrevent });
    win.emit("keydown", { code: "Tab", preventDefault: tabPrevent });
    expect(spacePrevent).toHaveBeenCalledTimes(1);
    expect(tabPrevent).not.toHaveBeenCalled();

    // setCanvas() while attached moves listeners from canvas1 to canvas2
    expect(canvas1.listenerCount("pointerdown")).toBe(1);
    expect(canvas2.listenerCount("pointerdown")).toBe(0);
    input.setCanvas(canvas2);
    expect(canvas1.listenerCount("pointerdown")).toBe(0);
    expect(canvas2.listenerCount("pointerdown")).toBe(1);
    expect(input.getPointerState().down).toBe(false);

    canvas2.emit("pointerdown", { target: canvas2, clientX: 42, clientY: 24, button: 0, pointerId: 7 });
    expect(input.getPointerState().activePointerId).toBe(7);

    // Without a canvas target (window-level touch fallback), `touches` tracks multi-element fingers accurately
    const noCanvasInput = new InputController();
    noCanvasInput.attach(win, doc);
    win.emit("touchstart", { target: {}, touches: { length: 2 }, targetTouches: { length: 1 } });
    expect(noCanvasInput.getTouchCount()).toBe(2);
    noCanvasInput.detach();

    input.detach();
  });

  it("clears held keys on Meta keyup, normalizes setCanvas(undefined), and scopes touches when canvas is passed to attach()", () => {
    const win = new MockEmitter();
    const doc = Object.assign(new MockEmitter(), { hidden: false });
    const canvas1 = new MockEmitter();
    const canvas2 = new MockEmitter();

    const input = new InputController({
      bindings: { forward: "KeyW", jump: "Space" },
    });
    input.attach(win, doc, canvas2);

    // Passing canvas only to attach() still scopes touchstart to targetTouches
    canvas2.emit("touchstart", { target: canvas2, touches: { length: 3 }, targetTouches: { length: 1 } });
    expect(input.getTouchCount()).toBe(1);
    canvas2.emit("touchend", { target: canvas2, touches: { length: 2 }, targetTouches: { length: 0 } });
    expect(input.getTouchCount()).toBe(0);

    // macOS Meta sticky key: MetaLeft keyup clears other held keys that missed keyup
    win.emit("keydown", { code: "KeyW" });
    expect(input.isActionDown("forward")).toBe(true);
    win.emit("keyup", { code: "MetaLeft" });
    expect(input.isActionDown("forward")).toBe(false);

    // setCanvas(undefined) unbinds previous canvas and allows window pointerdown without non-null target guard
    input.setCanvas(canvas1);
    expect(canvas1.listenerCount("pointerdown")).toBe(1);
    input.setCanvas(undefined);
    expect(canvas1.listenerCount("pointerdown")).toBe(0);
    win.emit("pointerdown", { target: {}, clientX: 15, clientY: 25, button: 0, pointerId: 3 });
    expect(input.getPointerState().down).toBe(true);
    expect(input.getPointerState().x).toBe(15);

    // Non-event-target canvas object bound via constructor + window fallback still gates touch events by target
    const nonEmitterCanvas = { id: "c" };
    const hudBtn = { id: "hud" };
    const gatedWinInput = new InputController({ canvas: nonEmitterCanvas });
    gatedWinInput.attach(win, doc);
    win.emit("touchstart", { target: hudBtn, touches: { length: 1 }, targetTouches: { length: 0 } });
    expect(gatedWinInput.getTouchCount()).toBe(0);
    win.emit("touchstart", { target: nonEmitterCanvas, touches: { length: 2 }, targetTouches: { length: 1 } });
    expect(gatedWinInput.getTouchCount()).toBe(1);
    win.emit("touchend", { target: nonEmitterCanvas, touches: { length: 1 }, targetTouches: { length: 0 } });
    expect(gatedWinInput.getTouchCount()).toBe(0);
    // Undefined target on touchend must NOT clear touch count on a canvas-gated controller
    win.emit("touchstart", { target: nonEmitterCanvas, touches: { length: 1 }, targetTouches: { length: 1 } });
    win.emit("touchend", { touches: { length: 0 } });
    expect(gatedWinInput.getTouchCount()).toBe(1);
    gatedWinInput.detach();

    // No-canvas window touch fallback with undefined targetTouches still uses full touches.length
    const winTouchNoTargetTouches = new InputController();
    winTouchNoTargetTouches.attach(win, doc);
    win.emit("touchstart", { target: {}, touches: { length: 2 } });
    expect(winTouchNoTargetTouches.getTouchCount()).toBe(2);
    winTouchNoTargetTouches.detach();

    input.detach();
  });

  it("performs swap-safe key remapping without colliding or dropping bindings", () => {
    const input = new InputController({
      bindings: { forward: "KeyW", boost: "ShiftLeft" },
    });

    expect(input.remapKey("forward", "ShiftLeft")).toBe(true);
    expect(input.getKeyForAction("forward")).toBe("ShiftLeft");
    expect(input.getKeyForAction("boost")).toBe("KeyW");
    expect(input.getActionForKey("ShiftLeft")).toBe("forward");
    expect(input.getActionForKey("KeyW")).toBe("boost");

    // Attempting to remap an unbound action onto an already-bound key refuses cleanly without dropping
    expect(input.remapKey("dash", "ShiftLeft")).toBe(false);
    expect(input.getKeyForAction("forward")).toBe("ShiftLeft");
    expect(input.getKeyForAction("dash")).toBeUndefined();
  });
});

describe("renderer primitives", () => {
  it("applies rolling-average step-down and timed trial step-up targeting 16.67 ms", () => {
    const dpr = new AdaptiveDprController({
      initialDpr: 2.0,
      minDpr: 1.0,
      maxDpr: 2.0,
      devicePixelRatio: 2,
      step: 0.25,
      windowSize: 4,
      trialIntervalMs: 100,
    });

    // Deadband frames do not change DPR
    for (let i = 0; i < 10; i++) {
      expect(dpr.recordFrame(16.67)).toBe(2.0);
    }

    // Slow frames drop DPR once rolling average exceeds stepDownThresholdMs
    dpr.recordFrame(24.0);
    expect(dpr.recordFrame(24.0)).toBe(1.75);

    // 60 Hz vsync (~16.67 ms) frames qualify for timed trial step-up after trialIntervalMs
    for (let i = 0; i < 7; i++) {
      dpr.recordFrame(16.67);
    }
    expect(dpr.getDpr()).toBe(2.0);
    expect(dpr.isTrialActive()).toBe(true);

    // Holding 16.67 ms completes the trial cleanly
    for (let i = 0; i < 4; i++) {
      dpr.recordFrame(16.67);
    }
    expect(dpr.getDpr()).toBe(2.0);
    expect(dpr.isTrialActive()).toBe(false);
  });

  it("triggers DPR step-down on alternating 16.7 / 33.3 ms frames, caps at DPR-1, and backs off failed trials", () => {
    const dpr = new AdaptiveDprController({
      initialDpr: 2.0,
      minDpr: 1.0,
      maxDpr: 2.0,
      devicePixelRatio: 2,
      step: 0.25,
      windowSize: 12,
      trialIntervalMs: 100,
    });

    for (let i = 0; i < 12; i++) {
      dpr.recordFrame(i % 2 === 0 ? 16.7 : 33.3);
    }
    expect(dpr.getDpr()).toBe(1.75);

    // DPR-1 cap prevents supersampling even when maxDpr/initialDpr request 2.0
    const dpr1 = new AdaptiveDprController({
      initialDpr: 2.0,
      minDpr: 1.0,
      maxDpr: 2.0,
      devicePixelRatio: 1,
    });
    expect(dpr1.maxDpr).toBe(1);
    expect(dpr1.getDpr()).toBe(1);

    // Non-finite initialDpr and reset(NaN) fall back cleanly without poisoning getDpr()
    const nanInitCtrl = new AdaptiveDprController({ devicePixelRatio: 2, initialDpr: Number.NaN });
    expect(nanInitCtrl.getDpr()).toBe(2);
    nanInitCtrl.reset(Number.NaN);
    expect(nanInitCtrl.getDpr()).toBe(2);

    // Sub-0.25 step-down (e.g. 0.2 - 0.25 = -0.05) clamps cleanly to minDpr (never jumps up to maxDpr)
    const tinyStepCtrl = new AdaptiveDprController({
      devicePixelRatio: 1,
      minDpr: 0.1,
      initialDpr: 0.2,
      step: 0.25,
      windowSize: 2,
    });
    tinyStepCtrl.recordFrame(35);
    expect(tinyStepCtrl.recordFrame(35)).toBe(0.1);

    // Exponential backoff when trial step-ups fail
    const backoffDpr = new AdaptiveDprController({
      initialDpr: 2.0,
      minDpr: 1.0,
      maxDpr: 2.0,
      devicePixelRatio: 2,
      step: 0.25,
      windowSize: 4,
      trialIntervalMs: 100,
    });
    for (let i = 0; i < 4; i++) backoffDpr.recordFrame(28);
    expect(backoffDpr.getDpr()).toBe(1.75);
    for (let i = 0; i < 7; i++) backoffDpr.recordFrame(16.67);
    expect(backoffDpr.getDpr()).toBe(2.0);
    // Trial fails -> drops back and backoff level doubles cooldown to 200 ms
    for (let i = 0; i < 4; i++) backoffDpr.recordFrame(28);
    expect(backoffDpr.getDpr()).toBe(1.75);
    expect(backoffDpr.getBackoffLevel()).toBe(1);
    for (let i = 0; i < 7; i++) backoffDpr.recordFrame(16.67); // 116.69 ms < 200 ms
    expect(backoffDpr.getDpr()).toBe(1.75);

    // Steady 48fps / 40fps alternating overload (3 slow frames out of 12, >= threshold avg) must step down cleanly while a single 60ms glitch does not
    const vsyncDropDpr = new AdaptiveDprController({ devicePixelRatio: 2, trialIntervalMs: 0 });
    for (let i = 0; i < 12; i++) {
      vsyncDropDpr.recordFrame(i % 4 === 3 ? 33.33 : 16.67);
    }
    expect(vsyncDropDpr.getDpr()).toBe(1.75);

    const glitchOnlyDpr = new AdaptiveDprController({ devicePixelRatio: 2, trialIntervalMs: 0 });
    for (let i = 0; i < 11; i++) glitchOnlyDpr.recordFrame(16.67);
    glitchOnlyDpr.recordFrame(60);
    expect(glitchOnlyDpr.getDpr()).toBe(2.0);
  });

  it("disposes tracked resources safely and continues after a throwing dispose()", () => {
    const registry = new DisposeRegistry();
    const d1 = { dispose: vi.fn() };
    const d2 = { dispose: vi.fn() };
    registry.track(d1);
    registry.track(d2);
    registry.track(d1); // duplicate ignored by Set

    expect(registry.size).toBe(2);
    expect(registry.disposeOne(d1)).toBe(true);
    expect(registry.disposeOne(d1)).toBe(false);
    expect(d1.dispose).toHaveBeenCalledTimes(1);

    expect(registry.disposeAll()).toBe(1);
    expect(d2.dispose).toHaveBeenCalledTimes(1);
    expect(registry.disposeAll()).toBe(0);

    const errRegistry = new DisposeRegistry();
    const throwing = {
      dispose: vi.fn(() => {
        throw new Error("boom");
      }),
    };
    const healthy = { dispose: vi.fn() };
    errRegistry.track(throwing);
    errRegistry.track(healthy);
    expect(() => errRegistry.disposeAll()).toThrow("boom");
    expect(throwing.dispose).toHaveBeenCalledTimes(1);
    expect(healthy.dispose).toHaveBeenCalledTimes(1);
    expect(errRegistry.size).toBe(0);
  });

  it("clamps FrameClock fixed substeps to <= 1/90s and works with Three r188 Timer", () => {
    const clock = new FrameClock({ fixedStepSec: 1 / 30, maxFrameDeltaSec: 0.05 });
    expect(clock.fixedStepSec).toBeLessThanOrEqual(MAX_FIXED_STEP_SEC);

    const dts: number[] = [];
    const res = clock.step(0.5, (dt) => dts.push(dt));
    // 0.05s clamped delta / (1/90)s = 4 steps
    expect(res.clampedDelta).toBeCloseTo(0.05, 6);
    expect(res.steps).toBe(4);
    expect(dts.every((dt) => dt <= MAX_FIXED_STEP_SEC + 1e-12)).toBe(true);

    const timer = new Timer();
    const firstRes = clock.stepFromTimer(timer, () => {}, 0);
    expect(firstRes.steps).toBe(0);
    const secondRes = clock.stepFromTimer(timer, () => {}, 25);
    expect(secondRes.clampedDelta).toBeCloseTo(0.025, 4);
    expect(secondRes.steps).toBe(2);
    expect(secondRes.fixedStepSec).toBeCloseTo(MAX_FIXED_STEP_SEC, 6);

    // stepUpFrames governs consecutive fast frames before probing DPR step-up, and fractional/NaN windowSize normalizes cleanly
    const stepUpCtrl = new AdaptiveDprController({
      devicePixelRatio: 2,
      initialDpr: 1,
      trialIntervalMs: 0,
      stepUpFrames: 30,
      windowSize: 4.7,
    });
    expect(stepUpCtrl.windowSize).toBe(4);
    for (let i = 0; i < 29; i++) stepUpCtrl.recordFrame(16.67);
    expect(stepUpCtrl.getDpr()).toBe(1);
    expect(stepUpCtrl.recordFrame(16.67)).toBe(1.25);

    const badWindowCtrl = new AdaptiveDprController({ windowSize: Number.NaN });
    expect(badWindowCtrl.windowSize).toBe(12);
  });

  it("creates WebGPU-first renderer config with WebGL2 fallback and preserves sub-1 DPR", () => {
    const prevNav = globalThis.navigator;
    try {
      vi.stubGlobal("navigator", { gpu: {} });
      const gpuCfg = createRendererConfig({ devicePixelRatio: 3, maxDpr: 2 });
      expect(gpuCfg.preferredBackend).toBe("webgpu");
      expect(gpuCfg.fallbackBackend).toBe("webgl2");
      expect(gpuCfg.pixelRatio).toBe(2);

      vi.stubGlobal("navigator", {});
      const glCfg = createRendererConfig({ devicePixelRatio: 0.5 });
      expect(glCfg.preferredBackend).toBe("webgl2");
      expect(glCfg.pixelRatio).toBeCloseTo(0.5, 5);

      // WebGL2 sub-1 DPR and small explicit maxDpr preserve positive finite values without a 0.25 floor
    const tinyCfg = createRendererConfig({ devicePixelRatio: 0.1, maxDpr: 0.1 });
    expect(tinyCfg.pixelRatio).toBeCloseTo(0.1, 5);
    const nanCfg = createRendererConfig({ devicePixelRatio: Number.NaN });
      expect(nanCfg.pixelRatio).toBe(1);
    } finally {
      vi.stubGlobal("navigator", prevNav);
    }
  });
});

describe("StudioAudioEngine", () => {
  it("unlocks on first gesture, wires limiter + buses, ducks music, and cleans up playback", async () => {
    vi.useFakeTimers();
    const mock = makeMockAudioContext();
    const target = new MockEmitter();
    const engine = new StudioAudioEngine({ contextFactory: () => mock.ctx });

    engine.attachUnlockListeners(target);
    expect(target.listenerCount("pointerdown")).toBe(1);
    target.emit("pointerdown");
    await Promise.resolve();
    expect(engine.isUnlocked()).toBe(true);
    expect(target.listenerCount("pointerdown")).toBe(0);
    expect(mock.createdLimiters).toHaveLength(1);
    expect(mock.createdLimiters[0]?.threshold.value).toBe(-2);

    // 4 buses + 1 master = 5 gain nodes
    expect(mock.createdGains).toHaveLength(5);

    const musicBefore = engine.getBusVolume("music");
    engine.duckMusic(0.25, 200, 50);
    // music bus is the 5th gain node created (index 4: master, action, ui, ambience, music)
    const musicGainNode = mock.createdGains[4]!;
    expect(musicGainNode.gain.value).toBeCloseTo(musicBefore * 0.25, 4);

    // Changing music bus volume mid-duck must preserve the active duck factor
    engine.setBusVolume("music", 0.5);
    expect(musicGainNode.gain.value).toBeCloseTo(0.5 * 0.25, 4);

    vi.advanceTimersByTime(250);
    expect(musicGainNode.gain.value).toBeCloseTo(0.5, 4);

    const src = engine.playBuffer({ duration: 0.2 }, {
      bus: "action",
      basePlaybackRate: 1.0,
      pitchJitter: 0.1,
      panJitter: 0.2,
      random: () => 0.75,
    });
    expect(src).not.toBeNull();
    expect(src?.playbackRate.value).toBeCloseTo(1.05, 5);
    expect(mock.createdPanners).toHaveLength(1);
    expect(mock.createdPanners[0]?.pan.value).toBeCloseTo(0.1, 5);

    // Non-finite playBuffer options (pan: 0/0, volume: NaN) must fall back before assigning strict AudioParams
    const strictMock = makeMockAudioContext();
    const strictMakeParam = (init: number) => ({
      _v: init,
      get value() {
        return this._v;
      },
      set value(v: number) {
        if (!Number.isFinite(v)) throw new TypeError("non-finite AudioParam");
        this._v = v;
      },
      setTargetAtTime(t: number) {
        if (!Number.isFinite(t)) throw new TypeError("non-finite AudioParam");
        this._v = t;
      },
    });
    strictMock.ctx.createGain = () => ({
      gain: strictMakeParam(1),
      connect: (d) => d,
      disconnect: () => {},
    });
    strictMock.ctx.createStereoPanner = () => ({
      pan: strictMakeParam(0),
      connect: (d) => d,
      disconnect: () => {},
    });
    strictMock.ctx.createBufferSource = () => ({
      buffer: null,
      playbackRate: strictMakeParam(1),
      loop: false,
      onended: null,
      start: () => {},
      stop: () => {},
      connect: (d) => d,
      disconnect: () => {},
    });
    const strictEngine = new StudioAudioEngine({ contextFactory: () => strictMock.ctx });
    await strictEngine.unlock();
    const strictSrc = strictEngine.playBuffer(
      { duration: 0.1 },
      { pan: 0 / 0, volume: Number.NaN, basePlaybackRate: Number.NaN, pitchJitter: Number.NaN }
    );
    expect(strictSrc).not.toBeNull();
    expect(Number.isFinite(strictSrc!.playbackRate.value)).toBe(true);
    strictEngine.dispose();
    src?.onended?.(undefined as never);
    expect(mock.nodesDisconnected).toContain("source");
    expect(mock.nodesDisconnected).toContain("gain");
    expect(mock.nodesDisconnected).toContain("panner");
    engine.dispose();
  });

  it("clamps initial busVolumes, handles contextFactory errors, and respects detachUnlockListeners() across suspensions", async () => {
    const mock = makeMockAudioContext();
    const stateListeners = new Set<() => void>();
    mock.ctx.addEventListener = (type: string, listener: () => void) => {
      if (type === "statechange") stateListeners.add(listener);
    };
    mock.ctx.removeEventListener = (type: string, listener: () => void) => {
      if (type === "statechange") stateListeners.delete(listener);
    };
    const target = new MockEmitter();
    const engine = new StudioAudioEngine({
      contextFactory: () => mock.ctx,
      busVolumes: { music: 5, ui: -2 },
    });
    expect(engine.getBusVolume("music")).toBe(2);
    expect(engine.getBusVolume("ui")).toBe(0);
    engine.setBusVolume("music", Number.NaN);
    expect(engine.getBusVolume("music")).toBe(2);
    engine.duckMusic(Number.NaN);

    engine.attachUnlockListeners(target);
    engine.detachUnlockListeners();
    mock.ctx.resume = async () => {
      mock.ctx.state = "running";
    };
    expect(await engine.unlock()).toBe(true);
    engine.duckMusic(Number.NaN);
    engine.setBusVolume("music", 0.5);
    expect(engine.getBusVolume("music")).toBe(0.5);
    expect(mock.createdGains[4]?.gain.value).toBeCloseTo(0.5, 5);
    // Explicitly detached before suspend must stay detached when interrupted later
    mock.ctx.state = "suspended";
    for (const fn of stateListeners) fn();
    for (const ev of ["pointerup", "touchend", "click", "pointerdown", "keydown"]) {
      expect(target.listenerCount(ev)).toBe(0);
    }
    engine.dispose();

    const failingEngine = new StudioAudioEngine({
      contextFactory: () => {
        throw new Error("AudioContext blocked");
      },
    });
    expect(await failingEngine.unlock()).toBe(false);

    // Partial graph failure must close created AudioContext so repeated gestures do not leak contexts
    const leakedMock = makeMockAudioContext();
    const leakedCloseSpy = vi.fn(async () => {
      leakedMock.ctx.state = "closed";
    });
    leakedMock.ctx.close = leakedCloseSpy;
    let gainCalls = 0;
    leakedMock.ctx.createGain = () => {
      gainCalls += 1;
      if (gainCalls >= 3) throw new Error("bus allocation failed");
      return {
        gain: { value: 1 },
        connect: (d) => d,
        disconnect: () => {},
      };
    };
    const partialEngine = new StudioAudioEngine({ contextFactory: () => leakedMock.ctx });
    expect(await partialEngine.unlock()).toBe(false);
    expect(leakedCloseSpy).toHaveBeenCalledTimes(1);
  });

  it("drops one-shots while suspended, rejects non-running unlock states, and closes ctx on dispose()", async () => {
    const mock = makeMockAudioContext();
    const closeSpy = vi.fn(async () => {
      mock.ctx.state = "closed";
    });
    mock.ctx.close = closeSpy;

    const target = new MockEmitter();
    const engine = new StudioAudioEngine({ contextFactory: () => mock.ctx });
    engine.attachUnlockListeners(target);
    for (const ev of ["pointerup", "touchend", "click", "pointerdown", "keydown"]) {
      expect(target.listenerCount(ev)).toBe(1);
    }

    // One-shots dropped while suspended
    expect(engine.playBuffer({ duration: 0.1 })).toBeNull();
    expect(mock.createdSources).toHaveLength(0);

    // Interrupted or rejected resume() must not report unlocked, including resolved non-running states
    mock.ctx.state = "interrupted";
    mock.ctx.resume = async () => {
      throw new Error("blocked");
    };
    expect(await engine.unlock()).toBe(false);
    expect(engine.isUnlocked()).toBe(false);
    expect(target.listenerCount("pointerup")).toBe(1);

    mock.ctx.resume = async () => {};
    expect(await engine.unlock()).toBe(false);
    expect(engine.isUnlocked()).toBe(false);
    expect(target.listenerCount("pointerup")).toBe(1);

    // Running state unlocks and clears listeners, and getBusNode("action") exposes mix/mute bus
    mock.ctx.resume = async () => {
      mock.ctx.state = "running";
    };
    expect(await engine.unlock()).toBe(true);
    expect(engine.isUnlocked()).toBe(true);
    expect(engine.getBusNode("action")).toBe(mock.createdGains[1]);
    for (const ev of ["pointerup", "touchend", "click", "pointerdown", "keydown"]) {
      expect(target.listenerCount(ev)).toBe(0);
    }

    engine.dispose();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(engine.getContext()).toBeNull();
    expect(engine.isUnlocked()).toBe(false);
  });

  it("re-attaches unlock listeners after interruption/suspension statechange and recovers on next gesture", async () => {
    const mock = makeMockAudioContext();
    const stateListeners = new Set<() => void>();
    mock.ctx.addEventListener = (type: string, listener: () => void) => {
      if (type === "statechange") stateListeners.add(listener);
    };
    mock.ctx.removeEventListener = (type: string, listener: () => void) => {
      if (type === "statechange") stateListeners.delete(listener);
    };
    const emitState = (next: string) => {
      mock.ctx.state = next;
      for (const fn of stateListeners) fn();
    };

    const target = new MockEmitter();
    const engine = new StudioAudioEngine({ contextFactory: () => mock.ctx });
    engine.attachUnlockListeners(target);
    target.emit("pointerup");
    await Promise.resolve();
    expect(engine.isUnlocked()).toBe(true);
    expect(target.listenerCount("pointerup")).toBe(0);

    // Browser interrupts context -> playBuffer drops and listeners re-attach
    emitState("interrupted");
    expect(engine.isUnlocked()).toBe(false);
    expect(target.listenerCount("pointerup")).toBe(1);
    expect(engine.playBuffer({ duration: 0.1 })).toBeNull();

    // Next user gesture resumes context cleanly
    target.emit("click");
    await Promise.resolve();
    expect(engine.isUnlocked()).toBe(true);
    expect(engine.playBuffer({ duration: 0.1 })).not.toBeNull();
    expect(target.listenerCount("pointerup")).toBe(0);

    engine.dispose();
    expect(stateListeners.size).toBe(0);
  });
});

describe("toon & portalShell", () => {
  it("builds NearestFilter non-mipmapped gradient map and centered BackSide ink outline mesh", () => {
    const grad = createSteppedGradientMap(4);
    expect(grad.minFilter).toBe(NearestFilter);
    expect(grad.magFilter).toBe(NearestFilter);
    expect(grad.generateMipmaps).toBe(false);
    grad.dispose();

    const geo = new BoxGeometry(1, 1, 1);
    const outline = createInkOutlineMesh(geo, { color: "#201A25", thickness: 0.04 });
    expect(outline.material.side).toBe(BackSide);
    expect(outline.scale.x).toBeCloseTo(1.04, 5);
    expect(outline.position.y).toBeCloseTo(0, 5);
    expect(outline.castShadow).toBe(false);
    expect(outline.receiveShadow).toBe(false);
    outline.material.dispose();
    geo.dispose();

    // Off-center geometry (e.g. feet at y=0, head at y=2) scales around center (0, 1, 0)
    const offsetGeo = new BoxGeometry(1, 2, 1);
    offsetGeo.translate(0, 1, 0);
    const offsetOutline = createInkOutlineMesh(offsetGeo, { thickness: 0.1 });
    expect(offsetOutline.scale.y).toBeCloseTo(1.1, 5);
    expect(offsetOutline.position.y).toBeCloseTo(-0.1, 5);
    offsetOutline.material.dispose();
    offsetGeo.dispose();
  });

  it("enforces COPPA-safe links, dev-only ?tune=1 clamping, and fail-closed stripping of window.__qa*", () => {
    const legal = createLegalLinks();
    expect(legal.coppaSafe).toBe(true);
    expect(legal.trackingEnabled).toBe(false);
    expect(legal.links.map((l) => l.id)).toEqual(["privacy", "terms"]);
    expect(legal.links.map((l) => l.href)).toEqual(["/privacy.html", "/tos.html"]);

    const smallClock = new FrameClock({ fixedStepSec: 1 / 1000 });
    expect(smallClock.maxSubsteps).toBeGreaterThanOrEqual(100);
    let smallSteps = 0;
    smallClock.step(1 / 60, () => {
      smallSteps += 1;
    });
    expect(smallSteps).toBe(16);

    const prodTune = new TuneRegistry({ isDev: false, search: "?tune=1" });
    expect(prodTune.enabled).toBe(false);
    expect(prodTune.register("gravity", 9.8)).toBe(9.8);
    expect(prodTune.set("gravity", 20)).toBe(false);
    expect(prodTune.snapshot()).toEqual({});

    const noParamTune = new TuneRegistry({ isDev: true, search: "" });
    expect(noParamTune.enabled).toBe(false);
    expect(noParamTune.set("gravity", 20)).toBe(false);
    const zeroParamTune = new TuneRegistry({ isDev: true, search: "?tune=0" });
    expect(zeroParamTune.enabled).toBe(false);
    expect(zeroParamTune.set("gravity", 20)).toBe(false);

    const devTune = new TuneRegistry({ isDev: true, search: "?tune=1" });
    expect(devTune.enabled).toBe(true);
    devTune.register("gravity", 9.8, { min: 1, max: 15 });
    expect(devTune.set("gravity", 12.5)).toBe(true);
    expect(devTune.get("gravity", 0)).toBe(12.5);
    expect(devTune.set("gravity", 99)).toBe(true);
    expect(devTune.get("gravity", 0)).toBe(15);
    expect(devTune.set("gravity", -5)).toBe(true);
    expect(devTune.get("gravity", 0)).toBe(1);
    expect(devTune.set("gravity", "999" as unknown as number)).toBe(false);
    expect(devTune.get("gravity", 0)).toBe(1);

    const fakeWin: Record<string, unknown> = {};
    const prodHook = registerPoseHook("Pose", () => "pose", { isProd: true, target: fakeWin });
    expect(prodHook).toBeNull();
    const undefHook = registerPoseHook("Pose", () => "pose", { isProd: undefined, target: fakeWin });
    expect(undefHook).toBeNull();
    expect(Object.keys(fakeWin)).toHaveLength(0);

    const devUnreg = registerPoseHook("Pose", () => "pose", { isProd: false, target: fakeWin });
    expect(typeof fakeWin.__qaPose).toBe("function");
    devUnreg?.();
    expect(fakeWin.__qaPose).toBeUndefined();
  });
});
