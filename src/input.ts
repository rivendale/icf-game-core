export interface KeyEventLike {
  code: string;
  repeat?: boolean;
  target?: { tagName?: string; isContentEditable?: boolean } | null;
  preventDefault?: () => void;
}

export interface PointerEventLike {
  target: unknown;
  pointerId?: number;
  clientX?: number;
  clientY?: number;
  button?: number;
  buttons?: number;
}

export interface TouchEventLike {
  target: unknown;
  touches?: { length: number };
  targetTouches?: { length: number };
}

export interface EventSourceLike {
  addEventListener(type: string, listener: (ev: any) => void): void;
  removeEventListener(type: string, listener: (ev: any) => void): void;
}

export interface DocumentVisibilityLike extends EventSourceLike {
  hidden?: boolean;
}

export interface PointerState {
  down: boolean;
  x: number;
  y: number;
  button: number;
  activePointerId: number | null;
}

export interface InputControllerOptions {
  canvas?: unknown;
  bindings?: Record<string, string>;
  preventDefault?: boolean;
}

const NAVIGATION_KEY_CODES = new Set([
  "Space",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);

/**
 * Deterministic keyboard/pointer/touch input manager with canvas-target gating,
 * blur/visibility/pause clearing, and collision-free key remapping.
 */
export class InputController {
  private readonly pressedKeys = new Set<string>();
  private readonly actionToKey = new Map<string, string>();
  private readonly keyToAction = new Map<string, string>();
  private canvas: unknown;
  private readonly preventDefault: boolean;
  private paused = false;
  private touchCount = 0;
  private pointer: PointerState = {
    down: false,
    x: 0,
    y: 0,
    button: -1,
    activePointerId: null,
  };

  private attachedWindow: EventSourceLike | null = null;
  private attachedDocument: DocumentVisibilityLike | null = null;
  private attachedCanvas: EventSourceLike | null = null;

  constructor(options: InputControllerOptions = {}) {
    this.canvas = options.canvas ?? null;
    this.preventDefault = options.preventDefault ?? true;
    if (options.bindings) {
      for (const [action, code] of Object.entries(options.bindings)) {
        this.bindKey(action, code);
      }
    }
  }

  private isEventSource(obj: unknown): obj is EventSourceLike {
    return (
      obj !== null &&
      typeof obj === "object" &&
      typeof (obj as EventSourceLike).addEventListener === "function" &&
      typeof (obj as EventSourceLike).removeEventListener === "function"
    );
  }

  private attachCanvasListeners(target: EventSourceLike): void {
    target.addEventListener("pointerdown", this.handlePointerDown);
    target.addEventListener("touchstart", this.handleTouchStart);
    target.addEventListener("touchend", this.handleTouchEnd);
    target.addEventListener("touchcancel", this.handleTouchEnd);
    this.attachedCanvas = target;
  }

  private detachCanvasListeners(): void {
    if (!this.attachedCanvas) return;
    this.attachedCanvas.removeEventListener("pointerdown", this.handlePointerDown);
    this.attachedCanvas.removeEventListener("touchstart", this.handleTouchStart);
    this.attachedCanvas.removeEventListener("touchend", this.handleTouchEnd);
    this.attachedCanvas.removeEventListener("touchcancel", this.handleTouchEnd);
    this.attachedCanvas = null;
  }

  setCanvas(canvas?: unknown): void {
    const nextCanvas = canvas ?? null;
    if (this.canvas === nextCanvas) return;
    const wasAttached =
      this.attachedWindow !== null ||
      this.attachedDocument !== null ||
      this.attachedCanvas !== null;
    this.canvas = nextCanvas;
    if (!wasAttached) return;

    this.detachCanvasListeners();
    this.pointer.down = false;
    this.pointer.button = -1;
    this.pointer.activePointerId = null;
    this.touchCount = 0;

    const nextTarget = this.isEventSource(nextCanvas) ? nextCanvas : this.attachedWindow;
    if (nextTarget) {
      this.attachCanvasListeners(nextTarget);
    }
  }

  bindKey(action: string, code: string): void {
    const prevCode = this.actionToKey.get(action);
    if (prevCode !== undefined) {
      this.keyToAction.delete(prevCode);
    }
    const existingAction = this.keyToAction.get(code);
    if (existingAction !== undefined && existingAction !== action) {
      this.actionToKey.delete(existingAction);
    }
    this.actionToKey.set(action, code);
    this.keyToAction.set(code, action);
  }

  /**
   * Swap-safe remap: if `newCode` is currently bound to another action, swaps the
   * two bindings. Refuses (`false`) when `action` has no prior key and `newCode`
   * is already taken, so an existing binding never silently vanishes.
   */
  remapKey(action: string, newCode: string): boolean {
    const oldCode = this.actionToKey.get(action);
    if (oldCode === newCode) return true;

    const displacedAction = this.keyToAction.get(newCode);
    if (displacedAction !== undefined && displacedAction !== action) {
      if (oldCode === undefined) {
        return false;
      }
      this.actionToKey.set(displacedAction, oldCode);
      this.keyToAction.set(oldCode, displacedAction);
    } else if (oldCode !== undefined) {
      this.keyToAction.delete(oldCode);
    }

    this.actionToKey.set(action, newCode);
    this.keyToAction.set(newCode, action);
    return true;
  }

  getKeyForAction(action: string): string | undefined {
    return this.actionToKey.get(action);
  }

  getActionForKey(code: string): string | undefined {
    return this.keyToAction.get(code);
  }

  isKeyDown(code: string): boolean {
    return !this.paused && this.pressedKeys.has(code);
  }

  isActionDown(action: string): boolean {
    if (this.paused) return false;
    const code = this.actionToKey.get(action);
    return code !== undefined && this.pressedKeys.has(code);
  }

  getPointerState(): Readonly<PointerState> {
    return { ...this.pointer };
  }

  getTouchCount(): number {
    return this.paused ? 0 : this.touchCount;
  }

  isPaused(): boolean {
    return this.paused;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.clear();
    }
  }

  clear(): void {
    this.pressedKeys.clear();
    this.touchCount = 0;
    this.pointer.down = false;
    this.pointer.button = -1;
    this.pointer.activePointerId = null;
  }

  private isEditableTarget(target: KeyEventLike["target"]): boolean {
    if (!target || typeof target !== "object") return false;
    if (target.isContentEditable) return true;
    const tag = typeof target.tagName === "string" ? target.tagName.toUpperCase() : "";
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  }

  readonly handleKeyDown = (ev: KeyEventLike): void => {
    if (this.paused || !ev.code || this.isEditableTarget(ev.target)) return;
    if (
      this.preventDefault &&
      NAVIGATION_KEY_CODES.has(ev.code) &&
      this.keyToAction.has(ev.code)
    ) {
      ev.preventDefault?.();
    }
    this.pressedKeys.add(ev.code);
  };

  readonly handleKeyUp = (ev: KeyEventLike): void => {
    if (!ev.code) return;
    if (ev.code === "MetaLeft" || ev.code === "MetaRight") {
      // macOS browsers swallow keyup events while Command/Meta is held
      this.pressedKeys.clear();
      return;
    }
    this.pressedKeys.delete(ev.code);
  };

  readonly handlePointerDown = (ev: PointerEventLike): void => {
    if (this.paused) return;
    if (this.canvas !== null && ev.target !== this.canvas) return;
    if (
      this.pointer.activePointerId !== null &&
      ev.pointerId !== this.pointer.activePointerId
    ) {
      return;
    }
    this.pointer.down = true;
    this.pointer.x = ev.clientX ?? 0;
    this.pointer.y = ev.clientY ?? 0;
    this.pointer.button = ev.button ?? 0;
    this.pointer.activePointerId = ev.pointerId ?? null;
  };

  readonly handlePointerMove = (ev: PointerEventLike): void => {
    if (this.paused) return;
    if (
      this.pointer.down &&
      this.pointer.activePointerId !== null &&
      ev.pointerId !== undefined &&
      ev.pointerId !== this.pointer.activePointerId
    ) {
      return;
    }
    this.pointer.x = ev.clientX ?? this.pointer.x;
    this.pointer.y = ev.clientY ?? this.pointer.y;
  };

  readonly handlePointerUp = (ev: PointerEventLike): void => {
    if (
      this.pointer.activePointerId !== null &&
      ev.pointerId !== undefined &&
      ev.pointerId !== this.pointer.activePointerId
    ) {
      return;
    }
    this.pointer.down = false;
    this.pointer.button = -1;
    this.pointer.activePointerId = null;
  };

  readonly handleTouchStart = (ev: TouchEventLike): void => {
    if (this.paused) return;
    if (this.canvas !== null && ev.target !== this.canvas) return;
    if (this.canvas === null) {
      const list = ev.touches ?? ev.targetTouches;
      this.touchCount = list ? list.length : 1;
      return;
    }
    if (ev.targetTouches) {
      this.touchCount = ev.targetTouches.length;
    } else {
      this.touchCount = this.attachedCanvas === this.canvas && ev.touches ? ev.touches.length : 1;
    }
  };

  readonly handleTouchEnd = (ev: TouchEventLike): void => {
    if (this.paused) {
      this.touchCount = 0;
      return;
    }
    if (this.canvas === null) {
      const list = ev.touches ?? ev.targetTouches;
      this.touchCount = list ? list.length : 0;
      return;
    }
    if (ev.target !== undefined && ev.target !== this.canvas) return;
    if (ev.targetTouches) {
      this.touchCount = ev.targetTouches.length;
    } else {
      this.touchCount = 0;
    }
  };

  readonly handleBlur = (): void => {
    this.clear();
  };

  readonly handleVisibilityChange = (): void => {
    if (this.attachedDocument?.hidden) {
      this.clear();
    }
  };

  attach(
    targetWindow: EventSourceLike | undefined = typeof window !== "undefined" ? window : undefined,
    targetDocument: DocumentVisibilityLike | undefined = typeof document !== "undefined" ? document : undefined,
    targetCanvas: EventSourceLike | undefined =
      this.canvas && typeof (this.canvas as EventSourceLike).addEventListener === "function"
        ? (this.canvas as EventSourceLike)
        : undefined
  ): void {
    this.detach();
    if (targetWindow) {
      targetWindow.addEventListener("keydown", this.handleKeyDown);
      targetWindow.addEventListener("keyup", this.handleKeyUp);
      targetWindow.addEventListener("pointermove", this.handlePointerMove);
      targetWindow.addEventListener("pointerup", this.handlePointerUp);
      targetWindow.addEventListener("pointercancel", this.handlePointerUp);
      targetWindow.addEventListener("blur", this.handleBlur);
      this.attachedWindow = targetWindow;
    }
    if (targetDocument) {
      targetDocument.addEventListener("visibilitychange", this.handleVisibilityChange);
      this.attachedDocument = targetDocument;
    }
    const pointerTarget = targetCanvas ?? targetWindow;
    if (targetCanvas !== undefined) {
      this.canvas = targetCanvas ?? null;
    }
    if (pointerTarget) {
      this.attachCanvasListeners(pointerTarget);
    }
  }

  detach(): void {
    if (this.attachedWindow) {
      this.attachedWindow.removeEventListener("keydown", this.handleKeyDown);
      this.attachedWindow.removeEventListener("keyup", this.handleKeyUp);
      this.attachedWindow.removeEventListener("pointermove", this.handlePointerMove);
      this.attachedWindow.removeEventListener("pointerup", this.handlePointerUp);
      this.attachedWindow.removeEventListener("pointercancel", this.handlePointerUp);
      this.attachedWindow.removeEventListener("blur", this.handleBlur);
      this.attachedWindow = null;
    }
    if (this.attachedDocument) {
      this.attachedDocument.removeEventListener("visibilitychange", this.handleVisibilityChange);
      this.attachedDocument = null;
    }
    this.detachCanvasListeners();
    this.clear();
  }
}
