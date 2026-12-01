#!/usr/bin/env bash
# Stage the experimental command-batch transport in a pinned Chromium checkout.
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

chromium="$1"
browser_pin="4a6fb38567da21dc86f8ba468ac0ca9002f4f606"
actual="$(git -C "$chromium" rev-parse HEAD)"
if [[ "$actual" != "$browser_pin" ]]; then
  echo "Chromium source revision mismatch: expected $browser_pin, received $actual" >&2
  exit 1
fi
dawn="$chromium/third_party/dawn"
pin="758e5e6a974e8ca8039b1d7b209646dabccbcb7f"
actual="$(git -C "$dawn" rev-parse HEAD)"
if [[ "$actual" != "$pin" ]]; then
  echo "Dawn source revision mismatch: expected $pin, received $actual" >&2
  exit 1
fi

roots=("$dawn" "$chromium")
patches=("$lane/patches/dawn-fawn-command-batch.patch"
         "$lane/patches/chromium-fawn-command-batch.patch")
pending=()
destination="$dawn/src/dawn/wire/server"
files=(fawn-command-batch.c fawn-command-batch.h fawn-command-layout.h
       fawn-command-render.c fawn-command-render.h)
for file in "${files[@]}"; do
  if [[ -e "$destination/$file" || -L "$destination/$file" ]]; then
    if [[ -L "$destination/$file" ]] || ! cmp -s "$lane/bridge/$file" "$destination/$file"; then
      echo "Refusing to overwrite a different command receiver: $destination/$file" >&2
      exit 1
    fi
  fi
done

for index in "${!patches[@]}"; do
  if ! git -C "${roots[index]}" apply --reverse --check "${patches[index]}" 2>/dev/null; then
    git -C "${roots[index]}" apply --check "${patches[index]}"
    pending+=("$index")
  fi
done
if "$check_only"; then
  echo "Command-batch wire sources match pinned Chromium and Dawn or can be applied cleanly"
  exit 0
fi
for index in "${pending[@]}"; do
  git -C "${roots[index]}" apply "${patches[index]}"
done
for file in "${files[@]}"; do
  if [[ ! -e "$destination/$file" ]]; then
    cp "$lane/bridge/$file" "$destination/$file"
  fi
done
