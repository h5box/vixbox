#!/bin/sh
# 构建 h5box 的 dist/（serve.mjs 的 /h5box/）：钉住的上游提交加 engine/patches/h5box-*.patch（已知上游问题的修复，
# 待合入上游后删掉对应补丁），构建完把子模块源码复原。在仓库根目录跑：sh engine/browser/build-h5box.sh
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
h5=$root/h5box
[ -z "$(git -C "$h5" status --porcelain --untracked-files=no)" ] || { echo "h5box 有未提交改动，先清掉" >&2; exit 1; }
trap 'git -C "$h5" checkout -q -- .' EXIT
for p in "$root"/engine/patches/h5box-*.patch; do
  [ ! -e "$p" ] || git -C "$h5" apply "$p"
done
(cd "$h5" && node scripts/build.mjs)
