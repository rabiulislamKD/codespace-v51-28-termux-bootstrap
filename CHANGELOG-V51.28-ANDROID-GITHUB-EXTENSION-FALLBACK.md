# CodeSpace v51.28 — Android GitHub Extension Fallback

## Added
- Android extension installation now has a guarded GitHub fallback when the exact publisher/extension ID and version cannot be obtained from Open VSX.
- The fallback requires an explicit public `https://github.com/OWNER/REPOSITORY` URL supplied by the AI workflow after it identifies the official upstream repository. It does not guess repositories or silently choose forks.
- A GitHub Release `.vsix` is accepted only when GitHub's Release API provides a SHA-256 `digest` and the downloaded bytes match both the advertised size and digest.
- If a compatible Release VSIX is not usable, the manager may inspect a source ZIP pinned to the full commit SHA resolved from the selected release tag. It requires a root `package.json` and a compatible, prebuilt `browser` entry. It does not run build, install, or lifecycle scripts.
- Search results and installation records preserve source, repository, tag, commit, package digest, integrity scope, and signature-verification status.
- Search and installation require separate Android confirmations. Installation approval displays the exact candidate SHA-256. The manager re-hashes it before showing the prompt and re-hashes again after approval before extracting.

## Security and compatibility
- GitHub requests use the current supported REST API version (`2026-03-10`), are restricted to a fixed HTTPS host allowlist, validate public DNS answers and pin TCP connections to those answers, revalidate redirects, and bound response sizes.
- Both package formats use archive path, duplicate-entry, file-count, expansion-size, per-entry-size, and compression-ratio checks. The package identity, exact version, VS Code engine range, contribution points, and Android Web Extension Host entry point are inspected before and after extraction.
- Source snapshots are **not** represented as publisher-signed or externally checksum-verified. Their `SHA-256` protects only the local cached bytes; provenance is a TLS-fetched GitHub release tag resolved to a full commit SHA.
- Node-only, native, desktop-only, dependent, or unsupported extension packages remain excluded. Extension code is not executed during installation; activation and command execution remain separately approved.

## Version
- Android `versionCode`: `31898`
- Android `versionName`: `3.19.1-android-v51.28`
