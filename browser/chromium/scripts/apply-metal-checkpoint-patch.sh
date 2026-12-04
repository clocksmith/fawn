#!/usr/bin/env bash
# Stage the native Metal checkpoint adoption code after the Doe runtime patch.
set -euo pipefail

lane="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
check_only=false
with_wire=false
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --check) check_only=true; shift ;;
    --browser-wire) with_wire=true; shift ;;
    *) break ;;
  esac
done
if [[ "$#" -ne 1 ]]; then
  echo "usage: $0 [--check] [--browser-wire] CHROMIUM_SOURCE" >&2
  exit 2
fi

dawn="$1/third_party/dawn"
expected="758e5e6a974e8ca8039b1d7b209646dabccbcb7f"
actual="$(git -C "$dawn" rev-parse HEAD)"
if [[ "$actual" != "$expected" ]]; then
  echo "Dawn source revision mismatch: expected $expected, received $actual" >&2
  exit 1
fi

roots=("$dawn")
patches=("$lane/patches/dawn-fawn-metal-adoption.patch")
pending=()
if "$with_wire"; then
  chromium_pin="4a6fb38567da21dc86f8ba468ac0ca9002f4f606"
  chromium_actual="$(git -C "$1" rev-parse HEAD)"
  if [[ "$chromium_actual" != "$chromium_pin" ]]; then
    echo "Chromium source revision mismatch: expected $chromium_pin, received $chromium_actual" >&2
    exit 1
  fi
  roots+=("$dawn" "$1")
  patches+=("$lane/patches/dawn-fawn-texture-checkpoint.patch"
            "$lane/patches/chromium-fawn-texture-checkpoint.patch")
fi
original="$lane/../../runtime/c/native/include/doe_native_snapshot.h"
header="$dawn/src/dawn/native/webgpu/FawnMetalSnapshotABI.h"
stage="$(mktemp -d "${TMPDIR:-/tmp}/fawn-snapshot-header.XXXXXX")"
trap 'rm -f "$stage/FawnMetalSnapshotABI.h"; rmdir "$stage"' EXIT
# Doe's header includes its shared export macro; inside Dawn that header is the
# copy apply-runtime-patches.sh stages, so the runtime patches must be applied first.
staged_extension="$dawn/src/dawn/native/webgpu/doe/doe_native_extension.h"
if [[ ! -f "$staged_extension" ]]; then
  echo "Apply the runtime patches first; missing staged Doe header: $staged_extension" >&2
  exit 1
fi
sed -e 's/^#include "webgpu.h"$/#include "dawn\/webgpu.h"/' \
    -e 's/^#include "doe_native_extension.h"$/#include "src\/dawn\/native\/webgpu\/doe\/doe_native_extension.h"/' \
    "$original" > "$stage/FawnMetalSnapshotABI.h"
if [[ -e "$header" || -L "$header" ]]; then
  if [[ -L "$header" ]] || ! cmp -s "$stage/FawnMetalSnapshotABI.h" "$header"; then
    echo "Refusing to overwrite a different checkpoint ABI header: $header" >&2
    exit 1
  fi
fi

for index in "${!patches[@]}"; do
  if ! git -C "${roots[index]}" apply --reverse --check "${patches[index]}" 2>/dev/null; then
    git -C "${roots[index]}" apply --check "${patches[index]}"
    pending+=("$index")
  fi
done
if "$check_only"; then
  echo "Metal checkpoint changes match the pinned sources or can be applied cleanly"
  exit 0
fi
for index in "${pending[@]}"; do
  git -C "${roots[index]}" apply "${patches[index]}"
done
if [[ ! -e "$header" ]]; then
  cp "$stage/FawnMetalSnapshotABI.h" "$header"
fi
