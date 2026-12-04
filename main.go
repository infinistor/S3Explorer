package main

import (
	"embed"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"sync/atomic"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"s3-explorer/internal/buildinfo"
	"s3-explorer/internal/i18n"
	"s3-explorer/internal/services"
	"s3-explorer/internal/settings"
	"s3-explorer/internal/transfer"
)

// frontend/dist의 빌드 결과물을 실행 파일에 포함한다.
//
//go:embed all:frontend/dist
var assets embed.FS

// appIcon은 앱 아이콘이다. Linux에서 창·작업 표시줄 아이콘으로 쓰인다(Windows는 exe 리소스의 icon.ico).
//
//go:embed build/appicon.png
var appIcon []byte

func init() {
	// 바인딩 생성기가 이벤트 데이터 타입을 TS로 만들도록 등록한다.
	application.RegisterEvent[transfer.Snapshot](services.TransferUpdateEvent)
	application.RegisterEvent[[]string](services.FilesDroppedEvent)
}

func main() {
	backend, err := services.NewBackend()
	if err != nil {
		log.Fatalf("초기화 실패: %v", err) // i18n:ignore 시작 전 콘솔 로그
	}
	settingsPath, err := settings.DefaultPath()
	if err != nil {
		log.Fatalf("초기화 실패: %v", err) // i18n:ignore 시작 전 콘솔 로그
	}
	cfg := settings.Open(settingsPath)
	// 언어를 직접 고른 경우 프런트가 알려 주기 전에도 Go 메시지를 그 언어로 낸다(시스템 언어는 프런트가 정해 알려 줌)
	if l := cfg.Get().Language; l != settings.LanguageSystem {
		i18n.SetLang(string(l))
	}

	var app *application.App
	transfers := services.NewTransferManager(backend, cfg, func(s transfer.Snapshot) {
		if app != nil {
			app.Event.Emit(services.TransferUpdateEvent, s)
		}
	})
	defer transfers.Close()

	app = application.New(application.Options{
		Name:        buildinfo.AppName,
		Description: "S3 and S3-compatible storage explorer",
		Icon:        appIcon,
		Services: []application.Service{
			application.NewService(&services.SystemService{}),
			application.NewService(services.NewProfileService(backend)),
			application.NewService(services.NewBrowserService(backend)),
			application.NewService(services.NewTransferService(transfers, cfg)),
			application.NewService(services.NewObjectService(backend, cfg)),
			application.NewService(services.NewSettingsService(cfg)),
			application.NewService(&services.LogService{}),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Windows: application.WindowsOptions{
			AdditionalBrowserArgs: webviewDebugArgs(),
			WebviewUserDataPath:   webviewDebugDataPath(),
		},
	})

	win := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            buildinfo.AppName,
		Width:            1280,
		Height:           800,
		MinWidth:         900,
		MinHeight:        600,
		BackgroundColour: application.NewRGB(255, 255, 255),
		URL:              "/",
		EnableFileDrop:   true, // data-file-drop-target 요소에 파일을 놓으면 WindowFilesDropped 발생
	})

	win.OnWindowEvent(events.Common.WindowFilesDropped, func(e *application.WindowEvent) {
		if files := e.Context().DroppedFiles(); len(files) > 0 {
			app.Event.Emit(services.FilesDroppedEvent, files)
		}
	})

	// 전송 중에 창을 닫으면 확인한다.
	var confirmedQuit atomic.Bool
	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if confirmedQuit.Load() {
			return
		}
		n := transfers.ActiveCount()
		if n == 0 {
			return
		}
		e.Cancel()
		dlg := app.Dialog.Question().
			SetTitle(i18n.T("전송 중")).
			SetMessage(i18n.Sprintf("진행 중인 전송이 %d건 있습니다. 종료하면 전송이 취소됩니다. 종료할까요?", n)).
			AttachToWindow(win)
		dlg.AddButton(i18n.T("종료")).OnClick(func() {
			confirmedQuit.Store(true)
			transfers.Close()
			app.Quit()
		})
		stay := dlg.AddButton(i18n.T("계속 전송"))
		dlg.SetDefaultButton(stay).SetCancelButton(stay)
		dlg.Show()
	})

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}

// webviewDebugArgs는 S3EXPLORER_WEBVIEW_DEBUG_PORT 환경 변수가 있을 때만
// WebView2 원격 디버깅 포트를 연다. 화면 자동 테스트용이며 평소에는 비활성이다.
func webviewDebugArgs() []string {
	port := os.Getenv("S3EXPLORER_WEBVIEW_DEBUG_PORT")
	if _, err := strconv.Atoi(port); err != nil {
		return nil
	}
	return []string{"--remote-debugging-port=" + port}
}

// webviewDebugDataPath는 화면 자동 테스트 때 WebView2 데이터 폴더를 따로 쓴다.
// 같은 데이터 폴더를 쓰는 앱이 이미 실행 중이면 WebView2가 그 브라우저 프로세스를 함께 써서
// 디버깅 포트 인자가 무시되기 때문이다. 평소에는 빈 값(기본 위치)이다.
func webviewDebugDataPath() string {
	if webviewDebugArgs() == nil {
		return ""
	}
	return filepath.Join(os.TempDir(), "s3explorer-webview-debug")
}
