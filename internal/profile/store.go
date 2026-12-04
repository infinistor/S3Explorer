package profile

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"

	"github.com/google/uuid"

	"s3-explorer/internal/i18n"
)

// Folder는 사이드바에서 연결을 묶는 폴더다. 한 단계만 있다.
type Folder struct {
	Name      string `json:"name"`
	Collapsed bool   `json:"collapsed"` // 사이드바에서 접어 둔 상태
}

// Placement는 연결 하나의 위치(속한 폴더)다. SetLayout에서 순서대로 넘긴다.
type Placement struct {
	ID     string `json:"id"`
	Folder string `json:"folder"`
}

// fileFormat은 profiles.json의 최상위 구조다.
// profiles의 배열 순서가 곧 사용자가 정한 순서다(폴더 안에서의 순서).
type fileFormat struct {
	Version  int       `json:"version"`
	Folders  []Folder  `json:"folders"`
	Profiles []Profile `json:"profiles"`
}

// 2: 폴더와 사용자 지정 순서. 1은 화면에 이름순으로만 보여 줬다.
const fileVersion = 2

// Store는 프로필 목록을 JSON 파일에 저장한다. 여러 고루틴에서 안전하게 쓸 수 있다.
type Store struct {
	mu       sync.Mutex
	path     string
	secrets  SecretStore
	profiles []Profile // 저장 순서
	folders  []Folder  // 표시 순서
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
		return nil, i18n.Errorf("프로필 파일 읽기 실패: %w", err)
	}
	var f fileFormat
	if err := json.Unmarshal(data, &f); err != nil {
		return nil, i18n.Errorf("프로필 파일 형식 오류(%s): %w", path, err)
	}
	if f.Version < 2 {
		// 예전에는 이름순으로 보여 줬으므로 처음 한 번은 그 순서를 그대로 이어 간다.
		sort.SliceStable(f.Profiles, func(i, j int) bool {
			return strings.ToLower(f.Profiles[i].Name) < strings.ToLower(f.Profiles[j].Name)
		})
	}
	s.profiles = f.Profiles
	s.folders = repairFolders(f.Folders, f.Profiles)
	return s, nil
}

// repairFolders는 빈 이름·중복 폴더를 버리고, 연결이 가리키지만 목록에 없는 폴더를 뒤에 붙인다.
// 파일을 직접 고쳤을 때도 모든 연결이 화면에 나오게 한다.
func repairFolders(folders []Folder, profiles []Profile) []Folder {
	out := make([]Folder, 0, len(folders))
	seen := map[string]bool{}
	for _, f := range folders {
		f.Name = strings.TrimSpace(f.Name)
		if f.Name == "" || seen[f.Name] {
			continue
		}
		seen[f.Name] = true
		out = append(out, f)
	}
	for _, p := range profiles {
		if p.Folder != "" && !seen[p.Folder] {
			seen[p.Folder] = true
			out = append(out, Folder{Name: p.Folder})
		}
	}
	return out
}

// Secrets는 Secret Key 저장소를 반환한다.
func (s *Store) Secrets() SecretStore { return s.secrets }

// List는 화면 표시 순서의 프로필 목록 사본을 반환한다.
// 폴더 순서대로 각 폴더의 연결을 놓고, 폴더 밖 연결은 맨 뒤에 둔다.
func (s *Store) List() []Profile {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Profile, 0, len(s.profiles))
	for _, f := range s.folders {
		for _, p := range s.profiles {
			if p.Folder == f.Name {
				out = append(out, p)
			}
		}
	}
	for _, p := range s.profiles {
		if p.Folder == "" {
			out = append(out, p)
		}
	}
	return out
}

// Folders는 폴더 목록 사본을 표시 순서로 반환한다.
func (s *Store) Folders() []Folder {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Folder{}, s.folders...)
}

// SetLayout은 폴더 목록과 연결 순서·소속을 한꺼번에 바꾼다.
// items에는 모든 연결이 정확히 한 번씩 있어야 한다(그 사이 추가·삭제됐으면 실패).
// 폴더 만들기·이름 바꾸기·삭제, 순서 바꾸기, 폴더로 옮기기를 모두 이것으로 처리한다.
func (s *Store) SetLayout(folders []Folder, items []Placement) error {
	names := map[string]bool{}
	clean := make([]Folder, 0, len(folders))
	for _, f := range folders {
		f.Name = strings.TrimSpace(f.Name)
		if f.Name == "" {
			return i18n.New("폴더 이름을 입력하세요")
		}
		if names[f.Name] {
			return i18n.Errorf("같은 이름의 폴더가 이미 있습니다: %s", f.Name)
		}
		names[f.Name] = true
		clean = append(clean, f)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	errChanged := i18n.New("연결 목록이 바뀌었습니다. 다시 시도하세요")
	if len(items) != len(s.profiles) {
		return errChanged
	}
	next := make([]Profile, 0, len(items))
	seen := map[string]bool{}
	for _, it := range items {
		i := s.indexOf(it.ID)
		if i < 0 || seen[it.ID] {
			return errChanged
		}
		seen[it.ID] = true
		folder := strings.TrimSpace(it.Folder)
		if folder != "" && !names[folder] {
			return i18n.Errorf("없는 폴더입니다: %s", folder)
		}
		p := s.profiles[i]
		p.Folder = folder
		next = append(next, p)
	}
	if err := s.write(next, clean); err != nil {
		return err
	}
	s.profiles, s.folders = next, clean
	return nil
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
				return Profile{}, i18n.Errorf("Secret Key 저장 실패: %w", err)
			}
		} else if isNew {
			return Profile{}, i18n.New("Secret Key를 입력하세요")
		}
	} else if err := s.secrets.Delete(p.ID); err != nil {
		return Profile{}, i18n.Errorf("Secret Key 삭제 실패: %w", err)
	}

	next := append([]Profile(nil), s.profiles...)
	if i := s.indexOf(p.ID); i >= 0 && next[i].Folder == p.Folder {
		next[i] = p
	} else {
		// 새 연결이거나 다른 폴더로 옮겼으면 그 폴더의 맨 뒤에 둔다.
		if i >= 0 {
			next = append(next[:i], next[i+1:]...)
		}
		next = append(next, p)
	}
	folders := s.folders
	if p.Folder != "" && !slices.ContainsFunc(folders, func(f Folder) bool { return f.Name == p.Folder }) {
		folders = append(append([]Folder(nil), folders...), Folder{Name: p.Folder})
	}
	if err := s.write(next, folders); err != nil {
		return Profile{}, err
	}
	s.profiles, s.folders = next, folders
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
	if err := s.write(next, s.folders); err != nil {
		return err
	}
	s.profiles = next
	if err := s.secrets.Delete(id); err != nil {
		return i18n.Errorf("프로필은 삭제했지만 Secret Key 삭제에 실패했습니다: %w", err)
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
func (s *Store) write(profiles []Profile, folders []Folder) error {
	if profiles == nil {
		profiles = []Profile{}
	}
	if folders == nil {
		folders = []Folder{}
	}
	data, err := json.MarshalIndent(fileFormat{Version: fileVersion, Folders: folders, Profiles: profiles}, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')

	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return i18n.Errorf("설정 디렉터리 생성 실패: %w", err)
	}
	tmp, err := os.CreateTemp(dir, "profiles-*.json")
	if err != nil {
		return i18n.Errorf("프로필 저장 실패: %w", err)
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName) // rename 성공 시에는 이미 없음

	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return i18n.Errorf("프로필 저장 실패: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return i18n.Errorf("프로필 저장 실패: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return i18n.Errorf("프로필 저장 실패: %w", err)
	}
	if err := os.Rename(tmpName, s.path); err != nil {
		return i18n.Errorf("프로필 저장 실패: %w", err)
	}
	return nil
}
