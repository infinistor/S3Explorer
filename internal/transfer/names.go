package transfer

import (
	"runtime"
	"strings"

	"s3-explorer/internal/browser"
)

// windowsReserved는 Windows에서 파일 이름으로 쓸 수 없는 장치 이름이다.
var windowsReserved = map[string]bool{
	"CON": true, "PRN": true, "AUX": true, "NUL": true,
	"COM1": true, "COM2": true, "COM3": true, "COM4": true, "COM5": true, "COM6": true, "COM7": true, "COM8": true, "COM9": true,
	"LPT1": true, "LPT2": true, "LPT3": true, "LPT4": true, "LPT5": true, "LPT6": true, "LPT7": true, "LPT8": true, "LPT9": true,
}

// sanitizeName은 경로 구성 요소 하나를 현재 OS에서 쓸 수 있는 이름으로 바꾼다.
func sanitizeName(name string) string {
	if runtime.GOOS != "windows" {
		return strings.ReplaceAll(name, "\x00", "_")
	}
	var sb strings.Builder
	for _, r := range name {
		if r < 32 || strings.ContainsRune(`<>:"\|?*`, r) {
			sb.WriteByte('_')
		} else {
			sb.WriteRune(r)
		}
	}
	s := strings.TrimRight(sb.String(), " .") // Windows는 끝의 공백·마침표를 허용하지 않음
	if s == "" {
		s = "_"
	}
	base := s
	if i := strings.IndexByte(base, '.'); i >= 0 {
		base = base[:i]
	}
	if windowsReserved[strings.ToUpper(base)] {
		s = "_" + s
	}
	return s
}

func describe(err error) string {
	if err == nil {
		return ""
	}
	return browser.Describe(err).Error()
}
