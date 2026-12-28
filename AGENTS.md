# AGENTS.md — `@icf/game-core`

Canonical estate rules live in `overseer/bin/rulebook` and `/home/nick/projects/overseer/AGENTS.md`.

## Key Boundaries
- Public repository (`rivendale/icf-game-core`). Never commit secrets, client data, `~/projects/pw/`, or family likenesses.
- Work via branch + PR with independent review (`claude-reviewer` + `codex`) and `overseer/bin/pr-gate` → `overseer/bin/pr-merge`.
- Wrap builds in `timeout -k 5 180s` and Playwright runs in `systemd-run --user --scope -p MemoryHigh=3G -p MemoryMax=4G -p MemorySwapMax=512M timeout -k 5 120s`.
- Never ship `window.__qa*` / `window.__GAME__` debug hooks in production (`registerPoseHook` fails closed unless `isProd === false`).
