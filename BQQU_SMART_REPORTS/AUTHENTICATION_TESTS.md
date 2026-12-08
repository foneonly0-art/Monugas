# BQQU SMART — Authentication & Lockout Test Evidence

**Generated:** 2026-12-08T19:13:16Z

## 1. Progressive Lockout Schedule (`P1-05`)
| Consecutive Failed Attempts | Lockout Duration | Persistence Backing |
|---|---|---|
| 1 – 4 | 0 s (immediate retry) | `local_auth_lockout` / `localStorage` |
| 5 – 9 | 30 seconds | `local_auth_lockout` / `localStorage` |
| 10 – 14 | 120 seconds | `local_auth_lockout` / `localStorage` |
| 15+ | 300 seconds | `local_auth_lockout` / `localStorage` |

## 2. Executed Automated Tests (`src/tests/androidUpgradeVerification.test.ts`)
- **Simulated restart persistence**: Recorded 5 consecutive failed attempts, verified `lockedUntil > now` (~30s cooldown), cleared in-memory component state (simulating reload/restart), reloaded via `getDurableAuthLockout()`, verified cooldown remained enforced. — **PASS**
- **Escalation check**: Verified failed attempts 10 and 15 escalate cooldowns to 120s and 300s respectively. — **PASS**
- **Successful sign-in reset**: Verified `clearDurableAuthLockout()` resets failed attempts to `0` and clears `lockedUntil`. — **PASS**

## 3. Native Android / Device Tests
- Native SQLite `local_auth_lockout` round-trip after Android `am force-stop`: **BLOCKED** (no JDK/Android SDK/device in container).
- Hardware `AndroidKeyStore` unlock flow on physical device: **BLOCKED** (no Android device in container).
