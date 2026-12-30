# ICF Fortnite+ Universal Control Spec

One-page reference for all **ICF Games** (Three.js + Godot). Keep core Fortnite muscle memory locked so every game feels instant in the first 5 seconds, and layer tactical/command depth through 3 non-cluttering expansion patterns.

Runtime primitives live in [`src/controlsSpec.ts`](../src/controlsSpec.ts) (`FORTNITE_PLUS_ACTIONS`, `pickRadialSlice`, `getRadialSliceCenterAngle`, `createTapHoldTracker`, `resolveSmartPing`, `createHintCounter`, `filterContextHints`).

---

## 1. Canonical Binding Table (`FORTNITE_PLUS_ACTIONS`)

### Core Muscle Memory

| Action ID | Label | Desktop | Gamepad | Touch |
| --- | --- | --- | --- | --- |
| `move` | Move | `WASD` | Left Stick | Left Virtual Stick |
| `look` | Look | `Mouse` | Right Stick | Right Look Drag |
| `fire` | Fire / Primary | `LMB` | `RT` | Fire Button |
| `aim` | Aim / Secondary | `RMB` | `LT` | ADS Button |
| `jump` | Jump / Vault | `Space` | `A / Cross` | Jump Button |
| `sprint` | Sprint | `Shift` | `L3` | Sprint Toggle / Outer Ring |
| `crouch` | Crouch / Slide | `C` (`Ctrl` native-only) | `B / Circle / R3` | Crouch Button |
| `reload` | Reload | `R` | `X / Square` | Reload Button |
| `interact` | Interact / Use | `E` | `X / Square (Hold)` | Context Interact Button |
| `hotbar` | Hotbar / Loadout | `1-5 / Wheel` | D-pad Left–Right (or LB cycle) | Hotbar Slot Tap |
| `map` | Tactical Map | `M` | `View / Touchpad` | Minimap Tap |
| `pause` | Pause / Menu | `Esc / P` | `Menu / Options` | Pause Button |

### Expanded Command Verbs

| Action ID | Gesture | Desktop | Gamepad | Touch |
| --- | --- | --- | --- | --- |
| `smartPing` | Tap (`< 220 ms`) | `MMB` (Tap) | `RB` (Tap) | `PING` (Tap) |
| `dangerPing` | Double-Tap (`<= 350 ms`) | `MMB` (Double-Tap) | `RB` (Double-Tap) | `PING` (Double-Tap) |
| `commandWheel` | Hold (`>= 220 ms`) + Drag | Hold `V` or `Q` / Hold `MMB` | Hold `RB` + Right Stick | `PING` (Hold + Drag) |
| `mapPing` | Chord | `M + Click` | Map Cursor + `A / Cross` | Map Tap |

---

## 2. Three Expansion Patterns

### Pattern A — Contextual Smart Ping (`createTapHoldTracker` + `resolveSmartPing`)
- One button (`MMB` / `RB` / touch `PING`) handles three tiers without extra keys:
  - **Tap (`< 220 ms`)**: fires **immediately** on release with zero `350 ms` wait (`outcome.kind === "tap"`). Raycast center reticle (`SmartPingHit`) and map via `resolveSmartPing(hit, false)`:
    - `enemy` -> `enemy`
    - `ally` -> `help`
    - `objective_friendly` -> `defend`
    - `objective_enemy` / `objective_neutral` -> `attack`
    - `ground` -> `move`
    - `sky` / `null` -> `null` (no accidental sky spam)
  - **Double-Tap (`<= 350 ms`)**: emits `outcome.kind === "double_tap"` so the caller escalates/replaces the active first-tap ping in-place with `resolveSmartPing(hit, true)` -> `danger` (if hit is valid non-sky).
  - **Hold (`>= 220 ms`)**: opens the Command Radial Wheel instead of firing a ping on press.

### Pattern B — Hold-for-Radial Wheel (`pickRadialSlice` + `getRadialSliceCenterAngle`)
- Slice `0` is **centered** at **12 o'clock** (`-Math.PI / 2` in screen space), spanning `[-π/N, +π/N)` around `-π/2`, and increases **clockwise**.
- Render slice icons at `getRadialSliceCenterAngle(i, N)` and highlight `pickRadialSlice(dx, dy, N, deadzonePx)`.
- Moving back into `deadzonePx` returns `-1` (cancel selection on release instead of misfiring).
- Confirm selection on button/touch release (`outcome.kind === "hold_release"`).

### Pattern C — State-Filtered HUD + Self-Fading Hints (`filterContextHints` + `createHintCounter`)
- Never dump all 16 bindings on screen at once.
- Pass context hints tagged with `states` (`"on_foot"`, `"in_vehicle"`, `"in_cover"`, `"scoped"`, `"dead"`, or `"*"`) into `filterContextHints(hints, activeState, 4)` (descending `priority`, capped at `4`).
- Wrap onboarding hints with `createHintCounter(storageKey, 3)` so prompts retire automatically after 3 confirmed uses and fail safely in private browsing / quota-full `localStorage`.

---

## 3. Godot & Three.js Implementation Checklist

- **Avoid `Ctrl+W` Browser Tab Closure:** Use `C` (`KeyC`) as the canonical web crouch binding — never default to `ControlLeft` in browsers, because `Ctrl+W` closes the tab on Windows/Linux (even under pointer lock). Reserve `Ctrl` for native Godot builds or fullscreen Keyboard Lock.
- **44 CSS px Touch Floor:** Every touch button (`FIRE`, `ADS`, `JUMP`, `PING`, etc.) must be `>= 44x44 CSS px` (`MIN_TOUCH_TARGET_PX`). Use `auditTouchTargets()` to verify control dimensions and intersections against protected HUD panels (note: `auditTouchTargets()` does not check control-to-control overlap).
- **Cancel & Blur Safety:** Handle `ev.canceled` (Godot `InputEventScreenTouch.canceled`), `touchcancel`, `pointercancel`, `blur`, and `visibilitychange` by calling `tracker.cancel()`, `InputController.clear()`, and `VirtualStickController.reset()` so wheels and sticks never get stuck.
- **Zero Mouse-Capture Juggle on Radial Wheel:** On desktop, do **not** call `document.exitPointerLock()` and `requestPointerLock()` when opening/closing the radial wheel (browsers throttle/deny re-lock and drop frames). Keep pointer lock active while the wheel is open, accumulate `movementX` / `movementY` into a clamped virtual `(dx, dy)` offset from wheel center, and pass `(dx, dy)` to `pickRadialSlice`.
- **Zero-String Numeric Wire IDs for Multiplayer:** Never transmit action or ping strings (`"danger"`, `"commandWheel"`) over hot multiplayer packets or RPCs. Map `SmartPingKind` and radial slice indices to `uint8` enum IDs at the network boundary (matching `worldMp.ts` binary framing).
