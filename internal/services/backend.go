package services

import (
	"context"
	"sync"

	"github.com/aws/aws-sdk-go-v2/service/s3"

	"s3-explorer/internal/browser"
	"s3-explorer/internal/i18n"
	"s3-explorer/internal/profile"
	"s3-explorer/internal/s3client"
)

// Backend는 서비스들이 공유하는 프로필 저장소와 클라이언트 캐시다.
type Backend struct {
	store   *profile.Store
	clients *s3client.Cache

	mu       sync.Mutex
	browsers map[string]*browser.Browser
}

// NewBackend는 기본 경로의 프로필 파일과 OS 키체인으로 Backend를 만든다.
func NewBackend() (*Backend, error) {
	path, err := profile.DefaultPath()
	if err != nil {
		return nil, err
	}
	store, err := profile.Open(path, profile.DefaultSecretStore())
	if err != nil {
		return nil, err
	}
	return NewBackendWithStore(store), nil
}

// NewBackendWithStore는 테스트 등에서 저장소를 직접 지정할 때 쓴다.
func NewBackendWithStore(store *profile.Store) *Backend {
	return &Backend{store: store, clients: s3client.NewCache(), browsers: map[string]*browser.Browser{}}
}

// clientFor는 프로필 ID에 해당하는 클라이언트를 반환한다.
func (b *Backend) clientFor(ctx context.Context, id string) (*s3.Client, profile.Profile, error) {
	p, err := b.store.Get(id)
	if err != nil {
		return nil, profile.Profile{}, err
	}
	c, err := b.clients.Get(id, func() (*s3.Client, error) {
		secret, err := b.secretFor(p)
		if err != nil {
			return nil, err
		}
		return s3client.New(ctx, p, secret)
	})
	return c, p, err
}

// browserFor는 프로필 ID에 해당하는 Browser를 반환한다. 버킷 리전 캐시를 유지하려고 재사용한다.
func (b *Backend) browserFor(ctx context.Context, id string) (*browser.Browser, error) {
	c, p, err := b.clientFor(ctx, id)
	if err != nil {
		return nil, err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	br, ok := b.browsers[id]
	if !ok || br.Client() != c {
		br = browser.New(c, usesAWSRegions(p))
		b.browsers[id] = br
	}
	return br, nil
}

// usesAWSRegions는 버킷별 리전 조회가 필요한지(AWS S3 기본 endpoint) 여부다.
func usesAWSRegions(p profile.Profile) bool {
	return p.Kind == profile.KindAWS && p.Endpoint == ""
}

func (b *Backend) secretFor(p profile.Profile) (string, error) {
	if p.AuthMode != profile.AuthKeys {
		return "", nil
	}
	s, err := b.store.Secrets().Get(p.ID)
	if err != nil {
		return "", i18n.Errorf("키체인에서 Secret Key를 읽지 못했습니다: %w", err)
	}
	return s, nil
}

func (b *Backend) invalidate(id string) {
	b.clients.Invalidate(id)
	b.mu.Lock()
	delete(b.browsers, id)
	b.mu.Unlock()
}
