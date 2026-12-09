# Windows 설치 프로그램(NSIS)을 만드는 이미지.
# makensis를 PC에 설치하지 않고 Docker 컨테이너에서 실행한다.
#
#   docker build -t s3-explorer-nsis build/windows/nsis
#
# 사용법은 Taskfile.yml의 package:windows 작업을 참고한다.
FROM debian:trixie-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends nsis \
 && rm -rf /var/lib/apt/lists/*

ENTRYPOINT ["makensis"]
