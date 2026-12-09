# 개발 안내

Go + [Wails v3](https://v3.wails.io/) + React + [Mantine](https://mantine.dev/)으로 만듭니다. 개발 계획은 [PLAN.md](PLAN.md)에 있습니다.

## 개발 환경

| 도구 | 버전 |
|---|---|
| Go | 1.26.10 이상 (현재 1.27.4로 개발) |
| Wails CLI | v3.1.0 (`go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0`) |
| Node.js / npm | 22 이상 |
| Docker | Linux(Rocky 10) 빌드, 설치판(NSIS·RPM) 만들기 |

설치 후 `wails3 doctor`로 환경을 점검합니다.

## 자주 쓰는 명령

```sh
wails3 dev        # 개발 모드 (프론트·Go 핫 리로드)
wails3 build      # 릴리스 빌드 → bin/s3-explorer.exe (버전은 git에서 자동 계산)
wails3 generate bindings -clean=true -ts -i   # Go 서비스 변경 후 TS 바인딩만 다시 생성
```

## Windows 릴리스 빌드와 배포

배포는 수동으로 합니다. exe 하나(포터블)와 설치판을 함께 나눠 줍니다. 설치판은 아래 "설치판 만들기"를 참고합니다.

1. 커밋되지 않은 변경이 없는지 확인합니다. 버전은 현재 커밋을 기준으로 계산되므로, 커밋하지 않은 변경은 버전에 드러나지 않습니다.
2. `wails3 build`를 실행합니다. 결과물은 `bin/s3-explorer.exe`입니다.
3. 받는 사람이 구분하기 쉽게 버전을 붙여 이름을 바꿉니다(예: `S3Explorer-v1.0.0-4-141b59c5.exe`). 그런 다음 GitHub 릴리스에 올립니다.

- 버전 형식: `v<기준 버전>-<커밋 수>-<커밋 해시 8자리>`. 앱 상단에 표시됩니다.
- 기준 버전을 올릴 때는 `Taskfile.yml`의 `VERSION_BASE`와 `build/config.yml`의 `info.version`을 함께 바꿉니다. `build/windows/info.json`에도 반영해야 exe 파일 속성에 나타납니다.

## Linux(Rocky 10) 빌드

Linux용 실행 파일은 Docker 컨테이너(Rocky 10 + EPEL)에서 빌드합니다. Windows PC에서도 Docker만 있으면 됩니다.

```sh
wails3 task build:rocky10    # 결과물: bin/linux/s3-explorer
```

- 빌드 이미지는 [build/rocky10/Dockerfile](../build/rocky10/Dockerfile)에 있습니다. 처음 빌드할 때 이미지를 만드느라 몇 분 걸립니다.
- 원본 폴더를 읽기 전용으로 컨테이너에 연결하고, 컨테이너 안에서 복사해 빌드합니다. Windows에서 설치한 `node_modules`는 쓰지 않고 새로 설치합니다.
- 버전은 Windows 빌드와 같은 방식(`v<기준 버전>-<커밋 수>-<해시>`)으로 붙습니다.

## 설치판 만들기

```sh
wails3 task installer:windows   # 빌드 후 → bin/S3Explorer-<버전>-setup.exe
wails3 task installer:rocky10   # 빌드 후 → bin/linux/s3-explorer-<기준 버전>-<커밋 수>.x86_64.rpm
```

- 두 설치판 모두 `LICENSE.md`와 `THIRD_PARTY_NOTICES.md`를 함께 설치합니다(Windows: 설치 폴더, Rocky: `/usr/share/licenses/s3-explorer/`).
- 이미 빌드한 실행 파일을 다시 빌드하지 않고 묶을 때는 `package:windows`, `package:rocky10`에 그 파일의 버전을 넘깁니다.
  예: `wails3 task package:windows PKG_VERSION=v1.1.0-34-27581f84`
- **Windows**: NSIS 설치 프로그램입니다. makensis를 PC에 설치하지 않고 Docker 컨테이너([build/windows/nsis/Dockerfile](../build/windows/nsis/Dockerfile))에서 실행합니다.
  - 사용자 단위 설치라 관리자 권한이 필요 없습니다(`%LOCALAPPDATA%\Programs\S3 Explorer`).
  - 설치 화면은 Windows 표시 언어에 따라 한국어·일본어·중국어(간체·번체)로, 그 밖에는 영어로 나옵니다. 설치 스크립트는 [build/windows/nsis/project.nsi](../build/windows/nsis/project.nsi)입니다.
  - WebView2 설치 도우미(`MicrosoftEdgeWebview2Setup.exe`)는 만들 때 내려받으며 저장소에는 넣지 않습니다.
  - 제거하면 프로그램 폴더, 바로가기와 함께 WebView2 데이터(`%APPDATA%\s3-explorer.exe`, 패널 크기 같은 화면 상태)도 지웁니다. 연결 정보와 설정(`%APPDATA%\S3Explorer`)은 남습니다.
- **Rocky 10**: nfpm으로 RPM을 만듭니다. 설정은 [build/rocky10/nfpm.yaml](../build/rocky10/nfpm.yaml)입니다.
  - RPM 버전은 기준 버전, 릴리스 번호는 커밋 수입니다. 그래서 같은 기준 버전이라도 새 빌드를 `dnf install`하면 업그레이드됩니다.
  - `/usr/bin/s3-explorer`, 앱 메뉴 항목, 아이콘을 설치하고 `gtk4`, `webkitgtk6.0`을 의존성으로 겁니다. `webkitgtk6.0`이 EPEL에 있어서 받는 쪽에 EPEL이 켜져 있어야 합니다.

## 라이선스와 오픈 소스 고지

- 이 앱은 PolyForm Noncommercial 1.0.0과 PolyForm Internal Use 1.0.0 중 하나를 골라 따르는 방식입니다(`LICENSE.md`, [README.ko.md](../README.ko.md)의 "라이선스").
- `THIRD_PARTY_NOTICES.md`는 실행 파일에 들어가는 Go 모듈(Windows·Linux)과 화면의 npm 운영 의존성의 라이선스 전문을 모은 파일입니다.
  의존성을 추가하거나 버전을 올린 뒤에는 `wails3 task notices`로 다시 만들어 함께 커밋합니다.
  - 라이선스 파일을 찾지 못하는 패키지가 있으면 멈춥니다. `build/third-party-notices.mjs`에서 대신 쓸 본문을 지정합니다.
- 릴리스에는 실행 파일과 함께 `LICENSE.md`, `THIRD_PARTY_NOTICES.md`도 올립니다.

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
internal/i18n/          Go 쪽 메시지 번역 (en·ja·zh-CN·zh-TW/*.json 사전을 실행 파일에 포함)
frontend/               React + TypeScript + Mantine
frontend/bindings/      Go 서비스에서 자동 생성된 TS 바인딩 (직접 수정 금지)
build/                  Taskfile, 아이콘, 플랫폼별 빌드 설정 (rocky10/: Linux 빌드 컨테이너·RPM 설정, windows/nsis/: 설치 프로그램)
docs/                   계획·설계 문서
```

## 화면 언어 (한국어·영어·일본어·중국어 간체·번체)

한국어 문구 자체를 키로 쓰고, 번역은 언어마다 한국어 → 그 언어 JSON 사전에 둡니다(`en`, `ja`, `zh-CN`, `zh-TW` 폴더). 번역이 없으면 영어로, 영어도 없으면 한국어가 그대로 나옵니다.

| 위치 | 사용법 | 사전 |
|---|---|---|
| 프런트 | `t('연결 삭제')`, `t('"{name}" 연결을 삭제합니다', { name })`. 모듈 수준 표는 `tk('…')`로 표시하고 화면에 보일 때 `t()` | `frontend/src/i18n/<언어>/*.json` |
| Go | `i18n.T`, `i18n.Sprintf`, `i18n.Errorf`(%w 가능), `i18n.New`, 패키지 변수 오류는 `i18n.Lazy`, 표 안 문구는 `i18n.K` + 쓸 때 `i18n.T` | `internal/i18n/<언어>/*.json` |

- 언어는 설정의 `language`(`""` 시스템 / `ko` / `en` / `ja` / `zh-CN` / `zh-TW`)로 정합니다. 시스템 언어가 한국어·일본어·중국어가 아니면 영어입니다. 중국어는 대만·홍콩·마카오와 번체(`zh-Hant`)면 번체, 그 밖에는 간체입니다. 프런트가 실제 언어를 정해 `SystemService.SetLanguage`로 Go에 알려 주므로, Go 오류 메시지도 같은 언어로 나옵니다.
- 언어를 바꾸면 `<App>`을 다시 그립니다(`main.tsx`). 탭·전송 상태는 전역 스토어에 있어 유지됩니다.
- 숫자·날짜 형식은 `locale()`을 씁니다. `<html lang>`도 화면 언어로 맞추고, 일본어·중국어는 그 언어 글꼴을 앞에 둡니다([lang-fonts.css](../frontend/src/lang-fonts.css)). 한자가 한국식 자형으로 보이지 않게 하려는 것입니다.
- 같은 한국어가 곳에 따라 번역이 달라야 하면 `tc('acl', '대상')`처럼 문맥을 붙이고, 사전에 `"대상@acl": "Grantee"`를 넣습니다. 문맥 항목이 없으면 그 언어의 `"대상"` 번역을 씁니다. 문맥 항목은 언어마다 필요할 때만 넣으면 됩니다.
- 문장은 통째로 한 키로 둡니다. 한국어 조각을 이어 붙이면 다른 언어의 어순을 맞출 수 없습니다.

문구를 추가하거나 고친 뒤에는 다음으로 빠진 번역과 감싸지 않은 한국어를 확인합니다. 둘 다 빌드 전에 통과해야 합니다. 영어 사전이 기준이고, 다른 언어(일본어·중국어 간체·번체) 사전은 영어 사전의 항목(문맥 항목 제외)을 빠짐없이 가져야 합니다.

```sh
cd frontend && npm run i18n:check        # 프런트 (경로를 주면 그 파일만, --json이면 빠진 키를 사전 뼈대로 출력)
npm run i18n:check -- --json --lang ja   # 영어에는 있지만 일본어 사전에 없는 항목을 뼈대로 출력
go test ./internal/i18n                  # Go
```

### 언어를 더 추가하려면

1. `frontend/src/i18n/<코드>/`, `internal/i18n/<코드>/`에 영어 사전과 같은 파일·항목으로 사전을 만듭니다.
2. 프런트 [i18n/index.ts](../frontend/src/i18n/index.ts)의 `LANGS`·`LANG_NAMES`·`LOCALES`·`FALLBACK`, `systemLang()`에 넣습니다.
3. Go [i18n.go](../internal/i18n/i18n.go)의 언어 상수·`fallback`·`//go:embed`, [settings.go](../internal/settings/settings.go)의 `Language` 상수와 검사에 넣고 바인딩을 다시 만듭니다.
4. 필요하면 [lang-fonts.css](../frontend/src/lang-fonts.css)에 글꼴을, [project.nsi](../build/windows/nsis/project.nsi)에 `MUI_LANGUAGE`를 넣습니다.

- 사용자에게 보이지 않는 한국어 줄(정규식 등)은 줄 끝에 `// i18n-ignore`(TS) 또는 `// i18n:ignore`(Go)를 붙입니다.
- 한국어 키를 고치면 사전의 키도 함께 고쳐야 합니다. 검사가 쓰지 않는 항목과 빠진 항목을 함께 알려 줍니다.
- `frontend/scripts/wrap-i18n.mjs`는 단순한 문구를 `t()`로 감싸 주는 보조 도구입니다. 결과는 꼭 직접 확인합니다.
- 지역 변수 이름 `t`는 번역 함수를 가리므로 쓰지 않습니다.
