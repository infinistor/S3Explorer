#!/usr/bin/env bash
# 컨테이너 안에서 실행된다. /src(읽기 전용 원본)를 /work로 복사해 빌드하고 결과물을 /out에 둔다.
# Windows에서 설치한 node_modules는 Linux에서 쓸 수 없으므로 복사하지 않고 새로 설치한다.
set -euo pipefail

rsync -a --delete \
  --exclude node_modules --exclude bin --exclude 'frontend/dist' \
  /src/ /work/
cd /work
git config --global --add safe.directory /work

wails3 build "$@"

mkdir -p /out
cp bin/s3-explorer /out/s3-explorer
echo "빌드 결과: /out/s3-explorer"
