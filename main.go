package main

import (
	"embed"
	"log"
	"os"
	"strconv"

	"github.com/wailsapp/wails/v3/pkg/application"

	"s3-explorer/internal/buildinfo"
	"s3-explorer/internal/services"
)

// frontend/dist의 빌드 결과물을 실행 파일에 포함한다.
//
//go:embed all:frontend/dist
var assets embed.FS

func main() {
	backend, err := services.NewBackend()
	if err != nil {
		log.Fatalf("초기화 실패: %v", err)
	}

	app := application.New(application.Options{
		Name:        buildinfo.AppName,
		Description: "S3 and S3-compatible storage explorer",
		Services: []application.Service{
			application.NewService(&services.SystemService{}),
			application.NewService(services.NewProfileService(backend)),
			application.NewService(services.NewBrowserService(backend)),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Windows: application.WindowsOptions{
			AdditionalBrowserArgs: webviewDebugArgs(),
		},
	})

	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            buildinfo.AppName,
		Width:            1280,
		Height:           800,
		MinWidth:         900,
		MinHeight:        600,
		BackgroundColour: application.NewRGB(255, 255, 255),
		URL:              "/",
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
