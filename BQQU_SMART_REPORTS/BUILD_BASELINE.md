# BQQU SMART — Phase A Build & Test Baseline

## Available Environment
- OS: Linux container (`504G` free disk)
- Node.js: `v22.23.5`, npm: `10.9.9`, Python: `3.x`, `unzip`, `curl`, `git`
- Local shell JDK/Android SDK: Not present on container PATH; Android Gradle compilation (`compileSdk 36`, AGP `9.1.1`, Kotlin `2.4.21`) executes via the AI Studio Android build service (`compile_applet`).

## Baseline Command Results (Unmodified Archive)
| Check | Command | Exit Code | Result / Exact Error |
|---|---|---:|---|
| Strict lockfile install | `npm ci` | `1` (FAIL) | `ERESOLVE`: `vite@8.4.1` `peerOptional esbuild@"^0.27.0 \|\| ^0.28.0"` conflicts with `dev esbuild@"^0.25.0"` (`0.25.12`) |
| Legacy peer install | `npm ci --legacy-peer-deps` | `0` (PASS) | Added 303 packages in 22s |
| TypeScript check | `npm run lint` (`tsc --noEmit`) | `0` (PASS) | 0 type errors |
| Production Vite build | `npm run build` (`vite build`) | `1` (FAIL) | `[vite]: Rolldown failed to resolve import "react-is" from ".../node_modules/recharts/es6/util/ReactUtils.js"` |
| Automated Vitest suite | `npx vitest run` | `1` (FAIL) | **5 failed test files \| 9 passed (14)**; **104 passed tests**; all 5 file failures caused by `Error: Cannot find module 'react-is'` (`phase4PlanningConsolidation`, `phase6ReportingConsolidation`, `phase8UxAndIntegration`, `securityP0`, `uiAndNavigation`) |
