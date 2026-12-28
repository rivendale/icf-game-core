export type SynthWaveform = "sine" | "triangle" | "square" | "sawtooth" | "custom";

const SOFTWARE_RENDERER_RE =
  /swiftshader|llvmpipe|softpipe|microsoft\s+basic\s+render\s+driver|\bwarp\b|software|mesa\s+offscreen/i;

/**
 * Guard heavy synchronous GPU passes (e.g. runtime PMREM scene bakes) against
 * CPU software rasterizers so headless CI never times out.
 */
export function isSoftwareRendererHint(rendererName: string | null | undefined): boolean {
  return typeof rendererName === "string" && SOFTWARE_RENDERER_RE.test(rendererName);
}

/**
 * Smooth spatial distance attenuation returning [clamp01(minGain), 1].
 */
export function distanceAttenuatedGain(
  distance: number,
  maxDistance: number,
  minGain = 0,
  rolloff = 1.5
): number {
  const floor = Number.isFinite(minGain) ? Math.max(0, Math.min(1, minGain)) : 0;
  if (!Number.isFinite(distance) || !Number.isFinite(maxDistance) || maxDistance <= 0) {
    return floor;
  }
  const clampedDist = Math.max(0, Math.min(distance, maxDistance));
  const t = 1 - clampedDist / maxDistance;
  const curved = Math.pow(t, Math.max(0.1, rolloff));
  return floor + (1 - floor) * curved;
}

export interface ToneCueOptions {
  freqHz: number;
  endFreqHz?: number;
  durationSec?: number;
  attackSec?: number;
  gain?: number;
  type?: SynthWaveform;
  delaySec?: number;
}

export interface SynthAudioNode {
  connect(dest: any): any;
  disconnect(): void;
}

export interface SynthOscillatorLike extends SynthAudioNode {
  type: SynthWaveform;
  frequency: {
    setValueAtTime(val: number, time: number): void;
    exponentialRampToValueAtTime(val: number, time: number): void;
  };
  onended: ((ev: never) => unknown) | null;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface SynthGainLike extends SynthAudioNode {
  gain: {
    value?: number;
    setValueAtTime?(val: number, time: number): void;
    linearRampToValueAtTime?(val: number, time: number): void;
    exponentialRampToValueAtTime?(val: number, time: number): void;
  };
}

export interface SynthAudioContextLike {
  state: string;
  currentTime: number;
  destination: SynthAudioNode;
  createOscillator(): SynthOscillatorLike;
  createGain(): SynthGainLike;
}

/**
 * Play a crackle-free WebAudio tone with exponential tail and automatic node cleanup.
 */
export function playProceduralTone(
  ctx: (Partial<SynthAudioContextLike> & { state: string; currentTime: number; destination: SynthAudioNode }) | null | undefined,
  opts: ToneCueOptions,
  destination?: SynthAudioNode
): boolean {
  if (
    !ctx ||
    ctx.state !== "running" ||
    typeof ctx.createOscillator !== "function" ||
    typeof ctx.createGain !== "function"
  ) {
    return false;
  }
  const start = ctx.currentTime + Math.max(0, opts.delaySec ?? 0);
  const dur = Math.max(0.02, opts.durationSec ?? 0.16);
  const atk = Math.min(dur * 0.45, Math.max(0.004, opts.attackSec ?? 0.01));
  const peakGain = Math.max(0.001, Math.min(1, opts.gain ?? 0.22));
  const f0 = Math.max(20, opts.freqHz);
  const f1 = Math.max(20, opts.endFreqHz ?? f0);

  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = opts.type ?? "triangle";
  osc.frequency.setValueAtTime(f0, start);
  if (f1 !== f0) {
    osc.frequency.exponentialRampToValueAtTime(f1, start + dur);
  }
  env.gain.setValueAtTime?.(0.0001, start);
  env.gain.linearRampToValueAtTime?.(peakGain, start + atk);
  env.gain.exponentialRampToValueAtTime?.(0.0001, start + dur);

  osc.connect(env);
  env.connect(destination ?? ctx.destination);
  osc.onended = () => {
    try {
      osc.disconnect();
      env.disconnect();
    } catch {
      // ignore teardown errors
    }
  };
  osc.start(start);
  osc.stop(start + dur + 0.02);
  return true;
}

/**
 * Schedule an original multi-note procedural chime sequence on a running AudioContext.
 */
export function playProceduralChime(
  ctx: SynthAudioContextLike | null | undefined,
  notesHz: readonly number[],
  stepSec = 0.09,
  opts: Omit<ToneCueOptions, "freqHz" | "delaySec"> = {},
  destination?: SynthAudioNode
): number {
  if (!ctx || ctx.state !== "running" || notesHz.length === 0) return 0;
  let scheduled = 0;
  for (let i = 0; i < notesHz.length; i += 1) {
    const freqHz = notesHz[i]!;
    if (
      playProceduralTone(
        ctx,
        {
          ...opts,
          freqHz,
          delaySec: i * Math.max(0.02, stepSec),
        },
        destination
      )
    ) {
      scheduled += 1;
    }
  }
  return scheduled;
}
