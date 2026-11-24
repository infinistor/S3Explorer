package main

import (
	"embed"
	"log"

	"github.com/wailsapp/wails/v3/pkg/application"

	"s3-explorer/internal/buildinfo"
	"s3-explorer/internal/services"
)

// frontend/dist의 빌드 결과물을 실행 파일에 포함한다.
//
//go:embed all:frontend/dist
var assets embed.FS

func main() {
	app := application.New(application.Options{
		Name:        buildinfo.AppName,
		Description: "S3 and S3-compatible storage explorer",
		Services: []application.Service{
			application.NewService(&services.SystemService{}),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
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
