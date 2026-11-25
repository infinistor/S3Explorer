# S3 Explorer

AWS S3와 S3 호환 스토리지를 탐색·관리하는 데스크톱 앱입니다.
Go + [Wails v3](https://v3.wails.io/) + React + [Mantine](https://mantine.dev/)으로 만듭니다.

- 대상 OS: Windows 10/11, Rocky Linux 10 이상
- 개발 계획: [docs/PLAN.md](docs/PLAN.md)

## 개발 환경

| 도구 | 버전 |
|---|---|
| Go | 1.26.10 이상 (현재 1.27.4로 개발) |
| Wails CLI | v3.1.0 (`go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0`) |
| Node.js / npm | 22 이상 |
| Docker | 로컬 테스트용 S3 서버 실행 |

설치 후 `wails3 doctor`로 환경을 점검합니다.

## 자주 쓰는 명령

```sh
wails3 dev        # 개발 모드 (프론트·Go 핫 리로드)
wails3 build      # 프로덕션 빌드 → bin/s3-explorer.exe
wails3 generate bindings -clean=true -ts -i   # Go 서비스 변경 후 TS 바인딩만 다시 생성
```

## 로컬 테스트용 S3 서버

SeaweedFS를 Docker로 띄웁니다. 접속 정보는 [dev/s3/compose.yaml](dev/s3/compose.yaml) 상단 주석을 참고하세요.

```sh
docker compose -f dev/s3/compose.yaml up -d
docker compose -f dev/s3/compose.yaml down
go run ./dev/seed                                  # 테스트 데이터 생성 (large/ 아래 10만 개 포함)
S3E_TEST_ENDPOINT=http://localhost:8333 go test ./...   # 통합 테스트 포함 실행
```

연결 프로필은 `%AppData%\S3Explorer\profiles.json`(Linux: `~/.config/S3Explorer/profiles.json`)에,
Secret Key는 OS 키체인(Windows 자격 증명 관리자, 항목 이름 `S3 Explorer`)에 저장됩니다.

## 디렉터리 구조

```
main.go                 앱 생성, 서비스 등록, 창 생성
internal/services/      프론트에 노출되는 Wails 서비스 (Wails 의존은 여기까지만)
internal/profile/       연결 프로필 저장(JSON) + Secret Key(OS 키체인)
internal/s3client/      프로필 → aws-sdk-go-v2 S3 클라이언트 (endpoint, path-style, TLS, 프록시, 체크섬)
internal/browser/       버킷·객체 목록, HeadObject, 오류 메시지 변환
internal/buildinfo/     앱 이름·버전
dev/seed/               로컬 S3 테스트 데이터 생성 (go run ./dev/seed)
frontend/               React + TypeScript + Mantine
frontend/bindings/      Go 서비스에서 자동 생성된 TS 바인딩 (직접 수정 금지)
build/                  Taskfile, 아이콘, 플랫폼별 패키징 설정
dev/s3/                 로컬 테스트용 S3 서버
docs/                   계획·설계 문서
```
