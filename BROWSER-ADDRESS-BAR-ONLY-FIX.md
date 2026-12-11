# CodeSpace Android v51.28 — browser address bar UI fix

## Root cause

The extra text shown during Google sign-in, for example:

`Sign in - Google Accounts · https://accounts.google.com/v3/signin/identifier?...`

was written into a dedicated visible paragraph, `#bInfo`, below the browser surface. In Android it comes from `MainActivity.updateBrowserUi()`:

```kotlin
if (i) i.textContent = ($t ? $t + ' · ' : '') + $u;
```

That same sink is also used by desktop/live/proxy/screenshot paths in `src-js/15-editor.js`. It is separate from the real address bar, `#bAddr`, which receives only the current URL. No OAuth, redirect, cookie, HTTPS, or WebView navigation code was responsible for the visual duplication.

## Exact changes

- Added `display:none!important` to the existing `#bInfo` rule in both:
  - `codespace-core-3.18.4/css/06-panels.css`
  - `app/src/main/assets/codespace-web/css/06-panels.css`
- Added `codespace-core-3.18.4/tests/browser-address-bar-only.test.js`, a source-level regression check that asserts:
  - `#bInfo` is hidden in both canonical and Android CSS;
  - `#bAddr`, Go, Back, Forward, Reload, secure icon, status and error elements remain;
  - loading status and error handlers remain visible/active;
  - native navigation, cookies and browser control bridges remain intact;
  - canonical and Android CSS/bundles remain synchronized.
- Updated stale test/verifier assertions and hash fixtures for this build environment:
  - Phase 14/15 pass/skip counts and unique bridge smoke temp directory;
  - Phase 18/19 device-owned endpoint regexes;
  - Phase 9 explicit NDK revision check;
  - Phase 26 UI hash fixture;
  - Kotlin harness verifiers skip only when `kotlinc` is absent.

No HTML, JS module, generated bundle, Kotlin WebView/OAuth/cookie code, dependency, Gradle version, or browser control was removed or redesigned.

## Verification performed

- JavaScript syntax checks: canonical bundle, Android bundle, `15-editor.js`, `09-browser-bridge.js` — passed.
- Deterministic bundle rebuild: desktop and Android bundles byte-identical.
- Focused browser tests: 22/22 passed.
- Full core suite (`node --test --test-concurrency=1 tests/*.test.js`): **982/982 passed**.
- Root source verifiers: 60/60 passed; two Kotlin behavioral harnesses explicitly skipped because `kotlinc` is not installed on this device (Gradle Kotlin compilation still covers the sources).
- Independent second review: PASS on URL-only-in-address-bar, no duplicate UI, preserved controls/status/errors, untouched WebView/OAuth/cookie/navigation code, and no unrelated removals.

## Build verification

`:app:assembleDebug` completed successfully on-device.

- APK: `Codespace-v51.28-Browser-Address-Bar-Fix-debug.apk`
- Variant: debug
- Version: `3.19.1-android-v51.28` (`versionCode 31898`)
- Package: `com.codespace.android`
- Size: ~70 MB
- SHA-256: `7e232816653bd5fefe6d3fc1e9e8aa580a31d15ec74a7dff72461de6c25e0e5c`
- PTY JNI library rebuilt from `native-pty.cpp` and ABI-verified; APK hash matches the built artifact.
- Final APK native verification passed for 27 shared objects; Chaquopy RUNPATH normalized to `$ORIGIN`.
- APK contains the hidden `#bInfo` CSS rule.

Build-host note: `prepareNodeMobileRuntime` no longer declares the already-verified extracted Node runtime files as task outputs, because Gradle deleted them before a re-run and forced a fresh 113 MB download. The task still validates the pinned archive marker before reuse.

## Physical-device scope

No physical-device Google sign-in/callback test was performed. Static source checks and a successful APK build do not prove live provider behavior on a device.
