import type { StorageLike } from "./save.js";

export type FortniteCoreActionId =
  | "move"
  | "look"
  | "fire"
  | "aim"
  | "jump"
  | "sprint"
  | "crouch"
  | "reload"
  | "interact"
  | "hotbar"
  | "map"
  | "pause";

export type FortniteCommandActionId =
  | "smartPing"
  | "dangerPing"
  | "commandWheel"
  | "mapPing";

export type FortnitePlusActionId = FortniteCoreActionId | FortniteCommandActionId;

export type ControlGestureKind = "tap" | "double_tap" | "hold" | "hold_drag" | "chord";

export interface ControlActionSpec {
  readonly id: FortnitePlusActionId;
  readonly category: "core" | "command";
  readonly label: string;
  readonly desktop: string;
  readonly gamepad: string;
  readonly touch: string;
  readonly codes?: readonly string[];
  readonly gesture?: ControlGestureKind;
}

function freezeActionSpec(spec: ControlActionSpec): ControlActionSpec {
  if (spec.codes) {
    Object.freeze(spec.codes);
  }
  return Object.freeze(spec);
}

/**
 * Canonical ICF Fortnite+ universal control table shared across Three.js and Godot titles.
 * Combines core Fortnite muscle-memory bindings with four command/ping verbs.
 */
export const FORTNITE_PLUS_ACTIONS: Readonly<Record<FortnitePlusActionId, ControlActionSpec>> =
  Object.freeze({
    move: freezeActionSpec({
      id: "move",
      category: "core",
      label: "Move",
      desktop: "WASD",
      gamepad: "Left Stick",
      touch: "Left Virtual Stick",
      codes: ["KeyW", "KeyA", "KeyS", "KeyD"],
    }),
    look: freezeActionSpec({
      id: "look",
      category: "core",
      label: "Look",
      desktop: "Mouse",
      gamepad: "Right Stick",
      touch: "Right Look Drag",
    }),
    fire: freezeActionSpec({
      id: "fire",
      category: "core",
      label: "Fire / Primary",
      desktop: "LMB",
      gamepad: "RT",
      touch: "Fire Button",
    }),
    aim: freezeActionSpec({
      id: "aim",
      category: "core",
      label: "Aim / Secondary",
      desktop: "RMB",
      gamepad: "LT",
      touch: "ADS Button",
    }),
    jump: freezeActionSpec({
      id: "jump",
      category: "core",
      label: "Jump / Vault",
      desktop: "Space",
      gamepad: "A / Cross",
      touch: "Jump Button",
      codes: ["Space"],
    }),
    sprint: freezeActionSpec({
      id: "sprint",
      category: "core",
      label: "Sprint",
      desktop: "Shift",
      gamepad: "L3",
      touch: "Sprint Toggle / Outer Ring",
      codes: ["ShiftLeft", "ShiftRight"],
    }),
    crouch: freezeActionSpec({
      id: "crouch",
      category: "core",
      label: "Crouch / Slide",
      desktop: "Ctrl / C",
      gamepad: "B / Circle / R3",
      touch: "Crouch Button",
      codes: ["ControlLeft", "KeyC"],
    }),
    reload: freezeActionSpec({
      id: "reload",
      category: "core",
      label: "Reload",
      desktop: "R",
      gamepad: "X / Square",
      touch: "Reload Button",
      codes: ["KeyR"],
    }),
    interact: freezeActionSpec({
      id: "interact",
      category: "core",
      label: "Interact / Use",
      desktop: "E",
      gamepad: "X / Square (Hold)",
      touch: "Context Interact Button",
      codes: ["KeyE"],
    }),
    hotbar: freezeActionSpec({
      id: "hotbar",
      category: "core",
      label: "Hotbar / Loadout",
      desktop: "1-5 / Wheel",
      gamepad: "D-pad Left–Right (or LB cycle)",
      touch: "Hotbar Slot Tap",
      codes: ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5"],
    }),
    map: freezeActionSpec({
      id: "map",
      category: "core",
      label: "Tactical Map",
      desktop: "M",
      gamepad: "View / Touchpad",
      touch: "Minimap Tap",
      codes: ["KeyM"],
    }),
    pause: freezeActionSpec({
      id: "pause",
      category: "core",
      label: "Pause / Menu",
      desktop: "Esc / P",
      gamepad: "Menu / Options",
      touch: "Pause Button",
      codes: ["Escape", "KeyP"],
    }),
    smartPing: freezeActionSpec({
      id: "smartPing",
      category: "command",
      label: "Smart Ping",
      desktop: "MMB (Tap)",
      gamepad: "RB (Tap)",
      touch: "PING (Tap)",
      gesture: "tap",
    }),
    dangerPing: freezeActionSpec({
      id: "dangerPing",
      category: "command",
      label: "Danger Ping",
      desktop: "MMB (Double-Tap)",
      gamepad: "RB (Double-Tap)",
      touch: "PING (Double-Tap)",
      gesture: "double_tap",
    }),
    commandWheel: freezeActionSpec({
      id: "commandWheel",
      category: "command",
      label: "Command Wheel",
      desktop: "Hold V or Q / Hold MMB",
      gamepad: "Hold RB + Right Stick",
      touch: "PING (Hold + Drag)",
      codes: ["KeyV", "KeyQ"],
      gesture: "hold_drag",
    }),
    mapPing: freezeActionSpec({
      id: "mapPing",
      category: "command",
      label: "Map Ping",
      desktop: "M + Click",
      gamepad: "Map Cursor + A / Cross",
      touch: "Map Tap",
      codes: ["KeyM"],
      gesture: "chord",
    }),
  });

const TAU = Math.PI * 2;
const TOP_RAD = -Math.PI / 2;
const RADIAL_BOUNDARY_EPS = 1e-12;

/**
 * Pick a clockwise radial wheel slice `0..sliceCount-1` with slice `0` centered
 * at 12 o'clock (top = `-Y` in screen space, spanning `[-PI/N, +PI/N)` around
 * `-Math.PI / 2`), or `-1` inside deadzone / on invalid args.
 */
export function pickRadialSlice(
  dx: number,
  dy: number,
  sliceCount: number,
  deadzonePx = 0
): number {
  if (
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isInteger(sliceCount) ||
    sliceCount <= 0 ||
    !Number.isFinite(deadzonePx) ||
    deadzonePx < 0
  ) {
    return -1;
  }
  const dist = Math.hypot(dx, dy);
  if (dist === 0 || dist <= deadzonePx) {
    return -1;
  }
  const sliceAngle = TAU / sliceCount;
  const shifted = Math.atan2(dy, dx) - TOP_RAD + sliceAngle * 0.5;
  const wrapped = ((shifted % TAU) + TAU) % TAU;
  return Math.floor(((wrapped + RADIAL_BOUNDARY_EPS) / TAU) * sliceCount) % sliceCount;
}

/**
 * Return the screen-space center angle in radians for radial slice `index`
 * (`0..sliceCount-1`), matching `pickRadialSlice` (slice `0` at `-Math.PI / 2`).
 * Returns `NaN` if `index` or `sliceCount` is out of range or non-integer.
 */
export function getRadialSliceCenterAngle(index: number, sliceCount: number): number {
  if (
    !Number.isInteger(index) ||
    !Number.isInteger(sliceCount) ||
    sliceCount <= 0 ||
    index < 0 ||
    index >= sliceCount
  ) {
    return Number.NaN;
  }
  return TOP_RAD + index * (TAU / sliceCount);
}

export type TapHoldOutcomeKind = "tap" | "double_tap" | "hold_release" | "ignore";

export interface TapHoldOutcome {
  readonly kind: TapHoldOutcomeKind;
  readonly durationMs: number;
}

export interface TapHoldTracker {
  down(nowMs: number): boolean;
  up(nowMs: number): TapHoldOutcome;
  isHoldActive(nowMs: number): boolean;
  cancel(): void;
}

/**
 * Pure stateful tap / double-tap / hold discriminator driven by caller timestamps.
 *
 * Emits `'tap'` immediately on the first release (zero `doubleTapMs` input delay);
 * if a second quick release occurs within `doubleTapMs`, emits `'double_tap'` so
 * callers (e.g. Smart Ping) can escalate or replace the active tap action in-place.
 */
export function createTapHoldTracker(
  holdThresholdMs = 220,
  doubleTapMs = 350
): TapHoldTracker {
  const holdThreshold =
    Number.isFinite(holdThresholdMs) && holdThresholdMs >= 0 ? holdThresholdMs : 220;
  const doubleTapWindow =
    Number.isFinite(doubleTapMs) && doubleTapMs >= 0 ? doubleTapMs : 350;

  let isDown = false;
  let downAtMs: number | null = null;
  let lastTapAtMs: number | null = null;

  function down(nowMs: number): boolean {
    if (!Number.isFinite(nowMs) || isDown) {
      return false;
    }
    isDown = true;
    downAtMs = nowMs;
    return true;
  }

  function isHoldActive(nowMs: number): boolean {
    if (!isDown || downAtMs === null || !Number.isFinite(nowMs) || nowMs < downAtMs) {
      return false;
    }
    return nowMs - downAtMs >= holdThreshold;
  }

  function up(nowMs: number): TapHoldOutcome {
    if (!isDown || downAtMs === null) {
      return { kind: "ignore", durationMs: 0 };
    }
    if (!Number.isFinite(nowMs) || nowMs < downAtMs) {
      isDown = false;
      downAtMs = null;
      lastTapAtMs = null;
      return { kind: "ignore", durationMs: 0 };
    }
    const durationMs = nowMs - downAtMs;
    isDown = false;
    downAtMs = null;

    if (durationMs >= holdThreshold) {
      lastTapAtMs = null;
      return { kind: "hold_release", durationMs };
    }

    if (
      lastTapAtMs !== null &&
      nowMs >= lastTapAtMs &&
      nowMs - lastTapAtMs <= doubleTapWindow
    ) {
      lastTapAtMs = null;
      return { kind: "double_tap", durationMs };
    }

    lastTapAtMs = nowMs;
    return { kind: "tap", durationMs };
  }

  function cancel(): void {
    isDown = false;
    downAtMs = null;
    lastTapAtMs = null;
  }

  return { down, up, isHoldActive, cancel };
}

export type SmartPingHitKind =
  | "enemy"
  | "ally"
  | "objective_friendly"
  | "objective_enemy"
  | "objective_neutral"
  | "ground"
  | "sky";

export interface SmartPingHit {
  readonly kind: SmartPingHitKind;
}

export type SmartPingKind = "danger" | "enemy" | "defend" | "attack" | "move" | "help";

/**
 * Resolve a world raycast target and optional double-tap modifier into a semantic ping kind.
 */
export function resolveSmartPing(
  hit: SmartPingHit | null,
  doubleTap = false
): SmartPingKind | null {
  if (!hit || hit.kind === "sky") {
    return null;
  }
  if (doubleTap) {
    return "danger";
  }
  switch (hit.kind) {
    case "enemy":
      return "enemy";
    case "ally":
      return "help";
    case "objective_friendly":
      return "defend";
    case "objective_enemy":
    case "objective_neutral":
      return "attack";
    case "ground":
      return "move";
    default:
      return null;
  }
}

export interface HintCounter {
  shouldShow(): boolean;
  recordUse(): number;
  count(): number;
  reset(): void;
}

function resolveDefaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function parseStrictNonNegativeInt(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw)) {
    return null;
  }
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * Quota- and private-browsing-safe teaching counter that retires control hints
 * after `maxShows` confirmed uses.
 */
export function createHintCounter(
  storageKey: string,
  maxShows = 3,
  storage?: StorageLike | null
): HintCounter {
  const resolvedStorage = storage === undefined ? resolveDefaultStorage() : storage;
  const cap = Number.isFinite(maxShows) ? Math.max(0, Math.floor(maxShows)) : 3;
  let storageWritable = resolvedStorage !== null;
  let memoryCount = 0;

  function readCount(): number {
    if (!resolvedStorage || !storageWritable) {
      return memoryCount;
    }
    try {
      const raw = resolvedStorage.getItem(storageKey);
      if (raw === null) {
        memoryCount = 0;
        return 0;
      }
      const parsed = parseStrictNonNegativeInt(raw);
      if (parsed === null) {
        return memoryCount;
      }
      memoryCount = parsed;
      return parsed;
    } catch {
      storageWritable = false;
      return memoryCount;
    }
  }

  function count(): number {
    return readCount();
  }

  function shouldShow(): boolean {
    return count() < cap;
  }

  function recordUse(): number {
    const next = readCount() + 1;
    memoryCount = next;
    if (resolvedStorage && storageWritable) {
      try {
        resolvedStorage.setItem(storageKey, String(next));
      } catch {
        storageWritable = false;
      }
    }
    return next;
  }

  function reset(): void {
    memoryCount = 0;
    if (resolvedStorage && storageWritable) {
      try {
        if (typeof resolvedStorage.removeItem === "function") {
          resolvedStorage.removeItem(storageKey);
        } else {
          resolvedStorage.setItem(storageKey, "0");
        }
      } catch {
        storageWritable = false;
      }
    }
  }

  return { shouldShow, recordUse, count, reset };
}

export type GameplayControlState =
  | "on_foot"
  | "in_vehicle"
  | "in_cover"
  | "scoped"
  | "dead"
  | (string & {});

export interface ContextHint {
  readonly id: string;
  readonly label: string;
  readonly binding?: string;
  readonly states: readonly GameplayControlState[];
  readonly priority?: number;
  readonly visible?: boolean;
}

function normalizePriority(priority: number | undefined): number {
  return typeof priority === "number" && Number.isFinite(priority) ? priority : 0;
}

/**
 * Filter control hints to the active gameplay state, sort by descending priority
 * (stable on ties, non-finite treated as `0`), and cap the visible HUD list at `maxCount`.
 */
export function filterContextHints<T extends ContextHint>(
  hints: readonly T[],
  activeState: string,
  maxCount = 4
): T[] {
  if (!Array.isArray(hints) || !Number.isFinite(maxCount) || maxCount <= 0) {
    return [];
  }
  const limit = Math.floor(maxCount);
  return hints
    .filter(
      (hint) =>
        hint != null &&
        hint.visible !== false &&
        Array.isArray(hint.states) &&
        (hint.states.includes(activeState) || hint.states.includes("*"))
    )
    .sort((a, b) => normalizePriority(b.priority) - normalizePriority(a.priority))
    .slice(0, limit);
}
