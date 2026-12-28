# AGENTS.md — `@icf/game-core`

Standard ICF Games library repository (`Three.js 0.188.0` WebGPU/WebGL2 + TypeScript + Vite).
- Work via branch + PR with independent second-vendor review and green CI before merge.
- Never commit secrets, private estate data, or `window.__qa*` / `window.__GAME__` hooks in production consumer bundles (`registerPoseHook` fails closed unless `isProd === false`).
