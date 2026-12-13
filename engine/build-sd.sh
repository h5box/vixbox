#!/bin/sh
# Builds stable-diffusion.cpp for h5box: sd-cli.wasm and sd-server.wasm (and ggml's test-backend-ops.wasm, which
# checks the WebGPU backend against the CPU), on the CPU (wasm-simd128, threads) and on
# WebGPU (ggml-webgpu on h5box's libwebgpu). Runs inside h5box's toolchain image (sc3 or later), from the repository
# root:
#
#   h5box/tools/toolchain/run.sh engine/build-sd.sh [out-dir]
#
# Sources go to $SD_SRC (default: engine/src): sd.cpp and its ggml at pinned commits (kept and reused, cleaned, while
# they are those commits) with engine/patches/*.patch, and dawn-headers (webgpu_cpp.h, pinned by sha256). After that
# the build needs no network. libwebgpu (compute only, no surfaces) is built from h5box/tools/toolchain as
# h5box's build-llama.sh builds it. out-dir (default: out/sd) receives the programs, licenses/, versions.txt and logs.
# SD_CMAKE_ARGS adds cmake options, e.g. -DGGML_WEBGPU_GPU_PROFILE=ON for a profiling build (use its own SD_SRC).
set -eu

sd_commit=${SD_COMMIT:-571e42fb77d84edad7a454342fd0526980a1999f}
ggml_commit=${GGML_COMMIT:-5db9ef67837ac4595b7d1470ef8070bf6c69b0f3}
dawn_version=${DAWN_VERSION:-v20260908.214631}
dawn_commit=${DAWN_COMMIT:-94c3c9cc0d5fb2e85aebb370fa8d37b71aa34655}
dawn_sha256=${DAWN_SHA256:-b8fad919ef0fe396aff97d0910844884d73f4dc8ab139da59623a7fadefa9b76}
dawn_license_sha256=${DAWN_LICENSE_SHA256:-0493f897193af1796d5054659f45ec7d4c5af648fa67a99f01d30e55cc805abc}
out=${1:-out/sd}
src=${SD_SRC:-engine/src}
jobs=${JOBS:-$(nproc)}
header=/opt/wali/sysroot/include/webgpu/webgpu.h

engine=$(cd "$(dirname "$0")" && pwd)
tc=$(cd "$engine/../h5box/tools/toolchain" && pwd)
command -v wali-cc >/dev/null || { echo "run this inside the toolchain image (h5box/tools/toolchain/run.sh)" >&2; exit 1; }
[ -f "$header" ] || { echo "no $header: the toolchain image is older than h5box-toolchain:g12" >&2; exit 1; }

mkdir -p "$src" "$out"
out=$(cd "$out" && pwd)
src=$(cd "$src" && pwd)
rm -rf "$out/licenses"
mkdir -p "$out/licenses"
log="$out/build.log"
: >"$log"
start=$(date +%s)
step() { # name command...
  echo "=== $1" >>"$log"
  shift
  "$@" >>"$log" 2>&1 || { tail -40 "$log" >&2; echo "build-sd.sh: failed, see $log" >&2; exit 1; }
}
fetch() { # url file sha256
  [ -f "$2" ] || { curl -fsSL --retry 3 -o "$2.part" "$1" && mv "$2.part" "$2"; } ||
    { rm -f "$2.part"; echo "build-sd.sh: could not download $1" >&2; exit 1; }
  echo "$3  $2" | sha256sum -c --quiet - || { rm -f "$2"; echo "build-sd.sh: $2 is not sha256 $3 (removed)" >&2; exit 1; }
}
checkout() { # dir url commit: a clean checkout of the commit, reused when it is already there
  if [ "$(git -C "$1" rev-parse HEAD 2>/dev/null)" = "$3" ]; then
    git -C "$1" reset -q --hard
    git -C "$1" clean -q -fdx
  else
    rm -rf "$1"
    git init -q "$1"
    git -C "$1" fetch -q --depth 1 "$2" "$3"
    git -C "$1" checkout -q --detach FETCH_HEAD
  fi
  [ "$(git -C "$1" rev-parse HEAD)" = "$3" ] || { echo "$1: not commit $3" >&2; exit 1; }
}

sd="$src/sd.cpp"
checkout "$sd" https://github.com/leejet/stable-diffusion.cpp "$sd_commit"
checkout "$sd/ggml" https://github.com/leejet/ggml "$ggml_commit"
git -C "$sd/ggml" apply "$engine/patches/ggml-wali.patch"
git -C "$sd/ggml" apply "$engine/patches/ggml-webgpu-leaky-relu.patch"
git -C "$sd/ggml" apply "$engine/patches/ggml-webgpu-big-tile.patch"
git -C "$sd" apply "$engine/patches/sd-wali.patch"
git -C "$sd" apply "$engine/patches/sd-zen.patch"
git -C "$sd" apply "$engine/patches/sd-vram-u64.patch"
SOURCE_DATE_EPOCH=$(git -C "$sd" log -1 --format=%ct)
export SOURCE_DATE_EPOCH

fetch "https://github.com/google/dawn/releases/download/$dawn_version/dawn-headers-$dawn_commit.tar.gz" \
  "$src/dawn-headers-$dawn_commit.tar.gz" "$dawn_sha256"
dawn="$src/dawn-headers-$dawn_commit"
rm -rf "$dawn"
mkdir -p "$dawn"
tar -xzf "$src/dawn-headers-$dawn_commit.tar.gz" -C "$dawn" --strip-components=1
[ -d "$dawn/include/webgpu_upstream" ] || { echo "dawn-headers: no include/webgpu_upstream" >&2; exit 1; }
fetch "https://raw.githubusercontent.com/google/dawn/$dawn_commit/LICENSE" "$src/dawn-$dawn_commit-LICENSE" "$dawn_license_sha256"

# Source and build directories as fixed names in the programs (assertion messages carry __FILE__).
map="-ffile-prefix-map=$src=/src -ffile-prefix-map=$tc=/h5box/tools/toolchain"

# libwebgpu for compute, as h5box's build-llama.sh makes it: the ring and wgpu.c, a NULL-returning surface entry
# point (no Wayland), and wgpuGetProcAddress's table from what the library defines.
webgpu="$src/webgpu"
rm -rf "$webgpu"
mkdir -p "$webgpu"
cflags="-O2 $map -I$tc/gles -I$tc/webgpu"
# shellcheck disable=SC2086 # $cflags are words
step ring.c wali-cc $cflags -Wall -Wextra -Werror -c "$tc/gles/ring.c" -o "$webgpu/ring.o"
# shellcheck disable=SC2086
step wgpu.c wali-cc $cflags -Wall -Wextra -Werror -c "$tc/webgpu/wgpu.c" -o "$webgpu/wgpu.o"
cat >"$webgpu/surface.c" <<'EOF'
/* Written by engine/build-sd.sh: no surfaces in sd.wasm. */
#include <stddef.h>
#include <webgpu/webgpu.h>
WGPU_EXPORT WGPUSurface wgpuInstanceCreateSurface(WGPUInstance instance, WGPUSurfaceDescriptor const *descriptor) {
  (void)instance;
  (void)descriptor;
  return NULL;
}
EOF
# shellcheck disable=SC2086
step surface.c wali-cc $cflags -Wall -Wextra -Werror -c "$webgpu/surface.c" -o "$webgpu/surface.o"
{
  echo '/* Written by engine/build-sd.sh: the functions wgpuGetProcAddress gives, by name. */'
  echo '#include <string.h>'
  echo '#include <webgpu/webgpu.h>'
  echo 'static const struct { const char *name; WGPUProc f; } procs[] = {'
  llvm-nm --defined-only "$webgpu/wgpu.o" "$webgpu/surface.o" | awk '$2 == "T" && $3 ~ /^wgpu[A-Z]/ && $3 != "wgpuGetProcAddress" { print $3 }' | sort -u |
    awk '{ printf "  {\"%s\", (WGPUProc)%s},\n", $1, $1 }'
  echo '};'
  echo 'WGPU_EXPORT WGPUProc wgpuGetProcAddress(WGPUStringView name) {'
  echo '  size_t n = name.length == WGPU_STRLEN ? (name.data ? strlen(name.data) : 0) : name.length;'
  echo '  for (size_t i = 0; name.data && i < sizeof procs / sizeof procs[0]; i++)'
  echo '    if (strlen(procs[i].name) == n && !memcmp(procs[i].name, name.data, n)) return procs[i].f;'
  echo '  return NULL;'
  echo '}'
} >"$webgpu/procs.c"
# shellcheck disable=SC2086
step procs.c wali-cc $cflags -Wall -Werror -c "$webgpu/procs.c" -o "$webgpu/procs.o"
step libwebgpu.a llvm-ar rcsD "$webgpu/libwebgpu.a" "$webgpu/wgpu.o" "$webgpu/surface.o" "$webgpu/procs.o" "$webgpu/ring.o"
cat >"$webgpu/DawnConfig.cmake" <<EOF
add_library(dawn::webgpu_dawn INTERFACE IMPORTED)
set_target_properties(dawn::webgpu_dawn PROPERTIES
    INTERFACE_INCLUDE_DIRECTORIES "$dawn/include/webgpu_upstream"
    INTERFACE_LINK_LIBRARIES "$webgpu/libwebgpu.a"
)
EOF

build="$src/build"
rm -rf "$build"
ldflags="-fwasm-exceptions -Wl,--fatal-warnings -Wl,--max-memory=4294967296 -Wl,-z,stack-size=8388608"
# shellcheck disable=SC2086 # SD_CMAKE_ARGS are words
step cmake cmake -S "$sd" -B "$build" -G Ninja \
  -DCMAKE_TOOLCHAIN_FILE="$tc/llama/wali.cmake" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_SKIP_RPATH=ON \
  -DCMAKE_C_FLAGS="-O3 -msimd128 $map" \
  -DCMAKE_CXX_FLAGS="-O3 -msimd128 -fwasm-exceptions $map" \
  -DCMAKE_EXE_LINKER_FLAGS="$ldflags" \
  -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DGGML_LLAMAFILE=OFF \
  -DGGML_WEBGPU=ON -DDawn_DIR="$webgpu" \
  -DSD_OPENSSL=OFF -DSD_WEBP=OFF -DSD_WEBM=OFF -DSD_SERVER_BUILD_FRONTEND=OFF -DGGML_BUILD_TESTS=ON ${SD_CMAKE_ARGS:-}
step build cmake --build "$build" -j "$jobs" --target sd-cli sd-server test-backend-ops
for p in sd-cli sd-server test-backend-ops; do cp "$build/bin/$p" "$out/$p.wasm"; done

lic="$out/licenses"
cp "$sd/LICENSE" "$lic/stable-diffusion.cpp.txt"
cp "$sd/ggml/LICENSE" "$lic/ggml.txt"
cp "$src/dawn-$dawn_commit-LICENSE" "$lic/dawn-headers.txt"
cp /opt/wali/sysroot/share/licenses/webgpu-headers/LICENSE "$lic/webgpu-headers.txt"
h5box=$(git -C "$tc" rev-parse HEAD 2>/dev/null || echo unknown)
{
  echo "h5box $h5box (libwebgpu) Apache-2.0 OR MIT"
  echo "stable-diffusion.cpp $sd_commit MIT https://github.com/leejet/stable-diffusion.cpp (engine/patches/sd-wali.patch, sd-zen.patch, sd-vram-u64.patch)"
  echo "ggml $ggml_commit MIT https://github.com/leejet/ggml (engine/patches/ggml-wali.patch, ggml-webgpu-leaky-relu.patch, ggml-webgpu-big-tile.patch)"
  echo "dawn-headers $dawn_version $dawn_commit BSD-3-Clause https://github.com/google/dawn ($dawn_sha256)"
  echo "webgpu.h $(sha256sum "$header" | cut -d' ' -f1) (the image's sysroot)"
  echo "SOURCE_DATE_EPOCH $SOURCE_DATE_EPOCH"
  echo
  for p in sd-cli sd-server test-backend-ops; do echo "$(wc -c <"$out/$p.wasm") $(sha256sum "$out/$p.wasm" | cut -d' ' -f1) $p.wasm"; done
} >"$out/versions.txt"
echo "sd.cpp: $out ($(($(date +%s) - start)) s)"
