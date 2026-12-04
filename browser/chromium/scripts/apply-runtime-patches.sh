#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PATCH_DIR="${SCRIPT_DIR}/../patches"
CHROMIUM_REVISION="4a6fb38567da21dc86f8ba468ac0ca9002f4f606"
DAWN_REVISION="758e5e6a974e8ca8039b1d7b209646dabccbcb7f"
check_only=false
if [[ "${1:-}" == "--check" ]]; then
  check_only=true
  shift
fi
if [[ "$#" -gt 1 ]]; then
  echo "usage: $0 [--check] [chromium-source-root]" >&2
  exit 2
fi
source_root="${1:-${SCRIPT_DIR}/../src}"
roots=("${source_root}" "${source_root}/third_party/dawn")
revisions=("${CHROMIUM_REVISION}" "${DAWN_REVISION}")
patches=("${PATCH_DIR}/chromium-doe-runtime.patch" "${PATCH_DIR}/dawn-doe-runtime.patch")
# The process-lifetime witness for reviewed input uses a Linux pipe.
if [[ "$(uname -s)" == "Linux" ]]; then
  roots+=("${source_root}")
  revisions+=("${CHROMIUM_REVISION}")
  patches+=("${PATCH_DIR}/chromium-reviewed-input.patch")
fi
pending=()

# Check both repositories before changing either; preserve unrelated local work.
for index in "${!patches[@]}"; do
  actual="$(git -C "${roots[index]}" rev-parse HEAD)"
  if [[ "${actual}" != "${revisions[index]}" ]]; then
    echo "source revision mismatch: ${roots[index]}: expected ${revisions[index]}, received ${actual}" >&2
    exit 1
  fi
  if git -C "${roots[index]}" apply --reverse --check "${patches[index]}" 2>/dev/null; then
    echo "already applied: ${patches[index]}"
  elif git -C "${roots[index]}" apply --check "${patches[index]}"; then
    pending+=("${index}")
    echo "ready to apply: ${patches[index]}"
  else
    echo "patch conflicts with checkout: ${patches[index]}" >&2
    exit 1
  fi
done

# Doe's WebGPU header may be ahead of the one Dawn pins, never behind it. Dawn
# compiles Doe's own extension headers (staged, not copied into the patch) and the
# WebGPU ABI manifest restricted to names Dawn declares; at load it compares them
# with the provider's (doeNativeWebGPUAbiManifest) before calling any wgpu* proc.
native="${SCRIPT_DIR}/../../../runtime/c/native"
generator="${native}/tools/gen_webgpu_abi_manifest.py"
dawn_upstream_header="${roots[1]}/third_party/webgpu-headers/src/webgpu.h"
python3 "${generator}" --require-not-behind "${dawn_upstream_header}"
staged="$(mktemp -d)"
trap 'rm -rf "${staged}"' EXIT
python3 "${generator}" --host-header "${dawn_upstream_header}" \
  --output "${staged}/doe_native_webgpu_abi_manifest.h"
for header in doe_native_extension.h doe_native_pipeline_cache.h doe_native_webgpu_abi.h \
    doe_native_webgpu_abi_measure.h; do
  cp "${native}/include/${header}" "${staged}/${header}"
done
staging="${roots[1]}/src/dawn/native/webgpu/doe"
for file in "${staged}"/*; do
  target="${staging}/$(basename "${file}")"
  if [[ -L "${target}" ]] || { [[ -e "${target}" ]] && ! cmp -s "${file}" "${target}"; }; then
    echo "staged Doe header differs from this checkout; remove it to restage: ${target}" >&2
    exit 1
  fi
done

if [[ "${check_only}" == true ]]; then
  exit 0
fi
for index in "${pending[@]}"; do
  git -C "${roots[index]}" apply "${patches[index]}"
  echo "applied: ${patches[index]}"
done
mkdir -p "${staging}"
cp "${staged}"/* "${staging}/"
echo "staged Doe headers: ${staging}"
