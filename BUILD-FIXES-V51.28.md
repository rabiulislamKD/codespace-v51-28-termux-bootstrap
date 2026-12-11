# v51.28 build fixes in this source package

This ZIP is the extracted `CodeSpace-Android-v51.28-Bug-Scan-Phase29.zip` source with the on-device build fixes used to produce `Codespace-v51.28-Bug-Scan-Phase29-debug.apk`.

## Changes from the original ZIP

1. `local.properties` added for the installed Android SDK/NDK.
2. `gradle.properties`: ARM64 AAPT2 override enabled for on-device Gradle.
3. `app/build.gradle`:
   - Linux ARM64 NDK host detection added.
   - NDK discovery revision aligned with the installed NDK (`29.0.14206865`) so the PTY JNI library is compiled from `native-pty.cpp`.
   - `packageDebug` normalizes the Chaquopy-provided `libsqlite3_python.so` RUNPATH from `/usr/local/lib` to `$ORIGIN` after native merge/strip tasks and before APK packaging, so the v51.28 final APK native-ELF gate passes.
4. `app/src/main/termuxJniLibs/arm64-v8a/.gitkeep` added so Gradle's PTY artifact input directory exists in a fresh checkout.

Build outputs, Gradle caches, and the local toolchain symlink are intentionally excluded.

## Build result

- APK: `Codespace-v51.28-Bug-Scan-Phase29-debug.apk`
- Version: `3.19.1-android-v51.28` (`versionCode 31898`)
- Final APK native verification passed: 27 shared objects.
- PTY library rebuilt from source and ABI-verified.
