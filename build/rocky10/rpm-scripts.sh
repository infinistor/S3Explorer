#!/bin/sh
# RPM 설치·제거 뒤에 앱 메뉴 목록을 새로 고친다. 명령이 없으면 건너뛴다.
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
exit 0
