package profile

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/google/uuid"
)

// fileFormat은 profiles.json의 최상위 구조다.
type fileFormat struct {
	Version  int       `json:"version"`
	Profiles []Profile `json:"profiles"`
}

const fileVersion = 1

// Store는 프로필 목록을 JSON 파일에 저장한다. 여러 고루틴에서 안전하게 쓸 수 있다.
type Store struct {
	mu       sync.Mutex
	path     string
	secrets  SecretStore
	profiles []Profile
}

// DefaultPath는 OS별 사용자 설정 디렉터리 아래의 profiles.json 경로다.
// Windows: %AppData%\S3Explorer\profiles.json, Linux: ~/.config/S3Explorer/profiles.json
func DefaultPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "S3Explorer", "profiles.json"), nil
}

// Open은 path의 파일을 읽어 Store를 만든다. 파일이 없으면 빈 목록으로 시작한다.
func Open(path string, secrets SecretStore) (*Store, error) {
	s := &Store{path: path, secrets: secrets}
	data, err := os.ReadFile(path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		return s, nil
	case err != nil:
		return nil, fmt.Errorf("프로필 파일 읽기 실패: %w", err)
	}
	var f fileFormat
	if err := json.Unmarshal(data, &f); err != nil {
		return nil, fmt.Errorf("프로필 파일 형식 오류(%s): %w", path, err)
	}
	s.profiles = f.Profiles
	return s, nil
}

// Secrets는 Secret Key 저장소를 반환한다.
func (s *Store) Secrets() SecretStore { return s.secrets }

// List는 이름순으로 정렬된 프로필 목록 사본을 반환한다.
func (s *Store) List() []Profile {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := append([]Profile(nil), s.profiles...)
	sort.SliceStable(out, func(i, j int) bool {
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out
}

// Get은 ID로 프로필을 찾는다.
func (s *Store) Get(id string) (Profile, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if i := s.indexOf(id); i >= 0 {
		return s.profiles[i], nil
	}
	return Profile{}, ErrNotFound
}

// Save는 프로필을 추가하거나(ID가 비어 있을 때) 갱신한다.
// secret이 nil이면 기존 Secret Key를 그대로 두고, 값이 있으면 교체한다.
// 인증 방식이 AWS 프로필이면 저장된 Secret Key를 지운다.
func (s *Store) Save(p Profile, secret *string) (Profile, error) {
	p.Normalize()
	if err := p.Validate(); err != nil {
		return Profile{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	isNew := p.ID == ""
	if isNew {
		p.ID = uuid.NewString()
	} else if s.indexOf(p.ID) < 0 {
		return Profile{}, ErrNotFound
	}

	if p.AuthMode == AuthKeys {
		if secret != nil {
			if err := s.secrets.Set(p.ID, *secret); err != nil {
				return Profile{}, fmt.Errorf("Secret Key 저장 실패: %w", err)
			}
		} else if isNew {
			return Profile{}, errors.New("Secret Key를 입력하세요")
		}
	} else if err := s.secrets.Delete(p.ID); err != nil {
		return Profile{}, fmt.Errorf("Secret Key 삭제 실패: %w", err)
	}

	next := append([]Profile(nil), s.profiles...)
	if i := s.indexOf(p.ID); i >= 0 {
		next[i] = p
	} else {
		next = append(next, p)
	}
	if err := s.write(next); err != nil {
		return Profile{}, err
	}
	s.profiles = next
	return p, nil
}

// Delete는 프로필과 Secret Key를 삭제한다.
func (s *Store) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.indexOf(id)
	if i < 0 {
		return ErrNotFound
	}
	next := append(append([]Profile(nil), s.profiles[:i]...), s.profiles[i+1:]...)
	if err := s.write(next); err != nil {
		return err
	}
	s.profiles = next
	if err := s.secrets.Delete(id); err != nil {
		return fmt.Errorf("프로필은 삭제했지만 Secret Key 삭제에 실패했습니다: %w", err)
	}
	return nil
}

func (s *Store) indexOf(id string) int {
	for i := range s.profiles {
		if s.profiles[i].ID == id {
			return i
		}
	}
	return -1
}

// write는 임시 파일에 쓴 뒤 이름을 바꿔 원자적으로 교체한다.
func (s *Store) write(profiles []Profile) error {
	if profiles == nil {
		profiles = []Profile{}
	}
	data, err := json.MarshalIndent(fileFormat{Version: fileVersion, Profiles: profiles}, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')

	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("설정 디렉터리 생성 실패: %w", err)
	}
	tmp, err := os.CreateTemp(dir, "profiles-*.json")
	if err != nil {
		return fmt.Errorf("프로필 저장 실패: %w", err)
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName) // rename 성공 시에는 이미 없음

	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return fmt.Errorf("프로필 저장 실패: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return fmt.Errorf("프로필 저장 실패: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("프로필 저장 실패: %w", err)
	}
	if err := os.Rename(tmpName, s.path); err != nil {
		return fmt.Errorf("프로필 저장 실패: %w", err)
	}
	return nil
}
