export const MIN_TOUCH_TARGET_PX = 44;

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface StickSample {
  x: number;
  y: number;
  magnitude: number;
  active: boolean;
  pointerId: number | null;
}

export interface VirtualStickOptions {
  radiusPx?: number;
  deadzone?: number;
}

/** Detect coarse touch pointer environments safely in browser or SSR. */
export function isCoarsePointer(): boolean {
  return (
    typeof matchMedia === "function" &&
    matchMedia("(pointer: coarse)").matches
  );
}

/** Axis-aligned overlap check (strict positive area intersection). */
export function rectsOverlap(a: RectLike, b: RectLike): boolean {
  const overlapW = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const overlapH = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return overlapW > 0 && overlapH > 0;
}

export interface TouchTargetMeasurement {
  label: string;
  width: number;
  height: number;
  rect: RectLike;
}

export interface TouchAuditResult {
  ok: boolean;
  undersized: string[];
  overlappingHud: string[];
}

/**
 * Verify touch controls meet the >=44px accessibility floor and do not collide
 * with protected HUD panels.
 */
export function auditTouchTargets(
  controls: readonly TouchTargetMeasurement[],
  hudPanels: readonly RectLike[] = [],
  minSizePx = MIN_TOUCH_TARGET_PX
): TouchAuditResult {
  const undersized: string[] = [];
  const overlappingHud: string[] = [];
  for (const ctrl of controls) {
    if (ctrl.width < minSizePx || ctrl.height < minSizePx) {
      undersized.push(`${ctrl.label} (${Math.round(ctrl.width)}x${Math.round(ctrl.height)})`);
    }
    for (const hud of hudPanels) {
      if (rectsOverlap(ctrl.rect, hud)) {
        overlappingHud.push(ctrl.label);
        break;
      }
    }
  }
  return {
    ok: undersized.length === 0 && overlappingHud.length === 0,
    undersized,
    overlappingHud,
  };
}

/**
 * Deterministic thumb-stick state tracker with circular clamping, deadzone,
 * single-pointer lock, and fail-safe release on blur/cancel/pause.
 */
export class VirtualStickController {
  readonly radiusPx: number;
  readonly deadzone: number;
  private originX = 0;
  private originY = 0;
  private state: StickSample = {
    x: 0,
    y: 0,
    magnitude: 0,
    active: false,
    pointerId: null,
  };

  constructor(options: VirtualStickOptions = {}) {
    this.radiusPx = Math.max(12, options.radiusPx ?? 48);
    this.deadzone = Math.min(0.6, Math.max(0, options.deadzone ?? 0.14));
  }

  start(pointerId: number, clientX: number, clientY: number): boolean {
    if (this.state.active) return false;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;
    this.originX = clientX;
    this.originY = clientY;
    this.state = {
      x: 0,
      y: 0,
      magnitude: 0,
      active: true,
      pointerId,
    };
    return true;
  }

  move(pointerId: number, clientX: number, clientY: number): boolean {
    if (!this.state.active || this.state.pointerId !== pointerId) return false;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;
    const dx = clientX - this.originX;
    const dy = clientY - this.originY;
    const dist = Math.hypot(dx, dy);
    const rawMag = Math.min(1, dist / this.radiusPx);
    if (rawMag <= this.deadzone || dist === 0) {
      this.state = {
        x: 0,
        y: 0,
        magnitude: 0,
        active: true,
        pointerId,
      };
      return true;
    }
    const scaled = (rawMag - this.deadzone) / (1 - this.deadzone);
    this.state = {
      x: (dx / dist) * scaled,
      y: (dy / dist) * scaled,
      magnitude: scaled,
      active: true,
      pointerId,
    };
    return true;
  }

  end(pointerId: number): boolean {
    if (!this.state.active || this.state.pointerId !== pointerId) return false;
    this.reset();
    return true;
  }

  reset(): void {
    this.state = {
      x: 0,
      y: 0,
      magnitude: 0,
      active: false,
      pointerId: null,
    };
  }

  getSample(): Readonly<StickSample> {
    return this.state;
  }
}
