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
wails3 build      # 릴리스 빌드 → bin/s3-explorer.exe (버전은 git에서 자동 계산)
wails3 generate bindings -clean=true -ts -i   # Go 서비스 변경 후 TS 바인딩만 다시 생성
```

## 릴리스 빌드와 배포

배포는 수동으로 합니다. 설치 파일 없이 exe 하나를 나눠 줍니다.

1. 커밋되지 않은 변경이 없는지 확인합니다. 버전은 현재 커밋을 기준으로 계산되므로, 커밋하지 않은 변경은 버전에 드러나지 않습니다.
2. `wails3 build`를 실행합니다. 결과물은 `bin/s3-explorer.exe`입니다.
3. 받는 사람이 구분하기 쉽게 버전을 붙여 이름을 바꿉니다(예: `S3Explorer-v1.0.0-4-141b59c5.exe`). 그런 다음 사내 공유 폴더 등에 올립니다.

- 버전 형식: `v<기준 버전>-<커밋 수>-<커밋 해시 8자리>`. 앱 상단에 표시됩니다.
- 기준 버전을 올릴 때는 `Taskfile.yml`의 `VERSION_BASE`와 `build/config.yml`의 `info.version`을 함께 바꿉니다. `build/windows/info.json`에도 반영해야 exe 파일 속성에 나타납니다.
- 사용자는 exe를 실행하기만 하면 됩니다. 업데이트할 때는 새 exe로 덮어씁니다. 설정과 연결 정보는 다른 폴더에 있어서 유지됩니다.
- 실행하려면 WebView2 런타임이 있어야 합니다(Windows 11, 업데이트된 Windows 10에는 기본 포함).
- 인터넷에서 받은 서명 없는 exe는 처음 실행할 때 SmartScreen 경고가 뜰 수 있습니다. [추가 정보] → [실행]을 누르면 됩니다.

## Linux(Rocky 10) 빌드와 배포

Linux용 실행 파일은 Docker 컨테이너(Rocky 10 + EPEL)에서 빌드합니다. Windows PC에서도 Docker만 있으면 됩니다.

```sh
wails3 task build:rocky10    # 결과물: bin/linux/s3-explorer
```

- 빌드 이미지는 [build/rocky10/Dockerfile](build/rocky10/Dockerfile)에 있습니다. 처음 빌드할 때 이미지를 만드느라 몇 분 걸립니다.
- 원본 폴더를 읽기 전용으로 컨테이너에 연결하고, 컨테이너 안에서 복사해 빌드합니다. Windows에서 설치한 `node_modules`는 쓰지 않고 새로 설치합니다.
- 버전은 Windows 빌드와 같은 방식(`v1.0.0-<커밋 수>-<해시>`)으로 붙습니다.

### 사용자 PC 설치 (Rocky Linux 10 데스크톱)

화면 엔진(WebKitGTK 6.0)이 EPEL 저장소에만 있어서, 처음 한 번 EPEL을 켜고 필요한 패키지를 설치해야 합니다.

```sh
sudo dnf install epel-release
sudo dnf install gtk4 webkitgtk6.0

chmod +x s3-explorer-v1.0.0-5-3d712462
./s3-explorer-v1.0.0-5-3d712462
```

- 실행 파일은 원하는 위치(예: `~/bin`)에 두고 실행합니다. 업데이트할 때는 새 파일로 바꿉니다.
- 설정과 연결 정보는 `~/.config/S3Explorer/`에 저장됩니다.
- Secret Key는 GNOME 키링(Secret Service)에 저장됩니다. 키링이 없으면 앱을 실행하는 동안만 메모리에 보관하며, 앱이 이를 안내합니다.
- NVIDIA 그래픽 카드에서 창이 비어 보이면 `WEBKIT_DISABLE_DMABUF_RENDERER=1 ./s3-explorer-...`로 실행합니다. 보통은 앱이 자동으로 처리합니다.

## 로컬 테스트용 S3 서버

SeaweedFS를 Docker로 띄웁니다. 접속 정보는 [dev/s3/compose.yaml](dev/s3/compose.yaml) 상단 주석을 참고하세요.

```sh
docker compose -f dev/s3/compose.yaml up -d
docker compose -f dev/s3/compose.yaml down
go run ./dev/seed                                  # 테스트 데이터 생성 (large/ 아래 10만 개 포함)
go run ./dev/seed -bucket empty-bucket -incomplete 3   # 미완료 멀티파트 업로드 3개 생성 (정리 화면 확인용)
S3E_TEST_ENDPOINT=http://localhost:8333 go test ./...   # 통합 테스트 포함 실행

# 대용량 단일 파일 왕복 테스트 (오래 걸림, 파일 경로 지정 시에만 실행)
S3E_TEST_ENDPOINT=http://localhost:8333 S3E_LARGE_FILE=D:\big.bin go test -run TestLargeFile -timeout 2h ./internal/transfer/
```

C 드라이브 여유가 적으면 Docker 볼륨 대신 다른 드라이브를 데이터 경로로 지정한 서버를 따로 띄워 대용량 테스트를 합니다.

앱 설정(전송 병렬 수·파트 크기 등)은 같은 폴더의 `settings.json`에,
연결 프로필은 `%AppData%\S3Explorer\profiles.json`(Linux: `~/.config/S3Explorer/profiles.json`)에,
Secret Key는 OS 키체인(Windows 자격 증명 관리자, 항목 이름 `S3 Explorer`)에 저장됩니다.

## 디렉터리 구조

```
main.go                 앱 생성, 서비스 등록, 창 생성
internal/services/      프론트에 노출되는 Wails 서비스 (Wails 의존은 여기까지만)
internal/profile/       연결 프로필 저장(JSON) + Secret Key(OS 키체인)
internal/s3client/      프로필 → aws-sdk-go-v2 S3 클라이언트 (endpoint, path-style, TLS, 프록시, 체크섬)
internal/browser/       버킷·객체 목록, HeadObject, 미완료 멀티파트, 오류 메시지 변환
internal/transfer/      업로드·다운로드·복사·이동·삭제 작업 큐 (폴더 펼치기, 멀티파트, 충돌 처리, 취소·재시도, 진행률)
internal/objects/       서버 측 복사(5GB 초과 멀티파트), 메타데이터·태그, Presigned URL, 폴더·버킷 생성/삭제, 버킷·객체 정보, 버전 관리
internal/reqlog/        S3 요청 로그 (SDK 미들웨어, 최근 2,000건 메모리 보관)
internal/settings/      앱 설정 저장 (settings.json)
internal/buildinfo/     앱 이름·버전
dev/seed/               로컬 S3 테스트 데이터 생성 (go run ./dev/seed)
frontend/               React + TypeScript + Mantine
frontend/bindings/      Go 서비스에서 자동 생성된 TS 바인딩 (직접 수정 금지)
build/                  Taskfile, 아이콘, 플랫폼별 빌드 설정 (rocky10/: Linux 빌드 컨테이너)
dev/s3/                 로컬 테스트용 S3 서버
docs/                   계획·설계 문서
```
