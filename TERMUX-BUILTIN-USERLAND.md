# Built-in Termux-style userland

## Design

This APK can install a Termux-style Linux userland into:

```text
/data/data/com.codespace.android/files/usr
```

The bootstrap must be built with `TERMUX_APP__PACKAGE_NAME=com.codespace.android`.
Do not patch the official `com.termux` bootstrap: its binaries hardcode the old prefix.

`AndroidTermuxUserland.kt` owns:

- prefix/home/shell resolution;
- `isInstalled()`;
- `environment()`;
- atomic staged installation into `files/usr-staging` -> `files/usr`;
- HTTPS-only download with at most five redirects and a 600 MB cap;
- mandatory SHA-256 verification;
- zip-slip and symlink validation;
- executable marking only for `bin/`, `libexec*`, `lib/apt/apt-helper`, `lib/apt/methods`;
- `status()` JSON.

No default bootstrap URL is hardcoded. If a bootstrap is not bundled in
`assets/codespace-runtime/termux/`, callers must supply both `url` and `sha256`.
Nothing is installed without a matching SHA-256.

`targetSdk` is 28 so Android permits direct `execve()` of extracted app-private
executables. The existing bundled Bash still uses `/system/bin/linker64` through
`native-pty.cpp`. Termux/userland binaries under `/files/usr/bin/` are executed
directly.

## Routes

- `/termux/status` — returns installed/installing/prefix/home/shell.
- `/termux/install` — body: `{ "url": "https://…", "sha256": "64 hex chars" }`.
  Requires native approval. Leave fields empty only when a verified asset is bundled.

Shell ids:

- `termux`
- `userland`

Both resolve to `<prefix>/bin/bash` and use the userland environment.

## Bootstrap build

Use `.github/workflows/termux-bootstrap.yml` with GitHub Actions:

1. Check out `termux/termux-packages`.
2. Set `TERMUX_APP__PACKAGE_NAME=com.codespace.android` (or the older
   `TERMUX_APP_PACKAGE` variable) in `scripts/properties.sh`.
3. Run `scripts/setup-termux-environment.sh`.
4. Build: apt, bash, coreutils, dash, diffutils, findutils, gawk, grep, gzip,
   less, procps, psmisc, sed, tar, termux-exec, termux-keyring,
   termux-licenses, termux-tools, util-linux, dpkg, ed, debianutils, git,
   curl, openssh, nano.
5. Build an apt repository from the resulting `.deb` files.
6. Run `scripts/generate-bootstraps.sh --architectures aarch64 --repository <repo>`.
7. Verify `SYMLINKS.txt` and `bin/bash` exist, and that `strings` finds no
   `com.termux` path in binaries/libraries.
8. Upload `bootstrap-aarch64.zip` and its SHA-256.

If the APK size remains reasonable, place both files in:

```text
app/src/main/assets/codespace-runtime/termux/
```

If not, publish the zip on a stable HTTPS release URL and pass `url` plus
`sha256` to `/termux/install`. Never leave a placeholder URL.

## Current workspace status

The Android-side integration compiles, but this workspace does **not** contain
`termux-packages`, Docker, proot, or a Linux package-build container. Therefore
the bootstrap zip was **not built here** and is **not bundled** in the APK built
from this workspace. `/termux/install` currently requires a real pinned HTTPS
URL and SHA-256 supplied by the caller.

The GitHub Actions workflow is provided for reproducing the bootstrap build.
It has not been executed here.

## Limits

- arm64-v8a only.
- Sideload only; no Play Store submission.
- No TLS or checksum bypass.
- External Termux `RUN_COMMAND` integration remains optional and untouched.
- `apt`/`pkg` behavior depends on the generated bootstrap's apt repo metadata.
  If the repo is absent or unreachable, apt should return a readable error;
  it must not be treated as a successful install.

## Device checklist (not verified in this build environment)

On an arm64 device/emulator with no Termux installed:

1. Install the debug APK.
2. Call `/termux/status` — expect `installed=false`.
3. Call `/termux/install` with the pinned URL and SHA-256 — expect `installed=true`.
4. Restart the app and call `/termux/status` again — expect `installed=true`.
5. Open terminal with shell `termux`:
   - `bash --version`
   - `git --version`
   - `curl --version`
   - `echo $PREFIX`
   - `which bash`
   - `apt --version`
6. Run `/run` with shell `termux` and command `uname -a && echo $HOME`.
7. Ask the AI agent to run the same command with `shell:"termux"`.
