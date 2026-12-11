#!/usr/bin/env bash
# Reproducible build of the bundled AntiGem OpenCode bridge for Android ARM64.
# Pinned upstream: Santoshkurmi/antigem @ 3cd7110bc25ecb3e7479f7f17800de6fc9cf0eed
# Go: 1.26.5 linux/arm64 (minimum required by agy_ide_bridge/go.mod; pinned until a rebuilt bridge is validated)
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="${TMPDIR:-/tmp}/codespace-antigem-build"
UPSTREAM_COMMIT='3cd7110bc25ecb3e7479f7f17800de6fc9cf0eed'
UPSTREAM_TARBALL_SHA256='a7b4ad8baf6b7f31d271e6f83c9e7dab7e5873a7b42155ad665936d63f349985'
GO_TARBALL_SHA256='fe4789e92b1f33358680864bbe8704289e7bb5fc207d80623c308935bd696d49'
EXPECTED_BINARY_SHA256='1729db4afb39247c9d37010bba5df7398d183c092b4bd7d09036ba24f1ed9014'

mkdir -p "$WORK"
cd "$WORK"

if [ ! -f "antigem-${UPSTREAM_COMMIT}.tar.gz" ]; then
  curl -L --fail --silent --show-error \
    "https://github.com/Santoshkurmi/antigem/archive/${UPSTREAM_COMMIT}.tar.gz" \
    -o "antigem-${UPSTREAM_COMMIT}.tar.gz"
fi
echo "$UPSTREAM_TARBALL_SHA256  antigem-${UPSTREAM_COMMIT}.tar.gz" | sha256sum -c -
rm -rf "antigem-${UPSTREAM_COMMIT}"
tar -xzf "antigem-${UPSTREAM_COMMIT}.tar.gz"
UPSTREAM="$WORK/antigem-${UPSTREAM_COMMIT}"

if [ ! -f go1.26.5.linux-arm64.tar.gz ]; then
  curl -L --fail --silent --show-error \
    'https://go.dev/dl/go1.26.5.linux-arm64.tar.gz' -o go1.26.5.linux-arm64.tar.gz
fi
echo "$GO_TARBALL_SHA256  go1.26.5.linux-arm64.tar.gz" | sha256sum -c -
rm -rf go1.26.5
mkdir -p go1.26.5
tar -xzf go1.26.5.linux-arm64.tar.gz -C go1.26.5 --strip-components=1

# Android's seccomp filter rejects faccessat2(2). Patch only the reviewed
# syscall.Faccessat instruction in Go host tools. Do not silently skip this
# workaround when llvm-nm is missing or the toolchain instruction layout changes.
NM="${LLVM_NM:-$(command -v llvm-nm 2>/dev/null || true)}"
NM="$(command -v "$NM" 2>/dev/null || true)"
[ -n "$NM" ] && [ -x "$NM" ] || {
  echo 'llvm-nm is required (set LLVM_NM to its executable path).' >&2
  exit 2
}
PATCHER="$PROJECT_ROOT/scripts/patch-go-faccessat2.js"
node "$PATCHER" "$WORK/go1.26.5/bin/go" "$NM" required
for f in "$WORK"/go1.26.5/pkg/tool/linux_arm64/*; do
  [ -f "$f" ] || continue
  node "$PATCHER" "$f" "$NM" optional
done

# Build a local file proxy: this Android shell has no writable /etc/resolv.conf,
# but curl resolves DNS through the platform resolver.
PROXY="$WORK/goproxy"
MODCACHE="$WORK/gomodcache"
rm -rf "$PROXY" "$MODCACHE"
mkdir -p "$PROXY" "$MODCACHE"
cd "$UPSTREAM/agy_ide_bridge"
awk '{print $1" "$2}' go.sum | grep -v '/go.mod$' | sort -u | while read -r mod ver; do
  esc="$(printf '%s' "$mod" | sed 's/\([A-Z]\)/!\L\1/g')"
  dir="$PROXY/$esc/@v"
  mkdir -p "$dir"
  for ext in info mod zip; do
    [ -f "$dir/$ver.$ext" ] || curl -L --fail --silent --show-error \
      "https://proxy.golang.org/$esc/@v/$ver.$ext" -o "$dir/$ver.$ext"
  done
done

cp "$UPSTREAM/version.json" "$UPSTREAM/agy_ide_bridge/pkg/buildinfo/version.json"
OUT="$PROJECT_ROOT/app/src/main/assets/antigem-opencode/libcodespace_opencode_bridge.so"
mkdir -p "$(dirname "$OUT")"
env -i HOME="${HOME:-$PROJECT_ROOT}" TMPDIR="$WORK" \
  GOROOT="$WORK/go1.26.5" GOPATH="$WORK/gopath" GOMODCACHE="$MODCACHE" GOCACHE="$WORK/gocache" \
  PATH=/bin CGO_ENABLED=0 GOOS=android GOARCH=arm64 \
  GOPROXY="file://$PROXY" GOSUMDB=off \
  "$WORK/go1.26.5/bin/go" build -trimpath -ldflags='-s -w' -o "$OUT" .

echo "$EXPECTED_BINARY_SHA256  $OUT" | sha256sum -c -
echo "Built and verified $OUT"
