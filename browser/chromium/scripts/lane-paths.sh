#!/usr/bin/env bash
set -euo pipefail

FAWN_LANE_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FAWN_CHROMIUM_LANE_DIR="${FAWN_CHROMIUM_LANE_DIR:-${FAWN_LANE_SCRIPT_DIR}/..}"

if [[ ! -d "${FAWN_CHROMIUM_LANE_DIR}" ]]; then
  echo "missing lane directory: ${FAWN_CHROMIUM_LANE_DIR}" >&2
  exit 1
fi

FAWN_CHROMIUM_LANE_DIR="$(cd "${FAWN_CHROMIUM_LANE_DIR}" && pwd)"
FAWN_REPO_ROOT="$(cd "${FAWN_CHROMIUM_LANE_DIR}/../.." && pwd)"

fawn_host_os() {
  uname -s | tr '[:upper:]' '[:lower:]'
}

fawn_doe_lib_extension() {
  local os_name
  os_name="$(fawn_host_os)"
  case "${os_name}" in
    darwin*) echo "dylib" ;;
    msys*|mingw*|cygwin*|windows*) echo "dll" ;;
    *) echo "so" ;;
  esac
}

fawn_c_stage_root() {
  if [[ -n "${DOE_C_STAGE:-}" ]]; then
    printf '%s\n' "${DOE_C_STAGE}"
  else
    printf '%s/.cache/doe-c-packages/%s\n' "${FAWN_REPO_ROOT}" "$(git -C "${FAWN_REPO_ROOT}" rev-parse --verify HEAD)"
  fi
}

fawn_doe_stage_hint() {
  echo "Build the C package using ${FAWN_REPO_ROOT}/runtime/c/README.md. Set DOE_C_STAGE to the stage directory or correct the explicit library path."
}

fawn_default_doe_lib_candidates() {
  local extension stage
  extension="$(fawn_doe_lib_extension)"
  stage="$(fawn_c_stage_root)"
  if [[ "${extension}" == dll ]]; then
    printf '%s/bin/webgpu_doe_c.dll\n' "${stage}"
  else
    printf '%s/lib/libwebgpu_doe_c.%s\n' "${stage}" "${extension}"
  fi
}

fawn_default_chrome_candidates() {
  local release_local_out
  local chromium_lane_out
  local home_fawn_app
  local home_fawn_real
  release_local_out="${FAWN_CHROMIUM_RELEASE_LOCAL_OUT:-${FAWN_CHROMIUM_LANE_DIR}/out/fawn_release_local}"
  chromium_lane_out="${FAWN_REPO_ROOT}/browser/chromium_webgpu_lane/out/fawn_release_local"
  home_fawn_app="${HOME}/Applications/Fawn.app/Contents/MacOS/Chromium"
  home_fawn_real="${HOME}/Applications/Fawn.app/Contents/MacOS/Chromium-real"
  printf "%s\n" \
    "${release_local_out}/chrome" \
    "${release_local_out}/Fawn.app/Contents/MacOS/Chromium-real" \
    "${release_local_out}/Fawn.app/Contents/MacOS/Chromium" \
    "${release_local_out}/Chromium.app/Contents/MacOS/Chromium-real" \
    "${release_local_out}/Chromium.app/Contents/MacOS/Chromium" \
    "${chromium_lane_out}/chrome" \
    "${chromium_lane_out}/Fawn.app/Contents/MacOS/Chromium-real" \
    "${chromium_lane_out}/Fawn.app/Contents/MacOS/Chromium" \
    "${chromium_lane_out}/Chromium.app/Contents/MacOS/Chromium-real" \
    "${chromium_lane_out}/Chromium.app/Contents/MacOS/Chromium" \
    "${home_fawn_real}" \
    "${home_fawn_app}" \
    "${FAWN_CHROMIUM_LANE_DIR}/src/out/fawn_release/chrome" \
    "${FAWN_CHROMIUM_LANE_DIR}/src/out/fawn_release/Fawn.app/Contents/MacOS/Chromium-real" \
    "${FAWN_CHROMIUM_LANE_DIR}/src/out/fawn_release/Fawn.app/Contents/MacOS/Chromium" \
    "${FAWN_CHROMIUM_LANE_DIR}/src/out/fawn_release/Chromium.app/Contents/MacOS/Chromium-real" \
    "${FAWN_CHROMIUM_LANE_DIR}/src/out/fawn_release/Chromium.app/Contents/MacOS/Chromium" \
    "${FAWN_REPO_ROOT}/browser/chromium_webgpu_lane/src/out/fawn_release/chrome" \
    "${FAWN_REPO_ROOT}/browser/chromium_webgpu_lane/src/out/fawn_release/Fawn.app/Contents/MacOS/Chromium-real" \
    "${FAWN_REPO_ROOT}/browser/chromium_webgpu_lane/src/out/fawn_release/Fawn.app/Contents/MacOS/Chromium" \
    "${FAWN_REPO_ROOT}/browser/chromium_webgpu_lane/src/out/fawn_release/Chromium.app/Contents/MacOS/Chromium-real" \
    "${FAWN_REPO_ROOT}/browser/chromium_webgpu_lane/src/out/fawn_release/Chromium.app/Contents/MacOS/Chromium" \
    "${FAWN_CHROMIUM_LANE_DIR}/src/out/fawn_debug/chrome" \
    "${FAWN_CHROMIUM_LANE_DIR}/src/out/fawn_debug/Fawn.app/Contents/MacOS/Chromium-real" \
    "${FAWN_CHROMIUM_LANE_DIR}/src/out/fawn_debug/Fawn.app/Contents/MacOS/Chromium" \
    "${FAWN_CHROMIUM_LANE_DIR}/src/out/fawn_debug/Chromium.app/Contents/MacOS/Chromium-real" \
    "${FAWN_CHROMIUM_LANE_DIR}/src/out/fawn_debug/Chromium.app/Contents/MacOS/Chromium" \
    "${FAWN_REPO_ROOT}/browser/chromium_webgpu_lane/src/out/fawn_debug/chrome" \
    "${FAWN_REPO_ROOT}/browser/chromium_webgpu_lane/src/out/fawn_debug/Fawn.app/Contents/MacOS/Chromium-real" \
    "${FAWN_REPO_ROOT}/browser/chromium_webgpu_lane/src/out/fawn_debug/Fawn.app/Contents/MacOS/Chromium" \
    "${FAWN_REPO_ROOT}/browser/chromium_webgpu_lane/src/out/fawn_debug/Chromium.app/Contents/MacOS/Chromium-real" \
    "${FAWN_REPO_ROOT}/browser/chromium_webgpu_lane/src/out/fawn_debug/Chromium.app/Contents/MacOS/Chromium"
}

fawn_resolve_doe_lib() {
  local override
  override="${1:-${FAWN_DOE_LIB:-}}"
  if [[ -n "${override}" ]]; then
    echo "${override}"
    return 0
  fi

  local candidates=()
  while IFS= read -r candidate; do
    candidates+=("${candidate}")
  done < <(fawn_default_doe_lib_candidates)

  local candidate
  for candidate in "${candidates[@]}"; do
    if [[ -f "${candidate}" ]]; then
      echo "${candidate}"
      return 0
    fi
  done

  echo "${candidates[0]}"
}

fawn_resolve_chrome_binary() {
  local override
  override="${1:-${FAWN_CHROME_BIN:-}}"
  if [[ -n "${override}" ]]; then
    echo "${override}"
    return 0
  fi

  local candidates=()
  while IFS= read -r candidate; do
    candidates+=("${candidate}")
  done < <(fawn_default_chrome_candidates)

  local candidate
  for candidate in "${candidates[@]}"; do
    if [[ -x "${candidate}" ]]; then
      echo "${candidate}"
      return 0
    fi
  done

  echo "${candidates[0]}"
}
