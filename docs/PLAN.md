# S3 Explorer 개발 계획

> 작성일: 2026-11-24 · 수정: 2026-11-25 (배포를 수동 exe 배포로 변경) · 상태: 검토 대기

## 1. 목표와 요구 사항

- AWS S3와 S3 호환 스토리지를 GUI로 탐색·관리하는 데스크톱 앱
- 대상 OS: **Windows 10/11 (1차), Rocky Linux 10 이상 (2차)**. Rocky 8/9와 macOS는 지원하지 않음
- S3 호환 스토리지 지원: **사용자 지정 endpoint, path-style, HTTP/HTTPS**
- 배포: **사내 수동 배포**. 실행 파일(exe) 하나를 직접 나눠 준다. 설치 파일·자동 업데이트·CI는 두지 않는다 (2026-11-25 결정)
- 대용량 파일과 객체 수가 많은 버킷에서도 쾌적하게 동작하는 것이 핵심 품질 기준

## 2. 기술 스택

| 영역 | 선택 | 비고 |
|---|---|---|
| 언어 | Go **1.26.10 이상** | Wails v3 요구 사항(1.26+), `crypto/x509` 보안 수정 포함 버전 권장. 현재 PC는 1.25.2 → 업그레이드 필요 |
| 데스크톱 프레임워크 | **Wails v3** (v3.1.x 고정) | 2026-10-26 v3.0.0 정식 출시 |
| S3 SDK | `aws-sdk-go-v2` (`service/s3`, `config`, `credentials`) | |
| 전송 | `aws-sdk-go-v2/feature/s3/manager` (v1, GA) | `feature/s3/transfermanager`는 아직 v0.x 베타라 보류 |
| 프론트엔드 | React **19.2 이상** + TypeScript + Vite | Wails 템플릿은 React 18이라 생성 후 19로 올림 |
| UI 라이브러리 | **Mantine 9** (`@mantine/core`, `hooks`, `notifications`, `modals`, `form`, `dropzone`) | 6장 참고 |
| 우클릭 메뉴 | `mantine-contextmenu` | |
| 아이콘 | `@tabler/icons-react` | Mantine 공식 예제와 같은 아이콘 세트 |
| 목록 가상 스크롤 | TanStack Virtual | 10만 행 이상 |
| 상태 관리 | Zustand | |
| 자격 증명 저장 | `zalando/go-keyring` | Windows 자격 증명 관리자 / Linux Secret Service |
| 테스트용 S3 | SeaweedFS (Docker) | 통합 테스트·로컬 개발. MinIO는 공식 Docker 이미지 배포가 중단됨 |

### Wails v3에서 활용할 기능

- Go↔JS 스트림: 목록 페이지 스트리밍, 진행률 전송
- 정적 분석 기반 바인딩: Go 구조체가 TypeScript 타입으로 생성됨

### Rocky Linux 10 지원 조건 (중요)

| 구성 요소 | 필요 패키지 | Rocky 10 제공 위치 |
|---|---|---|
| GTK4 | `gtk4` (4.16) | AppStream (기본 저장소) |
| WebKitGTK 6.0 | `webkitgtk6.0` (2.54) | **EPEL 10** (기본 저장소에 없음) |

- RHEL/Rocky 10은 기본 저장소에서 WebKitGTK를 뺐다. **사용자 PC에 EPEL 저장소가 활성화되어 있어야** 앱이 실행된다.
- 설치 절차: `dnf install epel-release` → `dnf install gtk4 webkitgtk6.0` → 실행 파일 복사 (RPM은 만들지 않음, 수동 배포)
- EPEL은 커뮤니티 저장소라 Red Hat 공식 지원 대상이 아니다. 사내 보안 정책상 EPEL 사용이 가능한지 확인이 필요하다.
- Wails v3 기본(GTK4 + WebKitGTK 6.0) 경로를 사용한다. 레거시 GTK3 경로(`-tags gtk3`)는 제거 예정이라 쓰지 않는다.

### 버전 고정 정책

- Wails는 v3.1.x로 고정하고, 업그레이드는 릴리스 노트를 확인한 뒤 의도적으로만 진행한다.
- v3는 출시 직후라 버그 가능성이 있으므로, 문제 발생 시 우회 방법과 이슈 링크를 `docs/`에 기록한다.

## 3. 아키텍처

```
┌──────────────────────── S3 Explorer ────────────────────────┐
│ Frontend (React/TS)                                          │
│  ProfileDialog · BucketTree · Breadcrumb · ObjectTable       │
│  TransferPanel · PropertiesDrawer                            │
│        ↕ 생성된 바인딩(Promise) / 이벤트 / 스트림            │
│ Go Services (Wails 서비스로 등록)                            │
│  ProfileService · BrowserService · TransferService           │
│  ObjectService · SettingsService                             │
│        ↓                                                     │
│ internal/s3client  ─→  aws-sdk-go-v2  ─→  S3 / S3 호환 서버  │
│ internal/transfer  (작업 큐, 워커 풀, 취소, 재시도)          │
│ internal/profile   (설정 파일 + OS 키체인)                   │
└──────────────────────────────────────────────────────────────┘
```

### 디렉터리 구조 (예정)

```
s3-explorer/
  main.go                  // 앱 생성, 서비스 등록, 창 생성
  internal/
    services/              // 프론트에 노출되는 얇은 API 계층 (Wails 의존은 여기까지만)
    s3client/              // 클라이언트 팩토리 (endpoint, path-style, TLS, checksum)
    transfer/              // 업로드/다운로드 큐, 워커 풀, 진행률 throttle
    profile/               // 연결 프로필 저장, ~/.aws 프로필 가져오기, 키체인
    settings/              // 앱 설정 (병렬 수, 파트 크기, 테마 등)
  frontend/
    src/components/ ...
    src/stores/ ...
    bindings/              // wails3 generate bindings 결과 (자동 생성)
  build/                   // Taskfile, 아이콘, 패키징 설정
  docs/
```

`internal/services`만 Wails에 의존하고, 나머지 `internal/` 패키지는 Wails 없이 단위 테스트할 수 있게 만든다.

### 연결 프로필 항목

| 항목 | 설명 |
|---|---|
| 이름 | 표시용 |
| 유형 | AWS S3 / S3 호환 |
| Endpoint URL | `http://` 또는 `https://` 포함. AWS는 비워 두면 기본값 |
| Region | 호환 스토리지는 보통 `us-east-1` 등 임의 값 |
| Path-style | 켜면 `http://host/bucket/key` 형식으로 요청 |
| Access Key / Secret Key | Secret은 OS 키체인에 저장 |
| 또는 AWS 프로필 | `~/.aws/credentials`의 프로필 이름 참조 |
| TLS 검증 건너뛰기 | 자체 서명 인증서용 |
| 사용자 CA 인증서 | 사내 CA 파일 경로 지정 |
| 체크섬 모드 | 기본 `WhenRequired`. 필요할 때만 `WhenSupported`로 변경 |
| 프록시 | 시스템 프록시 사용 / 직접 지정 / 사용 안 함 |

### 설계 원칙

1. **파일 데이터는 JS↔Go 사이로 보내지 않는다.** 프론트는 로컬 경로·S3 키만 넘기고, 파일 I/O와 전송은 전부 Go에서 처리한다.
2. **목록은 페이지 단위로 스트리밍한다.** `ListObjectsV2` 1,000개 단위로 보내고, 프론트는 가상 스크롤로 렌더링한다.
3. **진행률 이벤트는 throttle한다.** 작업당 200ms(초당 5회) 이하로 보낸다.
4. **모든 장시간 작업은 취소 가능해야 한다.** `context.Context`를 끝까지 전달한다.
5. **S3 호환 서버를 1급으로 지원한다.**
   - 체크섬은 기본 `WhenRequired`로 둔다. 2025년 이후 SDK 기본값(`WhenSupported`)은 일부 호환 서버에서 업로드가 실패한다.
   - HTTP endpoint에서는 SDK가 페이로드 SHA-256 서명을 계산하므로, 업로드 시 CPU 사용량을 측정해 둔다.
   - `ListObjectsV2` 미지원 서버를 위해 v1 폴백을 둔다.
6. **비밀 키는 설정 파일에 저장하지 않는다.** OS 키체인에 저장한다. 키체인(Secret Service)이 없는 Linux 환경에서는 세션 동안 메모리에만 보관한다.

## 4. 빌드와 배포 구성

| 산출물 | 빌드 환경 | 비고 |
|---|---|---|
| Windows `.exe` 단일 파일 | Windows (CGO 불필요) | 1차 목표. 화면 리소스가 exe에 포함됨 |
| Rocky 10 실행 파일 | Docker `rockylinux/rockylinux:10` 컨테이너 + EPEL (`build/rocky10`) | `gtk4-devel`, `webkitgtk6.0-devel`, `gcc` 필요. `wails3 task build:rocky10` |

- 이 Windows PC에서도 Docker로 Linux 빌드가 가능하다. 실제 화면 확인은 Rocky 10 데스크톱 VM에서 한다.
- 사내 배포라 공개 코드 서명은 생략한다. Windows SmartScreen 경고가 문제가 되면 사내 인증서 서명을 검토한다.
- 업데이트: 새 exe로 덮어쓴다. 설정·프로필은 `%AppData%\S3Explorer`, Secret Key는 자격 증명 관리자에 있어 그대로 유지된다.
- 버전: `v<기준 버전>-<커밋 수>-<커밋 해시 8자리>` (예: `v1.0.0-4-141b59c5`). 빌드할 때 Taskfile이 git에서 계산해 넣고, 앱 상단에 표시된다.
  기준 버전은 `Taskfile.yml`의 `VERSION_BASE`와 `build/config.yml`의 `info.version`(exe 파일 속성)에 둔다.
- 실행 조건: WebView2 런타임. Windows 11과 업데이트된 Windows 10에는 기본 포함되어 있다.

## 5. 단계별 계획

### M0. 환경 준비 및 뼈대 (Windows)

- [x] Go 1.26.10 이상 설치 (1.27.4)
- [x] `wails3` CLI v3.1.0 설치, `wails3 doctor` 통과
- [x] `wails3 init`으로 React(TS) 템플릿 생성, 모바일(Android/iOS) 빌드 파일 제거
- [x] React 19.2 이상으로 업그레이드, Mantine 9 설치·테마(라이트/다크) 설정
- [x] git 저장소 초기화, `.gitignore`, `.gitattributes`(LF 고정)
- [x] 로컬 테스트용 S3 서버 `docker compose` (MinIO 공식 이미지 배포 중단으로 SeaweedFS 사용)

완료 기준: Windows에서 빈 창이 뜨고, Go 서비스 메서드 하나를 프론트에서 호출할 수 있다. → **완료 (2026-11-24)**

남은 정리 항목: `build/config.yml`의 회사명·제품 식별자(TODO 표시), 앱 아이콘(현재 Wails 기본 아이콘)

### M1. 연결 및 탐색 (MVP)

- [x] 연결 프로필 CRUD (3장 항목 전체), 연결 테스트
- [x] `~/.aws/credentials`, `~/.aws/config` 프로필 참조 (인증 방식 "AWS 프로필")
- [x] 버킷 목록 (사이드바 트리 + 본문)
- [x] 폴더식 탐색: `delimiter="/"`, 브레드크럼, 뒤로/앞으로/상위(Alt+←/→/↑), 새로고침(F5)
- [x] 객체 테이블: 이름, 크기, 수정일, 스토리지 클래스, 정렬, 현재 폴더 내 필터
- [x] 대량 목록: 1,000개 단위 페이지 연속 로딩(중지/이어서) + 가상 스크롤
- [x] 객체 속성 보기 (`HeadObject`: 메타데이터, ETag, Content-Type)
- [ ] `ListObjectsV2` 미지원 서버용 v1 폴백 (필요한 서버가 확인되면 추가)

완료 기준: AWS S3, SeaweedFS(HTTP, path-style), 사내 S3 호환 스토리지(HTTPS)에서 10만 개 객체가 있는 prefix를 끊김 없이 탐색할 수 있다.

확인 결과 (2026-11-24):

- SeaweedFS(HTTP, path-style): 10만 개 prefix 로드 3.6초, 정렬 반영 약 50ms, DOM 렌더링 행 44개(가상 스크롤), 맨 아래까지 스크롤 정상
- 연결 테스트: 잘못된 Secret Key → `SignatureDoesNotMatch` 한국어 안내, 올바른 키 → 성공
- **미확인**: AWS S3 실계정, 사내 S3 호환 스토리지(HTTPS·사용자 CA). 접속 정보가 준비되면 확인 필요

테스트 도구:

- `go run ./dev/seed`: 로컬 S3에 테스트 데이터(10만 개 포함) 생성
- `S3EXPLORER_WEBVIEW_DEBUG_PORT=9229`: 이 환경 변수를 주고 실행하면 WebView2 원격 디버깅 포트가 열려 화면 자동 테스트(CDP)가 가능

### M2. 전송

- [x] 업로드: 파일·폴더, 파일 대화상자와 드래그 앤 드롭 (빈 폴더는 `폴더/` 표시 객체로 생성)
- [x] 다운로드: 파일·폴더(prefix 재귀), 저장 위치 선택(마지막 위치 기억), 다중 선택(Ctrl/Shift/Ctrl+A)
- [x] 멀티파트 처리: 업로드는 직접 구현(파트 단위 진행률, 실패·취소 시 Abort), 다운로드는 `feature/s3/manager` Downloader. 파트 크기·병렬 수 설정
- [x] 전송 큐 패널: 진행률, 속도(바이트·파일), 남은 시간, 취소, 실패 재시도, 실패 목록
- [x] 충돌 처리: 덮어쓰기 / 건너뛰기 / 이름 바꾸기
- [x] 미완료 멀티파트 업로드 조회와 정리(abort)
- [x] 전송 중 창 닫기 확인, 다운로드는 임시 파일(`.s3x-partial`)에 받은 뒤 완료 시 이름 변경
- [x] Windows에서 쓸 수 없는 파일 이름 문자·예약 이름 치환, `..` 경로 차단

완료 기준: 10GB 단일 파일과 파일 1만 개 폴더의 업로드/다운로드가 성공하고, 중간에 취소해도 앱이 안정적이다.

확인 결과 (2026-11-25, 로컬 SeaweedFS):

- 앱 화면에서 1만 개 폴더 + 300MB 파일 드롭 업로드 → 다중 선택 다운로드: 1만 2개 모두 성공, 파일 해시 전부 일치, 빈 폴더 복원, 임시 파일 잔여 없음
- 업로드 163초 / 다운로드 28초 (동시 파일 4개 기준). 작은 파일 업로드는 테스트 서버의 PUT 지연(약 46ms)이 병목이며 앱 오버헤드는 없음(직접 호출과 같은 처리량, 동시 16개에서 초당 약 330개). 기본 동시 파일 수를 8로 올림
- 업로드·다운로드 중 취소: 미완료 멀티파트·로컬 임시 파일이 남지 않음 (통합 테스트)
- 10GB 단일 파일(`TestLargeFile`, 기본 설정 파트 16MiB × 동시 4): 업로드 49초(211 MiB/s, 640파트) / 다운로드 37초(276 MiB/s), SHA-256 일치. 테스트 파일이 반복 패턴이라 서버가 압축 저장했으므로 실제 데이터에서는 서버 디스크 속도에 따라 느려질 수 있음
- 화면에서 1만 개 업로드 중 취소 → 9,775개 취소 → 다시 시도 → 전부 완료
- **미확인**: AWS S3 실계정·사내 HTTPS 스토리지에서의 전송, 실제 마우스 드래그 앤 드롭(자동 테스트는 같은 Go 경로를 런타임 함수로 호출해 확인)

### M3. 객체·버킷 관리

- [x] 폴더 생성 (`prefix/` 0바이트 객체, 같은 이름 폴더·암묵적 폴더 중복 확인)
- [x] 삭제: 다중 선택, prefix 재귀 삭제(확인 대화상자), `DeleteObjects` 1,000개 단위 + 미지원 서버는 `DeleteObject` 병렬로 자동 전환
- [x] 이름 변경/이동/복사: `CopyObject`, 5GB 초과는 `UploadPartCopy` 병렬. 폴더 이름 바꾸기는 하위 전체 이동
- [x] 버킷 간 복사·이동 (같은 연결 안)
- [x] 메타데이터(Content-Type 등 + 사용자 메타데이터)·태그 편집. 메타데이터 변경 시 스토리지 클래스·SSE 유지
- [x] Presigned URL 생성 (15분~7일, 내려받기 강제 옵션, 클립보드 복사)
- [x] 버킷 생성/삭제 (이름 규칙 검사, 비어 있지 않은 버킷은 안내)
- [x] 우클릭 메뉴, 도구 모음 [새 폴더]·[작업]·[삭제], 단축키 Delete·F2
- [x] S3 URI 복사

확인 결과 (2026-11-25, 로컬 SeaweedFS):

- 앱 화면에서 새 폴더 → 드롭 업로드 → F2 이름 바꾸기 → 메타데이터·태그 편집 → 공유 URL(실제 GET 200, Cache-Control 반영) → 다른 버킷으로 폴더 복사 → 폴더 이름 바꾸기 → Delete 키 삭제 → 버킷 만들기·삭제까지 통과
- 통합 테스트: `+`·공백·한글 키 복사, 멀티파트 복사(한도를 낮춰 경로 검증), 메타데이터 교체·태그·Presign, 폴더 복사·이동·버킷 간 이동, 2,501개 삭제(약 3.5초), 비어 있지 않은 버킷 삭제 거부
- 호환성 처리: SeaweedFS는 `/`로 끝나는 키의 CopyObject를 지원하지 않아 폴더 표시 객체는 새로 생성. 안을 비워도 빈 디렉터리를 목록에 남기므로 폴더 삭제·이동 후 폴더 표시 키를 깊은 것부터 정리 (AWS에서는 영향 없음)
- **미확인**: 5GB를 넘는 실제 객체의 멀티파트 복사, 다른 연결(프로필) 사이 복사(미지원: 다운로드 후 업로드 필요)

### M4. Windows 배포 (수동)

- [x] 수동 배포로 결정: `wails3 build`로 만든 exe 하나를 나눠 준다. 설치 파일(NSIS)·내장 업데이터·CI는 제외
- [x] git 기반 버전 주입 (`v1.0.0-<커밋 수>-<해시 8자리>`), exe 파일 속성 버전 1.0.0
- [x] README에 릴리스 빌드·배포 절차 정리

확인 결과 (2026-11-25): 릴리스 빌드 exe(약 21MB)를 실행해 상단에 `v1.0.0-4-141b59c5`가 표시되는 것을 확인

- **남은 일**: 회사명·식별자(`build/config.yml`, `build/windows/info.json`의 `My Company`)는 정해지면 교체

### M5. Rocky Linux 10 지원

- [x] `rockylinux/rockylinux:10` + EPEL 빌드 컨테이너 (`build/rocky10`, `wails3 task build:rocky10`)
- [x] 배포 형태: Windows와 같이 실행 파일 하나를 수동 배포. RPM은 만들지 않음
- [x] 설치 안내 문서 (EPEL 활성화와 의존 패키지 설치, README)
- [ ] Rocky 10 데스크톱(VM 또는 실제 PC)에서 기능 확인 (GNOME, Wayland/X11, NVIDIA 환경 포함)

확인 결과 (2026-11-25, Docker 컨테이너):

- Rocky 10.3 + EPEL 컨테이너에서 빌드 성공 (실행 파일 약 21MB, 버전 `v1.0.0-5-3d712462`)
- 실행에 필요한 패키지는 `gtk4`(AppStream)와 `webkitgtk6.0`(EPEL)뿐. 나머지 라이브러리는 이 둘의 의존성으로 함께 설치됨
- 헤드리스 Wayland(weston) 화면에서 앱 실행: 화면·한글 글꼴·버전 표시 정상, 키체인(Secret Service)이 없을 때 안내 표시 확인
- 컨테이너에서 S3 통합 테스트(목록·전송·복사·삭제·프로필) 통과
- 컨테이너 안에서는 WebKit 샌드박스(bubblewrap)가 네임스페이스를 만들지 못해 `WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1`로 확인함. 실제 데스크톱에서는 필요 없음
- NVIDIA GPU에서 빈 창 문제는 Wails가 NVIDIA를 감지하면 `WEBKIT_DISABLE_DMABUF_RENDERER=1`을 자동 설정해 처리함
- **미확인**: 실제 Rocky 10 데스크톱(GNOME, X11/Wayland, NVIDIA)에서의 조작, 파일 드롭, GNOME 키링 저장

### M6. 고급 기능 (버전 관리부터 진행)

- [x] 버전 관리
  - 객체 버전 기록: 버전 목록(현재 버전·삭제 표시 구분), 이 버전 다운로드, 이 버전으로 복원(복사해 새 현재 버전), 버전·삭제 표시 영구 삭제
  - 삭제된 항목: 현재 위치 아래(하위 폴더 포함)에서 현재 버전이 삭제 표시인 객체를 찾아 골라 되살리기(삭제 표시 제거)
  - 버킷 정보에서 버전 관리 켜기 / 일시 중지
  - 진입점: 파일 우클릭·작업 메뉴의 "버전 기록…", 객체 정보의 [버전 기록], 도구 모음·빈 곳·폴더 우클릭의 "삭제된 항목"
- [x] 버킷 설정 편집: 버킷 정보의 정책·CORS·수명 주기 칸 [편집] → JSON 편집기
  - 형식은 AWS CLI(`get-bucket-cors`, `get-bucket-lifecycle-configuration`, `get-bucket-policy`) 출력과 같음. [예시 넣기]·[정리]·[설정 삭제], 내용을 비우고 저장해도 삭제
  - 저장 전 검사: JSON 형식(줄 번호 표시), 모르는 항목 이름(오타), CORS 메서드·필수 항목, 수명 주기 Status·동작, 정책 Statement
  - 버킷 정보 조회에서 `NoSuchConfiguration`·`NoSuchPolicyConfiguration` 등 "NoSuch…" 코드(버킷 없음 제외)와 404는 "설정 안 됨"으로 표시 (S3 호환 스토리지 대응)
- [x] 스토리지 클래스 변경 (ACL 보기는 객체 정보에 있음)
  - 파일·폴더 우클릭, 작업 메뉴의 "스토리지 클래스 변경…": AWS 클래스 목록(설명 포함) + 직접 입력(호환 스토리지용), GLACIER·DEEP_ARCHIVE는 복원 필요 경고
  - 전송 큐에서 처리(폴더는 하위 전체, 진행률·취소·재시도). 같은 키에 서버 측 복사, 메타데이터·암호화 유지, 5GB 초과는 멀티파트 복사, 이미 같은 클래스면 건너뜀
- [x] 탭 기반 다중 위치 탐색
  - 탭마다 위치와 뒤로/앞으로 기록을 따로 가짐. 탭 제목은 폴더·버킷·연결 이름, 마우스를 올리면 전체 경로
  - 새 탭: [+] 버튼·Ctrl+T(현재 위치 복제), 버킷·폴더 우클릭 "새 탭에서 열기", 사이드바 연결·버킷 가운데 클릭
  - 닫기: 탭의 X·가운데 클릭·Ctrl+W (마지막 탭은 닫지 않음). 이동: Ctrl+Tab / Ctrl+Shift+Tab
  - 탭을 바꾸면 그 위치의 목록을 다시 불러옴(탭별 목록 캐시 없음). 앱을 다시 켜면 탭은 하나로 시작
- [x] 요청 로그 뷰어 (요청/응답 디버깅용)
  - 모든 S3 클라이언트에 SDK 미들웨어를 붙여 HTTP 시도마다 기록(재시도 포함): 작업 이름·메서드·URL·상태·시간·크기·요청 ID·오류 코드·요청/응답 헤더. 본문은 기록하지 않음
  - 최근 2,000건을 메모리에만 보관. Authorization 서명·세션 토큰·SSE-C 키·Presigned URL 서명은 가림
  - 머리글 [요청 로그] 버튼: 실시간(1초) 갱신, 찾기, 오류만, 행을 누르면 헤더 상세·JSON 복사, 지우기
- [x] 버킷 정보 나머지 항목 편집 (입력 창)
  - 기본 암호화(설정 안 함·SSE-S3·SSE-KMS·DSSE-KMS, KMS 키, 버킷 키), 객체 잠금(켜기 경고·버전 관리 필요, 기본 보존 GOVERNANCE/COMPLIANCE 일·년), 퍼블릭 액세스 차단(네 항목·모두 차단·설정 삭제), 태그(최대 50개)
- [x] 버킷 서버 액세스 로그·복제 규칙·인벤토리
  - 버킷 정보에 요약 표시(로그 대상 버킷·접두어 / 복제 역할·규칙별 상태·Prefix·대상 / 인벤토리 ID·상태·대상·형식·주기)
  - 서버 액세스 로그: 입력 창(대상 버킷·접두어, 로그 끄기)
  - 복제: JSON 편집기(get-bucket-replication 형식). Role 필수 안내, Filter·DeleteMarkerReplication·Priority 기본값 채움
  - 인벤토리: 설정 전체를 목록 JSON으로 편집. 저장 시 목록의 설정은 저장, 목록에서 뺀 Id는 삭제. IsEnabled·버전·주기 기본값 채움
  - 복제 설정이 없을 때의 `ReplicationConfigurationNotFoundError`는 "설정 안 됨"으로 표시
- [x] 객체 정보 위쪽 버튼 정리: 칸마다 [편집]이 생겨 중복된 [메타데이터 편집]·[태그 편집]을 빼고 [공유 URL]·[버전 기록]만 남김
- [x] 객체 정보 항목 편집
  - 일반 → 스토리지 클래스 변경, 콘텐츠 헤더·사용자 메타데이터 → 메타데이터 편집, 태그 → 태그 편집 (기존 창 연결)
  - 암호화: 같은 키에 다시 복사(메타데이터는 원본 값 그대로 REPLACE로 보내 호환 스토리지에서도 "변경"으로 인정), SSE-C 객체는 막음
  - 객체 잠금: 보존 모드·기한(GOVERNANCE 단축·해제 시 우회 옵션), 법적 보존 켜기/끄기
  - ACL: 미리 정의된 ACL(canned ACL) 선택
  - 체크섬은 업로드 때 정해지는 값이라 편집하지 않음
- [x] 사이드바는 연결만 표시 (버킷 목록은 오른쪽 화면에서). 버킷 안에 있어도 해당 연결을 강조

확인 결과 (2026-11-25, 로컬 SeaweedFS):

- 앱 화면에서 버전 기록(2개) → 이전 버전 복원(3개, 현재 크기 변경) → 가장 오래된 버전 다운로드(내용 일치) → Delete 키 삭제 → 삭제된 항목에서 되살리기(목록에 다시 나타남) → 버전 관리 일시 중지·다시 켜기까지 통과
- 통합 테스트: 접두어만 같은 키 제외, `+`·공백·한글 키의 버전 복원(`CopySource`에 `?versionId=`), 5GB 초과 버전 복원 경로(한도를 낮춰 멀티파트 복사), 삭제 표시·되살리기·버전 영구 삭제, 버전 지정 다운로드(파트 나눠 받기 포함)
- 삭제된 항목 찾기는 버전 목록을 훑으므로 최대 20만 개까지만 확인하고, 넘으면 하위 폴더에서 다시 열도록 안내
- **미확인**: AWS S3 실계정, MFA Delete·객체 잠금이 걸린 버전 삭제(서버 오류 메시지를 그대로 안내)
- 로그·복제·인벤토리: 로컬 SeaweedFS는 세 설정의 저장을 지원하지 않음(501 NotImplemented, 조회는 "설정 안 됨"). 앱 화면에서 세 칸 표시와 편집 창, 저장 시 "지원하지 않는 기능" 안내 확인. 요청 내용은 가짜 S3 서버 단위 테스트로 확인(인벤토리 추가·교체·삭제 차이 반영, 복제 기본값·Role 검사, 로그 켜기·끄기 본문). **미확인**: 실제 지원 스토리지(AWS 등)에서 저장·적용
- 버킷·객체 설정 편집: 앱 화면에서 버킷 태그·퍼블릭 액세스 차단(모두 차단)·기본 암호화(AES256 → 삭제) 저장과 반영, 버전 관리 꺼진 버킷의 객체 잠금 켜기 막힘, 객체 ACL 변경, 객체 암호화(지정 안 함) 변경, 일반 칸 [클래스 변경]으로 스토리지 클래스 창 열기 확인. 퍼블릭 액세스 차단이 켜진 버킷에서 public-read ACL은 서버가 AccessDenied로 거부(정상)
  - SeaweedFS 한계: SSE-S3 암호화(일반 업로드도 500, KMS 미구성), 잠금 안 된 버킷의 법적 보존(InvalidRequest, 정상), 빈 Retention으로 보존 해제(우회 헤더를 붙여도 InvalidRequest). 객체 잠금 켜기·기본 보존·객체 보존 설정·법적 보존 켜기는 됨
- 요청 로그: 앱 화면에서 버킷 정보 조회 후 로그에 작업 12종 기록, 오류만(404 7건, 오류 코드 표시), 상세에서 Authorization 서명 가림, 실시간 추가, 지우기 확인. 단위 테스트(httptest)로 성공·404 기록, 헤더·토큰 가림, 원형 버퍼 확인
- 탭: 앱 화면에서 버킷 우클릭 새 탭 → 폴더 이동 → 탭 전환 후 위치·뒤로 기록 유지 → Ctrl+T·W·Tab(실제 키 입력으로도 확인, 마지막 탭 Ctrl+W는 무시) → 사이드바 가운데 클릭 → X로 닫기까지 통과
- 스토리지 클래스 변경: 앱 화면에서 폴더 우클릭 → STANDARD_IA → 하위 파일 2개 모두 반영(전송 패널 "클래스 변경 → STANDARD_IA 완료"), 파일 하나는 현재 클래스 표시·GLACIER 경고 확인. 통합 테스트로 메타데이터 유지·같은 클래스 건너뛰기·되돌리기·멀티파트 경로 확인
- 버킷 설정 편집: 앱 화면에서 CORS(잘못된 메서드·JSON 형식 오류 표시 → 예시 저장) → 수명 주기 → 정책 저장 → 다시 열어 [설정 삭제]까지 통과. SeaweedFS에서 세 설정 모두 저장·조회·삭제 가능

## 6. UI 라이브러리

**결정: Mantine 9** (2026-11-24)

화면 부품별 사용 계획:

| 화면 | 사용할 부품 |
|---|---|
| 버킷/폴더 트리 | `Tree` |
| 객체 목록 | `Table` + TanStack Virtual (가상 스크롤) |
| 우클릭 메뉴 | `mantine-contextmenu` |
| 연결 프로필 편집 | `Modal` + `@mantine/form` |
| 업로드 드래그 앤 드롭 영역 | `@mantine/dropzone` (실제 파일 경로는 Wails 파일 드롭 이벤트로 받음) |
| 전송 진행률 | `Progress`, `Drawer` |
| 알림·확인 대화상자 | `@mantine/notifications`, `@mantine/modals` |

검토했던 후보:

UI 라이브러리는 버튼, 대화상자, 메뉴, 트리, 테이블 같은 화면 부품을 제공한다. S3 브라우저에 필요한 부품은 트리(버킷/폴더), 테이블(객체 목록), 우클릭 메뉴, 대화상자, 알림, 진행률 바, 폼이다.

| 후보 | 특징 | 장점 | 단점 |
|---|---|---|---|
| **Mantine** (추천) | 올인원 React 컴포넌트 라이브러리 | 필요한 부품(트리, 메뉴, 모달, 알림, 진행률, 폼)이 거의 다 있음. 설정이 단순하고 문서가 좋음 | 기본 디자인이 무난한 편 |
| Ant Design | 기업용 관리 화면에 특화 | 테이블·트리·업로드·폼이 가장 풍부함. 관리 도구 느낌을 빠르게 냄 | 번들이 크고 디자인을 바꾸기 어려움 |
| Tailwind + shadcn/ui | 스타일 도구(Tailwind)와 복사해서 쓰는 컴포넌트(shadcn) 조합 | 디자인 자유도가 가장 높음 | 트리 등 일부 부품은 직접 만들어야 해서 초기 작업이 많음 |

## 7. 테스트 전략

- **Go 단위 테스트**: 전송 큐, 경로/키 변환, 프로필 저장 (Wails 없이 실행)
- **Go 통합 테스트**: SeaweedFS 컨테이너(testcontainers-go)를 대상으로 목록·업로드·다운로드·삭제. HTTP와 path-style 조합 포함
- **호환성 테스트**: AWS S3 실계정, 사내 S3 호환 스토리지(HTTP/HTTPS)
- **프론트 테스트**: Vitest (스토어, 유틸)
- **수동 확인 매트릭스**: Windows 10, Windows 11, Rocky 10

## 8. 리스크와 대응

| 리스크 | 대응 |
|---|---|
| Wails v3가 출시 직후라 버그 가능성 있음 | v3.1.x 고정, 업그레이드 시 릴리스 노트 확인 |
| Rocky 10에서 WebKitGTK가 EPEL에만 있음 | 사내 EPEL 사용 가능 여부를 먼저 확인. 불가하면 사내 미러에 해당 패키지만 반입하는 방안 검토 |
| Linux NVIDIA 독점 드라이버에서 빈 창 문제 (WebKitGTK DMA-BUF 버그) | Wails v3가 NVIDIA를 감지하면 `WEBKIT_DISABLE_DMABUF_RENDERER=1`을 자동 설정. 그래도 문제가 있으면 직접 설정해 실행 |
| S3 호환 서버별 동작 차이 (체크섬, ListObjectsV2 미지원 등) | 프로필별 호환 옵션 제공, ListObjects v1 폴백 |
| 사내 CA 인증서 | 프로필에 CA 파일 지정 옵션, 최후 수단으로 TLS 검증 건너뛰기 |
| Linux에 키체인(Secret Service)이 없는 환경 | 키 저장을 생략하고 세션 동안만 메모리에 보관 |

## 9. 남은 확인 사항

1. **사내 EPEL 사용 가능 여부**: Rocky 10 지원의 전제 조건 (M5 전까지)
2. ~~CI 환경~~: 수동 배포로 결정해 CI는 두지 않음 (2026-11-25)
