#!/bin/sh
# Native CUDA build of sd.cpp, for baselines only (golden images, timings, quant comparisons); not shipped.
#   engine/native/build-cuda.sh <sd.cpp checkout> <CUDA root> <build dir>
# CUDA root: a toolkit tree with bin/nvcc and lib64 (on the workstation, the CUDA 12.8 debs unpacked under
# ~/vixbox/cuda, nothing installed system-wide). Blackwell consumer GPUs only (sm_120a); no CUTLASS, no WebP/WebM,
# no server frontend: the baseline runs sd-cli and sd-server's API.
set -eu
sd=$1 cuda=$2 build=$3
PATH="$cuda/bin:$PATH"
export PATH
cmake -S "$sd" -B "$build" -DCMAKE_BUILD_TYPE=Release \
  -DSD_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=120a -DCUDAToolkit_ROOT="$cuda" -DCMAKE_CUDA_COMPILER="$cuda/bin/nvcc" \
  -DSD_CUDA_CUTLASS_PATH:PATH= -DSD_WEBP=OFF -DSD_WEBM=OFF -DSD_SERVER_BUILD_FRONTEND=OFF
cmake --build "$build" -j "${JOBS:-16}"
ls -l "$build/bin"
