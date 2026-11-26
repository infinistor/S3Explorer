# 개발 안내

Go + [Wails v3](https://v3.wails.io/) + React + [Mantine](https://mantine.dev/)으로 만듭니다. 개발 계획은 [PLAN.md](PLAN.md)에 있습니다.

## 개발 환경

| 도구 | 버전 |
|---|---|
| Go | 1.26.10 이상 (현재 1.27.4로 개발) |
| Wails CLI | v3.1.0 (`go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0`) |
| Node.js / npm | 22 이상 |
| Docker | Linux(Rocky 10) 빌드 |

설치 후 `wails3 doctor`로 환경을 점검합니다.

## 자주 쓰는 명령

```sh
wails3 dev        # 개발 모드 (프론트·Go 핫 리로드)
wails3 build      # 릴리스 빌드 → bin/s3-explorer.exe (버전은 git에서 자동 계산)
wails3 generate bindings -clean=true -ts -i   # Go 서비스 변경 후 TS 바인딩만 다시 생성
```

## Windows 릴리스 빌드와 배포

배포는 수동으로 합니다. 설치 파일 없이 exe 하나를 나눠 줍니다.

1. 커밋되지 않은 변경이 없는지 확인합니다. 버전은 현재 커밋을 기준으로 계산되므로, 커밋하지 않은 변경은 버전에 드러나지 않습니다.
2. `wails3 build`를 실행합니다. 결과물은 `bin/s3-explorer.exe`입니다.
3. 받는 사람이 구분하기 쉽게 버전을 붙여 이름을 바꿉니다(예: `S3Explorer-v1.0.0-4-141b59c5.exe`). 그런 다음 사내 공유 폴더 등에 올립니다.

- 버전 형식: `v<기준 버전>-<커밋 수>-<커밋 해시 8자리>`. 앱 상단에 표시됩니다.
- 기준 버전을 올릴 때는 `Taskfile.yml`의 `VERSION_BASE`와 `build/config.yml`의 `info.version`을 함께 바꿉니다. `build/windows/info.json`에도 반영해야 exe 파일 속성에 나타납니다.

## Linux(Rocky 10) 빌드

Linux용 실행 파일은 Docker 컨테이너(Rocky 10 + EPEL)에서 빌드합니다. Windows PC에서도 Docker만 있으면 됩니다.

```sh
wails3 task build:rocky10    # 결과물: bin/linux/s3-explorer
```

- 빌드 이미지는 [build/rocky10/Dockerfile](../build/rocky10/Dockerfile)에 있습니다. 처음 빌드할 때 이미지를 만드느라 몇 분 걸립니다.
- 원본 폴더를 읽기 전용으로 컨테이너에 연결하고, 컨테이너 안에서 복사해 빌드합니다. Windows에서 설치한 `node_modules`는 쓰지 않고 새로 설치합니다.
- 버전은 Windows 빌드와 같은 방식(`v1.0.0-<커밋 수>-<해시>`)으로 붙습니다.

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
frontend/               React + TypeScript + Mantine
frontend/bindings/      Go 서비스에서 자동 생성된 TS 바인딩 (직접 수정 금지)
build/                  Taskfile, 아이콘, 플랫폼별 빌드 설정 (rocky10/: Linux 빌드 컨테이너)
docs/                   계획·설계 문서
```
