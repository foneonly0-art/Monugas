# BQQU SMART — Phase A Baseline Architecture

- **Frontend SPA**: React 19.0.1 + TypeScript 7.0.2 + Vite 8.3.0 (Rolldown) + Tailwind CSS 4.3.3 (~52,649 LOC across `src/`).
- **Bundled Android Host (Legacy)**: Expo ~52.0.0 / React Native 0.76.5 (`android-expo/App.tsx`, 1,056 LOC) loading standalone inlined `assets/webapp/index.html` (7.3 MB) over virtual base URL `https://bqqu.local`.
- **Legacy Server (Isolated)**: Express 4.21.2 (`server.ts`, `server/`) + `data/bqqu_smart.sqlite` (31.3 MB + WAL/SHM). Not needed for offline Android runtime.
- **Competing Persistence Layers Found in Baseline**:
  1. SQLite (`bqqu_smart.sqlite` via `expo-sqlite` `local_app_state` table + 45 relational tables)
  2. `AsyncStorage` (`@bqqu_smart/state`, `@bqqu_smart/state_lkg`, `@bqqu_smart/sync_queue_v2`)
  3. Filesystem JSON mirrors (`bqqu_state_mirror.json`, `bqqu_sync_queue_mirror.json`)
  4. WebView `localStorage` (`BQQU_SMART_STATE`, `BQQU_SMART_STATE_LKG`, `BQQU_SMART_VAULT_KEY_V1`)
  5. WebView `IndexedDB` (`bqqu_smart_offline_v2` via `src/lib/indexedDbRepository.ts`)
- **Cloud Dependencies Found**:
  - `@google/genai` listed in `package.json` dependencies (0 runtime imports found).
  - `src/lib/backendClient.ts` contains `fetch()` wrapper targeting optional loopback test servers / API v1.
  - Zero Firebase, Firestore, or remote Leaflet tile URLs in `src/`.
