// Package i18n은 사용자에게 보여 줄 Go 쪽 메시지(오류·안내)를 현재 화면 언어로 바꾼다.
//
// 한국어 문구 자체를 키로 쓴다. 영어 번역은 en/*.json(한국어 → 영어)에 두고,
// 번역이 없으면 한국어를 그대로 돌려준다. 화면 언어는 프런트가 SetLang으로 알려 준다.
//
// 사용법:
//   - i18n.T("연결을 찾을 수 없습니다")                 // 문자열
//   - i18n.Errorf("%s 저장 실패: %w", name, err)         // fmt.Errorf와 같음(형식 문자열이 키)
//   - i18n.New("이름을 입력하세요")                      // errors.New와 같음
//   - var ErrX = i18n.Lazy("…")                         // 패키지 변수(오류 값): Error()를 부를 때 번역
//   - i18n.K("…")                                       // 표(map 등)에 넣어 두고 쓸 때 T로 바꾸는 문구 표시
package i18n

import (
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"sync/atomic"
)

// 지원 언어
const (
	Korean  = "ko"
	English = "en"
)

//go:embed en/*.json
var enFiles embed.FS

var (
	lang atomic.Value // string
	en   = map[string]string{}
)

func init() {
	lang.Store(Korean)
	entries, err := fs.Glob(enFiles, "en/*.json")
	if err != nil {
		panic(err)
	}
	for _, name := range entries {
		data, err := enFiles.ReadFile(name)
		if err != nil {
			panic(err)
		}
		var m map[string]string
		if err := json.Unmarshal(data, &m); err != nil {
			panic(fmt.Sprintf("i18n: %s 형식 오류: %v", name, err)) // i18n:ignore
		}
		for k, v := range m {
			en[k] = v
		}
	}
}

// SetLang은 메시지 언어를 바꾼다. 모르는 값이면 한국어로 둔다.
func SetLang(l string) {
	if l != English {
		l = Korean
	}
	lang.Store(l)
}

// Lang은 현재 메시지 언어다.
func Lang() string { return lang.Load().(string) }

// T는 한국어 문구를 현재 언어로 바꾼다.
func T(ko string) string {
	if Lang() == English {
		if v, ok := en[ko]; ok && v != "" {
			return v
		}
	}
	return ko
}

// K는 번역할 문구임을 표시만 한다(그대로 반환). 표에 넣어 두고 쓸 때 T로 바꾼다.
func K(ko string) string { return ko }

// Sprintf는 형식 문자열을 번역한 뒤 fmt.Sprintf를 적용한다.
func Sprintf(ko string, a ...any) string { return fmt.Sprintf(T(ko), a...) }

// Errorf는 형식 문자열을 번역한 뒤 fmt.Errorf를 적용한다(%w 사용 가능).
func Errorf(ko string, a ...any) error { return fmt.Errorf(T(ko), a...) }

// New는 번역한 메시지로 오류를 만든다.
func New(ko string) error { return errors.New(T(ko)) }

// lazyError는 Error()를 부를 때 번역하는 오류다. 같은 문구면 같은 값이라 errors.Is로 비교할 수 있다.
type lazyError string

func (e lazyError) Error() string { return T(string(e)) }

// Lazy는 패키지 변수로 두는 오류 값을 만든다. 메시지는 쓰일 때의 언어로 나온다.
func Lazy(ko string) error { return lazyError(ko) }
