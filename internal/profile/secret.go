package profile

import (
	"errors"
	"sync"

	"github.com/zalando/go-keyring"
)

// SecretStore는 프로필 ID별 Secret Access Key 저장소다.
type SecretStore interface {
	Get(id string) (string, error) // 없으면 ("", nil)
	Set(id, secret string) error
	Delete(id string) error
	// Persistent는 앱을 다시 시작해도 값이 유지되는지 여부다.
	Persistent() bool
}

// keyringService는 OS 키체인에 저장될 때 쓰는 서비스 이름이다.
const keyringService = "S3 Explorer"

// KeyringStore는 OS 키체인(Windows 자격 증명 관리자, Linux Secret Service)을 쓴다.
type KeyringStore struct{}

func (KeyringStore) Get(id string) (string, error) {
	v, err := keyring.Get(keyringService, id)
	if errors.Is(err, keyring.ErrNotFound) {
		return "", nil
	}
	return v, err
}

func (KeyringStore) Set(id, secret string) error { return keyring.Set(keyringService, id, secret) }

func (KeyringStore) Delete(id string) error {
	err := keyring.Delete(keyringService, id)
	if errors.Is(err, keyring.ErrNotFound) {
		return nil
	}
	return err
}

func (KeyringStore) Persistent() bool { return true }

// MemoryStore는 프로세스 메모리에만 보관한다. 키체인을 쓸 수 없는 환경과 테스트용이다.
type MemoryStore struct {
	mu sync.Mutex
	m  map[string]string
}

func NewMemoryStore() *MemoryStore { return &MemoryStore{m: map[string]string{}} }

func (s *MemoryStore) Get(id string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.m[id], nil
}

func (s *MemoryStore) Set(id, secret string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.m[id] = secret
	return nil
}

func (s *MemoryStore) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.m, id)
	return nil
}

func (s *MemoryStore) Persistent() bool { return false }

// DefaultSecretStore는 OS 키체인을 쓸 수 있으면 KeyringStore를,
// 아니면(예: Secret Service가 없는 Linux) MemoryStore를 반환한다.
func DefaultSecretStore() SecretStore {
	const probe = "__s3explorer_probe__"
	if err := keyring.Set(keyringService, probe, "ok"); err != nil {
		return NewMemoryStore()
	}
	_ = keyring.Delete(keyringService, probe)
	return KeyringStore{}
}
