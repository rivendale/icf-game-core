# `@icf/game-core` (v0.2.0)

Lean shared runtime primitives, mobile/audio/MP utilities, headless QA CLI, and starter scaffolder for ICF Games on **Three.js `0.188.0`** (WebGPU-first with WebGL2 fallback) and **2D Canvas**.

## Runtime Modules (`src/`)

- `input.ts` — `InputController`: canvas-gated pointer/touch, auto-clear on `blur`/`visibilitychange`/pause, swap-safe `remapKey`.
- `renderer.ts` — `AdaptiveDprController` (60 Hz / 16.67 ms hysteresis), `DisposeRegistry`, `FrameClock` (`<= 1/90` s substep, Three r188 `Timer` support), `createRendererConfig`.
- `audio.ts` — `StudioAudioEngine`: first-gesture unlock, master `DynamicsCompressorNode` limiter, 4 buses (`action`, `ui`, `ambience`, `music`), `duckMusic()`, jittered playback with `onended` cleanup.
- `toon.ts` — `FiveHexPalette`, `createInkOutlineMesh` (`BackSide` hull), `createSteppedGradientMap` (`NearestFilter`, no mipmaps).
- `portalShell.ts` — `createLegalLinks` (COPPA-safe), dev-only `?tune=1` `TuneRegistry`, `registerPoseHook` (fails closed unless `isProd === false`).
- `mobile.ts` — `VirtualStickController` (deadzone + circular clamp + single-pointer lock), `isCoarsePointer`, `auditTouchTargets` (`>= 44px` floor + HUD non-overlap check).
- `save.ts` — `createVersionedSaveStore` (schema migration + quota/private-mode safe `localStorage`), `updateBestRecord`.
- `sfx.ts` — `playProceduralTone`, `playProceduralChime`, `distanceAttenuatedGain`, `isSoftwareRendererHint` (SwiftShader/llvmpipe guard).
- `worldMp.ts` — `encodeWorldSnapshot`/`decodeWorldSnapshot` (15B header + 28B player frames), `normalizeRoomCode`/`generateRoomCode`, `parseJoinRoomFromSearch`, `buildWorldRelayWsUrl`, `computeReconnectDelayMs`.
- `controlsSpec.ts` — `FORTNITE_PLUS_ACTIONS`, `pickRadialSlice`, `getRadialSliceCenterAngle`, `createTapHoldTracker`, `resolveSmartPing`, `createHintCounter`, `filterContextHints` (see [docs/CONTROLS-SPEC.md](docs/CONTROLS-SPEC.md)).

## CLI Tools (`bin/`)

- `icf-sync <target-repo-dir> [--ts-ext]` — Syncs zero-sibling-dependency core modules into `<target-repo>/src/core/icf/` so GitHub Actions CI never breaks on local `file:` paths.
- `create-icf-game <target-dir> [--name slug] [--title Title] [--mode 3d|2d]` — Scaffolds a Vite + TypeScript + `@icf/game-core` + SHA-pinned CI + manifest/legal starter repository in seconds.
- `icf-qa (--url <url> | --dist <dir>) [--canvas] [--touch-selector <css>] [--hud-selector <css>] [--min-font-selector <css>] [--assert-no-qa-leak <dist>]` — Bounded headless Chromium Playwright verifier across `1280×800`, `390×844`, `360×640`, and `800×360` landscape viewports.

> **Production stripping note:** Always wrap `registerPoseHook` and dev-only `TuneRegistry` call sites in `if (import.meta.env.DEV) { ... }` so Vite dead-code eliminates them from production bundles, and assert with `icf-qa --assert-no-qa-leak dist/`.

## Verification

```bash
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/vitest run
./node_modules/.bin/vite build
```
