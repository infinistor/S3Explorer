// Package services는 프론트엔드에 노출되는 Wails 서비스를 모아 둔다.
// Wails에 의존하는 코드는 이 패키지까지만 두고, 실제 로직은 internal의 다른 패키지에 둔다.
package services

import (
	"runtime"

	"s3-explorer/internal/buildinfo"
	"s3-explorer/internal/i18n"
)

// SystemInfo는 앱과 실행 환경 정보다.
type SystemInfo struct {
	AppName   string `json:"appName"`
	Version   string `json:"version"`
	GoVersion string `json:"goVersion"`
	OS        string `json:"os"`
	Arch      string `json:"arch"`
}

// SystemService는 앱 정보 조회 등 시스템 관련 기능을 제공한다.
type SystemService struct{}

// Info는 앱 이름, 버전, 실행 환경 정보를 반환한다.
func (s *SystemService) Info() SystemInfo {
	return SystemInfo{
		AppName:   buildinfo.AppName,
		Version:   buildinfo.Version,
		GoVersion: runtime.Version(),
		OS:        runtime.GOOS,
		Arch:      runtime.GOARCH,
	}
}

// SetLanguage는 Go 쪽 메시지(오류·안내)의 언어를 바꾼다. 프런트가 시작할 때와 설정을 바꿀 때 실제 화면 언어("ko"/"en"/"ja"/"zh-CN"/"zh-TW")로 알려 준다.
func (s *SystemService) SetLanguage(lang string) {
	i18n.SetLang(lang)
}
