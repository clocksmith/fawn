#!/usr/bin/env bash
# Stage the native Metal checkpoint adoption code after the Doe runtime patch.
set -euo pipefail

lane="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
check_only=false
if [[ "${1:-}" == "--check" ]]; then
  check_only=true
  shift
fi
if [[ "$#" -ne 1 ]]; then
  echo "usage: $0 [--check] CHROMIUM_SOURCE" >&2
  exit 2
fi

dawn="$1/third_party/dawn"
expected="758e5e6a974e8ca8039b1d7b209646dabccbcb7f"
actual="$(git -C "$dawn" rev-parse HEAD)"
if [[ "$actual" != "$expected" ]]; then
  echo "Dawn source revision mismatch: expected $expected, received $actual" >&2
  exit 1
fi

patch="$lane/patches/dawn-fawn-metal-adoption.patch"
original="$lane/../../runtime/c/native/include/doe_native_snapshot.h"
header="$dawn/src/dawn/native/webgpu/FawnMetalSnapshotABI.h"
stage="$(mktemp -d "${TMPDIR:-/tmp}/fawn-snapshot-header.XXXXXX")"
trap 'rm -f "$stage/FawnMetalSnapshotABI.h"; rmdir "$stage"' EXIT
sed 's/^#include "webgpu.h"$/#include "dawn\/webgpu.h"/' "$original" > "$stage/FawnMetalSnapshotABI.h"
if [[ -e "$header" || -L "$header" ]]; then
  if [[ -L "$header" ]] || ! cmp -s "$stage/FawnMetalSnapshotABI.h" "$header"; then
    echo "Refusing to overwrite a different checkpoint ABI header: $header" >&2
    exit 1
  fi
fi

if git -C "$dawn" apply --reverse --check "$patch" 2>/dev/null; then
  pending=false
else
  git -C "$dawn" apply --check "$patch"
  pending=true
fi
if "$check_only"; then
  echo "Texture adoption sources match pinned Dawn or can be applied cleanly"
  exit 0
fi
if "$pending"; then
  git -C "$dawn" apply "$patch"
fi
if [[ ! -e "$header" ]]; then
  cp "$stage/FawnMetalSnapshotABI.h" "$header"
fi
