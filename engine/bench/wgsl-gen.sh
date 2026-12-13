#!/bin/sh
# 把 ggml-webgpu-big-tile.patch 里的 mul_mat_big_tile.wgsl 用 ggml 自己的预处理器按类型展开到 engine/bench/wgsl/，
# 给 gemm.html 的 tile-* 核用。参数：打好补丁的 ggml 源码目录（engine/src/sd.cpp/ggml）。
set -eu
ggml=${1:?用法：wgsl-gen.sh <ggml 源码目录>}
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat >"$tmp/pp.cpp" <<'CPP'
#include "pre_wgsl.hpp"
#include <cstdio>
#include <fstream>
#include <sstream>
int main(int argc, char ** argv) {
    std::ifstream f(argv[1]);
    std::stringstream ss;
    ss << f.rdbuf();
    std::vector<std::string> defs(argv + 2, argv + argc);
    fputs(pre_wgsl::Preprocessor().preprocess(ss.str(), defs).c_str(), stdout);
}
CPP
c++ -std=c++17 -O1 -I"$ggml/src/ggml-webgpu" "$tmp/pp.cpp" -o "$tmp/pp"
mkdir -p "$here/wgsl"
for t in F16 BF16 Q4_K Q5_K; do
  "$tmp/pp" "$ggml/src/ggml-webgpu/wgsl-shaders/mul_mat_big_tile.wgsl" "SRC0_$t" SRC1_F32 >"$here/wgsl/big-$t.wgsl"
done
echo "$here/wgsl"
