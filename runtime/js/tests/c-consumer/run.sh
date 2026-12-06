#!/usr/bin/env bash
set -euo pipefail
repo="$(cd "$(dirname "$0")/../../../.." && pwd)"
cd "$repo"
: "${DOE_JS_VULKAN_NODE_ABI:?Set the absolute path of the compiled Node Vulkan bridge}"
node_headers="${NODE_HEADERS:-$(node -p "require('node:path').resolve(require('node:path').dirname(process.execPath), '../include/node')")}"
test_root=runtime/js/tests/c-consumer
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
flags=(-std=c11 -O2 -fPIC -Wall -Wextra -Werror -D_POSIX_C_SOURCE=200809L)
case "$(uname -s)" in
    Darwin) linker=(-bundle -undefined dynamic_lookup) ;;
    Linux) linker=(-shared) ;;
    *) echo "The diagnostic bridge requires a POSIX socketpair and Node headers" >&2; exit 1 ;;
esac
# Only the link symbol is renamed; the native consumer and webgpu.h are unchanged.
cc "${flags[@]}" -Iruntime/vendor/webgpu-headers -Dmain=doe_consumer_main \
    -c runtime/c/native/tests/readback_placement.c -o "$stage/consumer.o"
cc "${flags[@]}" -Iruntime/vendor/webgpu-headers \
    -c "$test_root/webgpu-buffer-abi.c" -o "$stage/frontend.o"
cc "${flags[@]}" -I"$node_headers" -c "$test_root/host.c" -o "$stage/host.o"
cc "${linker[@]}" "$stage/frontend.o" "$stage/consumer.o" "$stage/host.o" -o "$stage/consumer.node"
DOE_C_TEST_ADAPTER=software DOE_C_TEST_BACKEND=vulkan node "$test_root/run.js" "$stage/consumer.node"
