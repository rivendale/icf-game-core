import { ACESFilmicToneMapping, type ToneMapping } from "three";

export interface AdaptiveDprOptions {
  targetFrameMs?: number;
  minDpr?: number;
  maxDpr?: number;
  devicePixelRatio?: number;
  step?: number;
  initialDpr?: number;
  stepDownThresholdMs?: number;
  stepUpThresholdMs?: number;
  windowSize?: number;
  stepDownFrames?: number;
  stepUpFrames?: number;
  trialIntervalMs?: number;
  maxBackoffExponent?: number;
}

/**
 * Rolling-average DPR scaler targeting 16.67 ms (60 Hz) so Iris Xe DPR-2 laptops
 * drop resolution smoothly under sustained or alternating load, never supersample
 * above `devicePixelRatio`, and probe step-ups on a timer with exponential backoff.
 */
export class AdaptiveDprController {
  readonly targetFrameMs: number;
  readonly minDpr: number;
  readonly maxDpr: number;
  readonly deviceDpr: number;
  readonly step: number;
  readonly stepDownThresholdMs: number;
  readonly stepUpThresholdMs: number;
  readonly windowSize: number;
  readonly stepUpFrames: number;
  readonly trialIntervalMs: number;
  readonly maxBackoffExponent: number;

  private currentDpr: number;
  private samples: number[] = [];
  private stableFastFrames = 0;
  private inTrial = false;
  private preTrialDpr: number;
  private backoffLevel = 0;
  private trialCooldownRemainingMs: number;

  constructor(options: AdaptiveDprOptions = {}) {
    this.targetFrameMs = options.targetFrameMs ?? 16.67;
    const rawDeviceDpr =
      options.devicePixelRatio ??
      (typeof window !== "undefined" &&
      Number.isFinite(window.devicePixelRatio) &&
      window.devicePixelRatio > 0
        ? window.devicePixelRatio
        : 1);
    this.deviceDpr = Number.isFinite(rawDeviceDpr) && rawDeviceDpr > 0 ? rawDeviceDpr : 1;
    const requestedMax =
      options.maxDpr !== undefined && Number.isFinite(options.maxDpr) && options.maxDpr > 0
        ? options.maxDpr
        : 2.0;
    const requestedMin =
      options.minDpr !== undefined && Number.isFinite(options.minDpr) && options.minDpr > 0
        ? options.minDpr
        : 1.0;
    this.maxDpr = Math.min(requestedMax, this.deviceDpr);
    this.minDpr = Math.min(this.maxDpr, requestedMin);
    this.step = Math.max(0.05, options.step ?? 0.25);
    this.stepDownThresholdMs = options.stepDownThresholdMs ?? this.targetFrameMs * 1.18;
    // Allow 60 Hz vsync (~16.67 ms) frames to qualify for timed trial step-ups.
    this.stepUpThresholdMs = options.stepUpThresholdMs ?? this.targetFrameMs * 1.05;
    const rawWindowSize = options.windowSize ?? options.stepDownFrames ?? 12;
    this.windowSize =
      Number.isFinite(rawWindowSize) && rawWindowSize > 0
        ? Math.max(1, Math.floor(rawWindowSize))
        : 12;
    const rawStepUpFrames = options.stepUpFrames ?? this.windowSize;
    this.stepUpFrames =
      Number.isFinite(rawStepUpFrames) && rawStepUpFrames > 0
        ? Math.max(1, Math.floor(rawStepUpFrames))
        : this.windowSize;
    this.trialIntervalMs = Math.max(0, options.trialIntervalMs ?? 5000);
    this.maxBackoffExponent = Math.max(0, options.maxBackoffExponent ?? 6);
    this.trialCooldownRemainingMs = this.trialIntervalMs;
    const rawInitial = options.initialDpr;
    const validInitial =
      rawInitial !== undefined && Number.isFinite(rawInitial) && rawInitial > 0
        ? rawInitial
        : this.maxDpr;
    this.currentDpr = this.clampDpr(validInitial);
    this.preTrialDpr = this.currentDpr;
  }

  private clampDpr(dpr: number): number {
    if (!Number.isFinite(dpr) || dpr >= this.maxDpr) return this.maxDpr;
    if (dpr <= this.minDpr) return this.minDpr;
    return Math.min(this.maxDpr, Math.max(this.minDpr, Math.round(dpr * 100) / 100));
  }

  getDpr(): number {
    return this.currentDpr;
  }

  getAverageFrameMs(): number {
    if (this.samples.length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < this.samples.length; i += 1) {
      sum += this.samples[i]!;
    }
    return sum / this.samples.length;
  }

  getBackoffLevel(): number {
    return this.backoffLevel;
  }

  isTrialActive(): boolean {
    return this.inTrial;
  }

  reset(dpr = this.maxDpr): void {
    const valid = Number.isFinite(dpr) && dpr > 0 ? dpr : this.maxDpr;
    this.currentDpr = this.clampDpr(valid);
    this.preTrialDpr = this.currentDpr;
    this.samples = [];
    this.stableFastFrames = 0;
    this.inTrial = false;
    this.backoffLevel = 0;
    this.trialCooldownRemainingMs = this.trialIntervalMs;
  }

  private hasSustainedSlowLoad(avg: number): boolean {
    if (avg < this.stepDownThresholdMs) return false;
    const minSlowFrames = Math.min(this.samples.length, 2);
    let slowCount = 0;
    for (let i = 0; i < this.samples.length; i += 1) {
      if (this.samples[i]! >= this.stepDownThresholdMs) slowCount += 1;
    }
    return slowCount >= minSlowFrames;
  }

  recordFrame(frameMs: number): number {
    if (!Number.isFinite(frameMs) || frameMs <= 0) {
      return this.currentDpr;
    }

    this.samples.push(frameMs);
    if (this.samples.length > this.windowSize) {
      this.samples.shift();
    }

    if (this.inTrial) {
      if (this.samples.length >= this.windowSize) {
        const avg = this.getAverageFrameMs();
        const failed = this.hasSustainedSlowLoad(avg);
        this.inTrial = false;
        this.samples = [];
        if (failed) {
          this.currentDpr = this.clampDpr(this.preTrialDpr);
          this.backoffLevel = Math.min(this.maxBackoffExponent, this.backoffLevel + 1);
          this.trialCooldownRemainingMs = this.trialIntervalMs * 2 ** this.backoffLevel;
        } else {
          this.backoffLevel = 0;
          this.trialCooldownRemainingMs = this.trialIntervalMs;
        }
      }
      return this.currentDpr;
    }

    if (this.samples.length >= this.windowSize) {
      const avg = this.getAverageFrameMs();
      if (this.hasSustainedSlowLoad(avg)) {
        const nextDpr = this.clampDpr(this.currentDpr - this.step);
        this.stableFastFrames = 0;
        if (nextDpr < this.currentDpr) {
          this.currentDpr = nextDpr;
          this.trialCooldownRemainingMs = this.trialIntervalMs * 2 ** this.backoffLevel;
          this.samples = [];
        }
        return this.currentDpr;
      }
    }

    if (this.currentDpr < this.maxDpr) {
      this.trialCooldownRemainingMs = Math.max(0, this.trialCooldownRemainingMs - frameMs);
      if (frameMs <= this.stepUpThresholdMs) {
        this.stableFastFrames += 1;
      } else {
        this.stableFastFrames = 0;
      }
      if (
        this.trialCooldownRemainingMs <= 0 &&
        this.samples.length >= this.windowSize &&
        this.stableFastFrames >= this.stepUpFrames &&
        this.getAverageFrameMs() <= this.stepUpThresholdMs
      ) {
        const nextDpr = this.clampDpr(this.currentDpr + this.step);
        if (nextDpr > this.currentDpr) {
          this.preTrialDpr = this.currentDpr;
          this.currentDpr = nextDpr;
          this.inTrial = true;
          this.samples = [];
          this.stableFastFrames = 0;
        }
      }
    } else {
      this.stableFastFrames = 0;
    }

    return this.currentDpr;
  }
}

export interface Disposable {
  dispose(): void;
}

/**
 * Tracks GPU resources (geometries, materials, textures, render targets) and
 * guarantees safe, idempotent single disposal on teardown.
 */
export class DisposeRegistry {
  private readonly items = new Set<Disposable>();

  get size(): number {
    return this.items.size;
  }

  track<T extends Disposable>(resource: T): T {
    this.items.add(resource);
    return resource;
  }

  disposeOne(resource: Disposable): boolean {
    if (!this.items.delete(resource)) {
      return false;
    }
    resource.dispose();
    return true;
  }

  disposeAll(): number {
    const snapshot = Array.from(this.items);
    this.items.clear();
    const errors: unknown[] = [];
    for (const item of snapshot) {
      try {
        item.dispose();
      } catch (err) {
        errors.push(err);
      }
    }
    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new AggregateError(errors, `${errors.length} resources failed to dispose`);
    }
    return snapshot.length;
  }
}

export const MAX_FIXED_STEP_SEC = 1 / 90;

export interface TimerLike {
  update(timestamp?: number): void;
  getDelta(): number;
}

export interface FrameClockOptions {
  fixedStepSec?: number;
  maxFrameDeltaSec?: number;
  maxSubsteps?: number;
}

export interface FrameStepResult {
  steps: number;
  alpha: number;
  clampedDelta: number;
  fixedStepSec: number;
}

/**
 * Fixed-substep accumulator capped at <= 1/90 s, compatible with Three.js r188 Timer.
 */
export class FrameClock {
  readonly fixedStepSec: number;
  readonly maxFrameDeltaSec: number;
  readonly maxSubsteps: number;
  private accumulator = 0;

  constructor(options: FrameClockOptions = {}) {
    const requestedStep = options.fixedStepSec ?? MAX_FIXED_STEP_SEC;
    this.fixedStepSec = Math.min(MAX_FIXED_STEP_SEC, Math.max(1 / 1000, requestedStep));
    this.maxFrameDeltaSec = Math.max(this.fixedStepSec, options.maxFrameDeltaSec ?? 0.1);
    const defaultSubsteps = Math.max(12, Math.ceil(this.maxFrameDeltaSec / this.fixedStepSec) + 1);
    this.maxSubsteps = Math.max(1, options.maxSubsteps ?? defaultSubsteps);
  }

  reset(): void {
    this.accumulator = 0;
  }

  step(rawDeltaSec: number, onFixedStep: (dt: number) => void): FrameStepResult {
    const clampedDelta =
      Number.isFinite(rawDeltaSec) && rawDeltaSec > 0
        ? Math.min(this.maxFrameDeltaSec, rawDeltaSec)
        : 0;
    this.accumulator += clampedDelta;

    let steps = 0;
    while (this.accumulator + 1e-9 >= this.fixedStepSec && steps < this.maxSubsteps) {
      onFixedStep(this.fixedStepSec);
      this.accumulator = Math.max(0, this.accumulator - this.fixedStepSec);
      steps += 1;
    }
    if (steps >= this.maxSubsteps && this.accumulator > this.fixedStepSec) {
      this.accumulator = this.fixedStepSec;
    }

    return {
      steps,
      alpha: this.accumulator / this.fixedStepSec,
      clampedDelta,
      fixedStepSec: this.fixedStepSec,
    };
  }

  stepFromTimer(timer: TimerLike, onFixedStep: (dt: number) => void, timestampMs?: number): FrameStepResult {
    timer.update(timestampMs);
    return this.step(timer.getDelta(), onFixedStep);
  }
}

export interface RendererConfigOptions {
  antialias?: boolean;
  alpha?: boolean;
  maxDpr?: number;
  devicePixelRatio?: number;
  toneMappingExposure?: number;
  preferWebGPU?: boolean;
}

export interface RendererConfig {
  preferredBackend: "webgpu" | "webgl2";
  fallbackBackend: "webgl2";
  webgpuSupported: boolean;
  powerPreference: "high-performance";
  antialias: boolean;
  alpha: boolean;
  pixelRatio: number;
  toneMapping: ToneMapping;
  toneMappingExposure: number;
}

export function createRendererConfig(options: RendererConfigOptions = {}): RendererConfig {
  const webgpuSupported =
    typeof navigator !== "undefined" && typeof (navigator as { gpu?: unknown }).gpu !== "undefined";
  const preferWebGPU = options.preferWebGPU ?? true;
  const maxDpr =
    options.maxDpr !== undefined && Number.isFinite(options.maxDpr) && options.maxDpr > 0
      ? options.maxDpr
      : 2;
  const fallbackDpr =
    typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 1;
  const rawDpr =
    options.devicePixelRatio !== undefined &&
    Number.isFinite(options.devicePixelRatio) &&
    options.devicePixelRatio > 0
      ? options.devicePixelRatio
      : fallbackDpr;

  return {
    preferredBackend: preferWebGPU && webgpuSupported ? "webgpu" : "webgl2",
    fallbackBackend: "webgl2",
    webgpuSupported,
    powerPreference: "high-performance",
    antialias: options.antialias ?? true,
    alpha: options.alpha ?? false,
    pixelRatio: Math.min(maxDpr, rawDpr),
    toneMapping: ACESFilmicToneMapping,
    toneMappingExposure: options.toneMappingExposure ?? 1.0,
  };
}
