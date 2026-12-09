// Package settings는 앱 설정(전송 병렬 수, 파트 크기 등)을 JSON 파일에 저장한다.
package settings

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"s3-explorer/internal/i18n"
)

// Conflict는 대상에 같은 이름이 이미 있을 때의 처리 방식이다.
type Conflict string

const (
	ConflictOverwrite Conflict = "overwrite" // 덮어쓰기
	ConflictSkip      Conflict = "skip"      // 건너뛰기
	ConflictRename    Conflict = "rename"    // "이름 (1).ext" 형식으로 새 이름 사용
)

// DetailPosition은 버킷·객체 상세 정보 패널의 위치다.
type DetailPosition string

const (
	DetailRight  DetailPosition = "right"  // 오른쪽 사이드바
	DetailBottom DetailPosition = "bottom" // 목록 아래
)

// PreviewMode는 상세 정보 패널의 미리보기 방식이다.
type PreviewMode string

const (
	PreviewAuto   PreviewMode = "auto"   // 파일을 고르면 바로 받아 보여 줌
	PreviewManual PreviewMode = "manual" // [미리보기]를 눌러야 받음
)

// Settings는 사용자 설정이다.
type Settings struct {
	FileConcurrency int      `json:"fileConcurrency"` // 동시에 전송할 파일 수
	PartConcurrency int      `json:"partConcurrency"` // 파일 하나당 동시 파트 수
	PartSizeMiB     int      `json:"partSizeMiB"`     // 멀티파트 파트 크기(MiB). 이보다 큰 파일은 멀티파트로 전송
	DefaultConflict Conflict `json:"defaultConflict"` // 전송 시작 대화상자의 기본 선택
	LastDownloadDir string   `json:"lastDownloadDir"` // 마지막으로 고른 다운로드 폴더

	DetailPosition  DetailPosition `json:"detailPosition"`  // 상세 정보 패널 위치
	PreviewMode     PreviewMode    `json:"previewMode"`     // 미리보기 방식
	PreviewLimitMiB int            `json:"previewLimitMiB"` // 이미지·PDF를 바로 받을 최대 크기(MiB)

	Language Language `json:"language"` // 화면 언어. 비어 있으면 시스템 언어를 따른다
}

// Language는 화면 언어 설정이다.
type Language string

const (
	LanguageSystem             Language = ""      // 시스템 언어(한국어·일본어·중국어가 아니면 영어)
	LanguageKorean             Language = "ko"    // 한국어
	LanguageEnglish            Language = "en"    // 영어
	LanguageJapanese           Language = "ja"    // 일본어
	LanguageChineseSimplified  Language = "zh-CN" // 중국어 간체
	LanguageChineseTraditional Language = "zh-TW" // 중국어 번체
)

// 범위 제한
const (
	MinConcurrency = 1
	MaxConcurrency = 16
	MinPartSizeMiB = 5 // S3 멀티파트 최소 파트 크기
	MaxPartSizeMiB = 512

	MinPreviewLimitMiB = 1
	MaxPreviewLimitMiB = 200
)

// Default는 기본 설정이다.
func Default() Settings {
	return Settings{
		FileConcurrency: 8,
		PartConcurrency: 4,
		PartSizeMiB:     16,
		DefaultConflict: ConflictOverwrite,
		DetailPosition:  DetailRight,
		PreviewMode:     PreviewAuto,
		PreviewLimitMiB: 20,
	}
}

// Normalize는 비어 있거나 범위를 벗어난 값을 보정한다.
func (s *Settings) Normalize() {
	d := Default()
	clamp := func(v, lo, hi, def int) int {
		if v == 0 {
			return def
		}
		return max(lo, min(hi, v))
	}
	s.FileConcurrency = clamp(s.FileConcurrency, MinConcurrency, MaxConcurrency, d.FileConcurrency)
	s.PartConcurrency = clamp(s.PartConcurrency, MinConcurrency, MaxConcurrency, d.PartConcurrency)
	s.PartSizeMiB = clamp(s.PartSizeMiB, MinPartSizeMiB, MaxPartSizeMiB, d.PartSizeMiB)
	switch s.DefaultConflict {
	case ConflictOverwrite, ConflictSkip, ConflictRename:
	default:
		s.DefaultConflict = d.DefaultConflict
	}
	switch s.DetailPosition {
	case DetailRight, DetailBottom:
	default:
		s.DetailPosition = d.DetailPosition
	}
	switch s.PreviewMode {
	case PreviewAuto, PreviewManual:
	default:
		s.PreviewMode = d.PreviewMode
	}
	s.PreviewLimitMiB = clamp(s.PreviewLimitMiB, MinPreviewLimitMiB, MaxPreviewLimitMiB, d.PreviewLimitMiB)
	switch s.Language {
	case LanguageSystem, LanguageKorean, LanguageEnglish, LanguageJapanese, LanguageChineseSimplified, LanguageChineseTraditional:
	default:
		s.Language = LanguageSystem
	}
}

// PartSize는 파트 크기를 바이트로 반환한다.
func (s Settings) PartSize() int64 { return int64(s.PartSizeMiB) << 20 }

// Store는 settings.json 파일 저장소다.
type Store struct {
	mu   sync.Mutex
	path string
	cur  Settings
}

// DefaultPath는 사용자 설정 디렉터리 아래 settings.json 경로다.
func DefaultPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "S3Explorer", "settings.json"), nil
}

// Open은 파일을 읽는다. 없거나 깨졌으면 기본값으로 시작한다.
func Open(path string) *Store {
	s := &Store{path: path, cur: Default()}
	if data, err := os.ReadFile(path); err == nil {
		var loaded Settings
		if json.Unmarshal(data, &loaded) == nil {
			loaded.Normalize()
			s.cur = loaded
		}
	}
	return s
}

// Get은 현재 설정을 반환한다.
func (s *Store) Get() Settings {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cur
}

// Save는 설정을 보정해 저장하고 저장된 값을 반환한다.
func (s *Store) Save(v Settings) (Settings, error) {
	v.Normalize()
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return Settings{}, err
	}
	data = append(data, '\n')

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return Settings{}, i18n.Errorf("설정 디렉터리 생성 실패: %w", err)
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return Settings{}, i18n.Errorf("설정 저장 실패: %w", err)
	}
	if err := os.Rename(tmp, s.path); err != nil {
		_ = os.Remove(tmp)
		return Settings{}, i18n.Errorf("설정 저장 실패: %w", err)
	}
	s.cur = v
	return v, nil
}

// Update는 현재 설정에 fn을 적용해 저장한다.
func (s *Store) Update(fn func(*Settings)) (Settings, error) {
	v := s.Get()
	fn(&v)
	return s.Save(v)
}

// ErrInvalidConflict는 알 수 없는 충돌 처리 방식이다.
var ErrInvalidConflict = i18n.Lazy("알 수 없는 충돌 처리 방식")

// ValidConflict는 충돌 처리 방식 값을 검사한다.
func ValidConflict(c Conflict) error {
	switch c {
	case ConflictOverwrite, ConflictSkip, ConflictRename:
		return nil
	}
	return fmt.Errorf("%w: %q", ErrInvalidConflict, c)
}
