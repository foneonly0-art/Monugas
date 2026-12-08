# BQQU SMART — Phase A Security Baseline

| Area | Baseline Finding | Severity | Source Evidence |
|---|---|---|---|
| Password hashing | PBKDF2-SHA-256, 100,000 iterations, 16-byte CSPRNG salt (`cryptoVault.ts:160-195`). Fail-closed Web Crypto. | Good | `src/lib/cryptoVault.ts` |
| Data-at-rest encryption | AES-GCM-256 vault encryption for M15 cases, M15 docs, HR staff (`cryptoVault.ts:212-270`), fail-closed. | Good | `src/lib/cryptoVault.ts` |
| Seeded DB M15 plaintext | `rec-m15-001` stored unsealed inside `bqqu_smart.sqlite` `local_app_state.primary` (`encryptedVaults: {}`). | High | `android-expo/assets/db/bqqu_smart.sqlite` |
| Auth lockout persistence | Failed attempt count (`failedAttempts`) and `cooldownUntil` stored ONLY in React `useState` — wiped on restart/reload! | High (P1-05) | `src/components/AuthGateScreen.tsx:102-103` |
| WebView origin validation | `normalized.startsWith('https://bqqu.local')` permits lookalike origin `https://bqqu.local.evil.com`! | High (P1-06) | `android-expo/App.tsx:48` |
| Audit search oracle | `GovernanceAndCommandCentre.tsx:3125` searches unredacted `a.summary` BEFORE checking `canReadConfidential()`! | High (P1-04) | `src/components/GovernanceAndCommandCentre.tsx:3122-3127` |
| Home alerts confidentiality | `HomeScreen.tsx:386-391` omits `canReadConfidential(currentUser, n.confidentiality)` check! | High (P1-04) | `src/components/HomeScreen.tsx:386-391` |
| Global search task filter | `GovernanceAndCommandCentre.tsx:457-461` searches `state.tasks` without filtering M15-linked confidential tasks. | Medium (P1-04) | `src/components/GovernanceAndCommandCentre.tsx:457-461` |
| Android `INTERNET` permission | Default Gradle dependencies merge `INTERNET`; must be explicitly stripped for strict airplane-mode offline guarantee. | Medium | `app/src/main/AndroidManifest.xml` |
