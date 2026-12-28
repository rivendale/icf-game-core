export type AudioBus = "action" | "ui" | "ambience" | "music";

export interface AudioParamLike {
  value: number;
  setValueAtTime?(value: number, startTime: number): void;
  linearRampToValueAtTime?(value: number, endTime: number): void;
  exponentialRampToValueAtTime?(value: number, endTime: number): void;
  setTargetAtTime?(target: number, startTime: number, timeConstant: number): void;
}

export interface AudioNodeLike {
  connect(destination: any): any;
  disconnect(): void;
}

export interface GainNodeLike extends AudioNodeLike {
  gain: AudioParamLike;
}

export interface DynamicsCompressorNodeLike extends AudioNodeLike {
  threshold: AudioParamLike;
  knee: AudioParamLike;
  ratio: AudioParamLike;
  attack: AudioParamLike;
  release: AudioParamLike;
}

export interface StereoPannerNodeLike extends AudioNodeLike {
  pan: AudioParamLike;
}

export interface BufferSourceNodeLike extends AudioNodeLike {
  buffer: any;
  playbackRate: AudioParamLike;
  loop: boolean;
  onended: ((ev: never) => unknown) | null;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface AudioContextLike {
  state: string;
  currentTime: number;
  destination: AudioNodeLike;
  resume(): Promise<void> | void;
  close?(): Promise<void> | void;
  createGain(): GainNodeLike;
  createDynamicsCompressor(): DynamicsCompressorNodeLike;
  createBufferSource(): BufferSourceNodeLike;
  createStereoPanner?(): StereoPannerNodeLike;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
  onstatechange?: ((ev: never) => unknown) | null;
}

export interface AudioEventTargetLike {
  addEventListener(type: string, listener: () => void, options?: { once?: boolean; passive?: boolean }): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface PlayBufferOptions {
  bus?: AudioBus;
  volume?: number;
  basePlaybackRate?: number;
  pitchJitter?: number;
  pan?: number;
  panJitter?: number;
  loop?: boolean;
  random?: () => number;
}

export interface StudioAudioEngineOptions {
  contextFactory?: () => AudioContextLike | null;
  busVolumes?: Partial<Record<AudioBus, number>>;
}

const DEFAULT_BUS_VOLUMES: Record<AudioBus, number> = {
  action: 1.0,
  ui: 0.9,
  ambience: 0.65,
  music: 0.55,
};

const UNLOCK_EVENTS = ["pointerup", "touchend", "click", "pointerdown", "keydown"] as const;

function defaultContextFactory(): AudioContextLike | null {
  if (typeof globalThis === "undefined") return null;
  const g = globalThis as unknown as {
    AudioContext?: new () => AudioContextLike;
    webkitAudioContext?: new () => AudioContextLike;
  };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  return Ctor ? new Ctor() : null;
}

function setParamSmooth(param: AudioParamLike, value: number, now: number, fadeSec: number): void {
  if (fadeSec > 0 && param.setTargetAtTime) {
    param.setTargetAtTime(value, now, Math.max(0.005, fadeSec / 3));
  } else {
    param.value = value;
  }
}

/**
 * WebAudio engine with first-gesture unlock, master DynamicsCompressorNode peak limiter,
 * four mix buses (action/ui/ambience/music), music ducking, and auto-disconnecting playback.
 */
export class StudioAudioEngine {
  private readonly contextFactory: () => AudioContextLike | null;
  private ctx: AudioContextLike | null = null;
  private masterGain: GainNodeLike | null = null;
  private limiter: DynamicsCompressorNodeLike | null = null;
  private readonly buses = new Map<AudioBus, GainNodeLike>();
  private readonly busVolumes: Record<AudioBus, number>;
  private muted = false;
  private unlocked = false;
  private musicDuckFactor = 1;
  private duckTimer: ReturnType<typeof setTimeout> | null = null;
  private unlockTarget: AudioEventTargetLike | null = null;
  private lastUnlockTarget: AudioEventTargetLike | null = null;
  private stateChangeBound = false;
  private prevOnStateChange: ((ev: never) => unknown) | null | undefined = undefined;

  constructor(options: StudioAudioEngineOptions = {}) {
    this.contextFactory = options.contextFactory ?? defaultContextFactory;
    const raw = options.busVolumes ?? {};
    const clampBus = (v: number | undefined, fallback: number): number =>
      v !== undefined && Number.isFinite(v) ? Math.max(0, Math.min(2, v)) : fallback;
    this.busVolumes = {
      action: clampBus(raw.action, DEFAULT_BUS_VOLUMES.action),
      ui: clampBus(raw.ui, DEFAULT_BUS_VOLUMES.ui),
      ambience: clampBus(raw.ambience, DEFAULT_BUS_VOLUMES.ambience),
      music: clampBus(raw.music, DEFAULT_BUS_VOLUMES.music),
    };
  }

  isUnlocked(): boolean {
    return Boolean(this.unlocked && this.ctx && this.ctx.state === "running");
  }

  isMuted(): boolean {
    return this.muted;
  }

  getContext(): AudioContextLike | null {
    return this.ctx;
  }

  getBusNode(bus: AudioBus): GainNodeLike | null {
    return this.buses.get(bus) ?? null;
  }

  private ensureGraph(): AudioContextLike | null {
    if (this.ctx) return this.ctx;
    let ctx: AudioContextLike | null = null;
    let limiter: DynamicsCompressorNodeLike | null = null;
    let masterGain: GainNodeLike | null = null;
    const createdBuses = new Map<AudioBus, GainNodeLike>();
    try {
      ctx = this.contextFactory();
      if (!ctx) return null;

      limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -2;
      limiter.knee.value = 6;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.08;

      masterGain = ctx.createGain();
      masterGain.gain.value = this.muted ? 0 : 1;

      masterGain.connect(limiter);
      limiter.connect(ctx.destination);

      const busNames: AudioBus[] = ["action", "ui", "ambience", "music"];
      for (const bus of busNames) {
        const g = ctx.createGain();
        g.gain.value = this.busVolumes[bus];
        g.connect(masterGain);
        createdBuses.set(bus, g);
      }

      for (const [bus, g] of createdBuses) {
        this.buses.set(bus, g);
      }
      this.ctx = ctx;
      this.limiter = limiter;
      this.masterGain = masterGain;
      this.attachStateChangeListener(ctx);
      return ctx;
    } catch {
      try {
        limiter?.disconnect();
      } catch {
        // ignore
      }
      try {
        masterGain?.disconnect();
      } catch {
        // ignore
      }
      for (const g of createdBuses.values()) {
        try {
          g.disconnect();
        } catch {
          // ignore
        }
      }
      if (ctx && ctx.state !== "closed") {
        try {
          const res = ctx.close?.();
          if (res && typeof (res as Promise<void>).catch === "function") {
            (res as Promise<void>).catch(() => {});
          }
        } catch {
          // ignore close errors on partially initialized/mock contexts
        }
      }
      this.buses.clear();
      this.limiter = null;
      this.masterGain = null;
      this.ctx = null;
      return null;
    }
  }

  private readonly onStateChange = (): void => {
    const ctx = this.ctx;
    if (!ctx) return;
    if (ctx.state === "running") {
      this.unlocked = true;
      this.unbindActiveUnlockListeners();
    } else if (ctx.state === "closed") {
      this.unlocked = false;
      this.detachUnlockListeners();
    } else {
      // Interrupted or suspended: require next user gesture to resume.
      this.unlocked = false;
      if (this.lastUnlockTarget) {
        this.attachUnlockListeners(this.lastUnlockTarget);
      }
    }
  };

  private attachStateChangeListener(ctx: AudioContextLike): void {
    if (this.stateChangeBound) return;
    if (typeof ctx.addEventListener === "function") {
      ctx.addEventListener("statechange", this.onStateChange);
      this.stateChangeBound = true;
    } else if ("onstatechange" in ctx) {
      this.prevOnStateChange = ctx.onstatechange;
      ctx.onstatechange = (ev: never) => {
        this.prevOnStateChange?.(ev);
        this.onStateChange();
      };
      this.stateChangeBound = true;
    }
  }

  private detachStateChangeListener(ctx: AudioContextLike | null): void {
    if (!ctx || !this.stateChangeBound) return;
    if (typeof ctx.removeEventListener === "function") {
      ctx.removeEventListener("statechange", this.onStateChange);
    } else if ("onstatechange" in ctx) {
      ctx.onstatechange = this.prevOnStateChange ?? null;
      this.prevOnStateChange = undefined;
    }
    this.stateChangeBound = false;
  }

  async unlock(): Promise<boolean> {
    const ctx = this.ensureGraph();
    if (!ctx || ctx.state === "closed") {
      this.unlocked = false;
      return false;
    }
    if (ctx.state !== "running") {
      try {
        await ctx.resume();
      } catch {
        // Autoplay policy or interrupted context can reject resume()
      }
    }
    this.unlocked = ctx.state === "running";
    if (this.unlocked) {
      this.unbindActiveUnlockListeners();
    }
    return this.unlocked;
  }

  private readonly onFirstGesture = (): void => {
    void this.unlock().catch(() => {});
  };

  private unbindActiveUnlockListeners(): void {
    if (!this.unlockTarget) return;
    for (const ev of UNLOCK_EVENTS) {
      this.unlockTarget.removeEventListener(ev, this.onFirstGesture);
    }
    this.unlockTarget = null;
  }

  attachUnlockListeners(
    target: AudioEventTargetLike | undefined = typeof window !== "undefined" ? window : undefined
  ): void {
    this.unbindActiveUnlockListeners();
    this.lastUnlockTarget = target ?? null;
    if (!target || this.isUnlocked()) return;
    for (const ev of UNLOCK_EVENTS) {
      target.addEventListener(ev, this.onFirstGesture, { passive: true });
    }
    this.unlockTarget = target;
  }

  detachUnlockListeners(): void {
    this.unbindActiveUnlockListeners();
    this.lastUnlockTarget = null;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      setParamSmooth(this.masterGain.gain, muted ? 0 : 1, this.ctx.currentTime, 0.02);
    }
  }

  setBusVolume(bus: AudioBus, volume: number): void {
    if (!Number.isFinite(volume)) return;
    const clamped = Math.max(0, Math.min(2, volume));
    this.busVolumes[bus] = clamped;
    const node = this.buses.get(bus);
    if (node && this.ctx) {
      const effective = bus === "music" ? clamped * this.musicDuckFactor : clamped;
      setParamSmooth(node.gain, effective, this.ctx.currentTime, 0.02);
    }
  }

  getBusVolume(bus: AudioBus): number {
    return this.busVolumes[bus];
  }

  duckMusic(duckFactor = 0.35, holdMs = 350, fadeMs = 120): void {
    if (!Number.isFinite(duckFactor)) return;
    const ctx = this.ensureGraph();
    const musicBus = this.buses.get("music");
    if (!ctx || !musicBus) return;

    const safeHoldMs = Number.isFinite(holdMs) ? Math.max(0, holdMs) : 350;
    const safeFadeMs = Number.isFinite(fadeMs) ? Math.max(0, fadeMs) : 120;
    this.musicDuckFactor = Math.max(0, Math.min(1, duckFactor));
    const targetGain = this.busVolumes.music * this.musicDuckFactor;
    setParamSmooth(musicBus.gain, targetGain, ctx.currentTime, safeFadeMs / 1000);

    if (this.duckTimer !== null) {
      clearTimeout(this.duckTimer);
    }
    this.duckTimer = setTimeout(() => {
      this.duckTimer = null;
      this.musicDuckFactor = 1;
      if (this.ctx && musicBus) {
        setParamSmooth(musicBus.gain, this.busVolumes.music, this.ctx.currentTime, safeFadeMs / 1000);
      }
    }, safeHoldMs);
  }

  playBuffer(buffer: unknown, options: PlayBufferOptions = {}): BufferSourceNodeLike | null {
    const ctx = this.ensureGraph();
    if (!ctx || ctx.state !== "running") return null;
    const busName = options.bus ?? "action";
    const busNode = this.buses.get(busName);
    if (!busNode) return null;

    const rand = options.random ?? Math.random;
    const rawRand = () => {
      const r = rand();
      return Number.isFinite(r) ? r : 0.5;
    };
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = Boolean(options.loop);

    const pitchJitter =
      options.pitchJitter !== undefined && Number.isFinite(options.pitchJitter) ? options.pitchJitter : 0;
    const baseRate =
      options.basePlaybackRate !== undefined && Number.isFinite(options.basePlaybackRate)
        ? options.basePlaybackRate
        : 1;
    const rateOffset = pitchJitter > 0 ? (rawRand() * 2 - 1) * pitchJitter : 0;
    source.playbackRate.value = Math.max(0.25, baseRate + rateOffset);

    const gainNode = ctx.createGain();
    const safeVolume =
      options.volume !== undefined && Number.isFinite(options.volume) ? options.volume : 1;
    gainNode.gain.value = Math.max(0, safeVolume);

    let panner: StereoPannerNodeLike | null = null;
    const basePan = options.pan !== undefined && Number.isFinite(options.pan) ? options.pan : 0;
    const panJitter =
      options.panJitter !== undefined && Number.isFinite(options.panJitter) ? options.panJitter : 0;
    const panValue = Math.max(-1, Math.min(1, basePan + (panJitter > 0 ? (rawRand() * 2 - 1) * panJitter : 0)));

    if (ctx.createStereoPanner && (panValue !== 0 || panJitter > 0)) {
      panner = ctx.createStereoPanner();
      panner.pan.value = panValue;
      source.connect(gainNode);
      gainNode.connect(panner);
      panner.connect(busNode);
    } else {
      source.connect(gainNode);
      gainNode.connect(busNode);
    }

    source.onended = () => {
      source.disconnect();
      gainNode.disconnect();
      panner?.disconnect();
    };
    source.start(0);
    return source;
  }

  dispose(): void {
    this.detachUnlockListeners();
    this.lastUnlockTarget = null;
    if (this.duckTimer !== null) {
      clearTimeout(this.duckTimer);
      this.duckTimer = null;
    }
    this.limiter?.disconnect();
    this.masterGain?.disconnect();
    for (const bus of this.buses.values()) {
      bus.disconnect();
    }
    this.buses.clear();
    this.limiter = null;
    this.masterGain = null;
    this.musicDuckFactor = 1;
    this.unlocked = false;
    const ctx = this.ctx;
    this.ctx = null;
    this.detachStateChangeListener(ctx);
    if (ctx && ctx.state !== "closed") {
      try {
        const res = ctx.close?.();
        if (res && typeof (res as Promise<void>).catch === "function") {
          (res as Promise<void>).catch(() => {});
        }
      } catch {
        // Ignore close errors on mock or already-closed contexts
      }
    }
  }
}
