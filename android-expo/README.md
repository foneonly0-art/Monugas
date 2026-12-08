# BQQU Smart — Expo React Native Android Container

This directory contains the offline Android container wrapping the BQQU Smart standalone web application in a `react-native-webview` host.

## Implemented Native Capabilities (`App.tsx`)

1. **Offline Standalone WebView Bundle (`assets/webapp/index.html`)**:
   - Generated from the root Vite build (`npm run build`) via `node android-expo/scripts/bundle-webapp.mjs`.
   - Inlines JS, Tailwind CSS, Leaflet CSS, and `@fontsource` WOFF2 fonts cleanly with zero external CDN dependencies.
2. **Dual-Layer Authoritative Persistence (`@react-native-async-storage/async-storage` + `expo-file-system`)**:
   - Reads `@bqqu_smart/state`, `@bqqu_smart/state_lkg`, and `${FileSystem.documentDirectory}bqqu_state_mirror.json` **before** mounting `<WebView>`, selecting the highest valid `saveRevision`.
   - Pre-injects validated native state JSON into WebView `localStorage['BQQU_SMART_STATE']` via `injectedJavaScriptBeforeContentLoaded` before HTML initialization (without clobbering newer unsynced WebView revisions).
   - Processes serialized `"persist"` (and legacy `BQQU_SAVE_STATE`) messages sequentially, validating JSON, enforcing monotonic revision ordering, and persisting atomically to both `bqqu_state_mirror.json` and `AsyncStorage.multiSet` before emitting `BQQU_SAVE_ACK`.
   - Survives WebView cache clearance and avoids Android SQLite `CursorWindow` limits via the FileSystem mirror fallback.
3. **Android Keystore Master Key (`expo-secure-store`)**:
   - Stores `bqqu_smart_vault_master_key_v1` and key epoch inside Android Keystore via `expo-secure-store` and injects the key into WebView RAM only (never persisted inside `AsyncStorage` or `BQQU_SMART_STATE`).
   - Handles `BQQU_KEYSTORE_ROTATE` during master key rotation.
4. **App-Private Binary Attachments (`expo-file-system`)**:
   - Handles `BQQU_SAVE_ATTACHMENT`, `BQQU_LOAD_ATTACHMENT`, `BQQU_DELETE_ATTACHMENT`, and `BQQU_CLEANUP_ORPHAN_ATTACHMENTS` under `${FileSystem.documentDirectory}bqqu_attachments/`.
5. **Android Hardware Back Button, Backup Picker, Share & Print**:
   - `BackHandler` navigates WebView history cleanly.
   - `BQQU_PICK_BACKUP_JSON` opens native `expo-document-picker` to reliably select `.json` backups on Android.
   - `BQQU_SHARE_FILE` delegates to `expo-sharing` and surfaces errors if sharing fails.
   - `BQQU_PRINT_HTML` delegates to `expo-print`.

## Building an Installable APK / AAB (Requires Android SDK / Gradle or EAS)

> **Environment Note**: Java, `adb`, Gradle, and the Android SDK are not installed inside the web build sandbox, so `.apk` / `.aab` compilation must be run on a workstation with Android Studio / JDK 17 or via Expo EAS Build.

```bash
# 1. From repository root: build web app & bundle standalone offline WebView HTML
npm run build
node android-expo/scripts/bundle-webapp.mjs

# 2. Install Expo dependencies & build Android APK
cd android-expo
npm install
npx expo prebuild --platform android
cd android && ./gradlew assembleRelease
# Output APK: android/app/build/outputs/apk/release/app-release.apk
```

## On-Device Airplane-Mode Verification Checklist

1. Install `app-release.apk` on Android device (`adb install android/app/build/outputs/apk/release/app-release.apk`).
2. Enable **Airplane Mode** (Wi-Fi off, Mobile Data off).
3. Launch **BQQU Smart**: verify HomeScreen, Leaflet Oromia Map, M01–M15, M14, Documents, and Storage render cleanly offline.
4. Create an M01 record and confirm **Storage & Backup** shows `Connected · Rev X (ACK X · Pending 0)`.
5. Force-close the app, reopen while still in Airplane Mode, and confirm the created record persists from `@bqqu_smart/state`.
