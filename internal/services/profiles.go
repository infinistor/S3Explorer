package services

import (
	"context"
	"time"

	"s3-explorer/internal/browser"
	"s3-explorer/internal/profile"
	"s3-explorer/internal/s3client"
)

// ProfileView는 화면에 보여 줄 프로필 정보다. Secret Key 자체는 포함하지 않는다.
type ProfileView struct {
	profile.Profile
	HasSecret bool `json:"hasSecret"`
}

// ProfileInput은 프로필 저장·연결 테스트 요청이다.
// SecretKey가 null이면 기존 값을 유지하고, 문자열이면 그 값으로 교체한다.
type ProfileInput struct {
	profile.Profile
	SecretKey *string `json:"secretKey"`
}

// TestResult는 연결 테스트 결과다.
type TestResult struct {
	BucketCount int   `json:"bucketCount"`
	ElapsedMs   int64 `json:"elapsedMs"`
}

// SecretStorageInfo는 Secret Key 저장 방식 정보다.
type SecretStorageInfo struct {
	// Persistent가 false면 키체인을 쓸 수 없어 앱 종료 시 Secret Key가 사라진다.
	Persistent bool `json:"persistent"`
}

// ProfileService는 연결 프로필 관리 기능을 제공한다.
type ProfileService struct {
	b *Backend
}

func NewProfileService(b *Backend) *ProfileService { return &ProfileService{b: b} }

// LayoutInput은 사이드바의 폴더 목록과 연결 순서·소속이다.
type LayoutInput struct {
	Folders []profile.Folder    `json:"folders"`
	Items   []profile.Placement `json:"items"` // 모든 연결을 원하는 순서로
}

// List는 저장된 프로필 목록을 사이드바 표시 순서로 반환한다.
func (s *ProfileService) List() ([]ProfileView, error) {
	list := s.b.store.List()
	out := make([]ProfileView, 0, len(list))
	for _, p := range list {
		v, err := s.view(p)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, nil
}

// Folders는 사이드바 폴더 목록을 표시 순서로 반환한다.
func (s *ProfileService) Folders() []profile.Folder {
	return s.b.store.Folders()
}

// SetLayout은 폴더 목록과 연결 순서·소속을 바꾼다(끌어서 옮기기, 폴더 만들기·이름 바꾸기·삭제).
func (s *ProfileService) SetLayout(in LayoutInput) error {
	return s.b.store.SetLayout(in.Folders, in.Items)
}

// Save는 프로필을 추가하거나 갱신하고, 저장된 결과를 반환한다.
func (s *ProfileService) Save(in ProfileInput) (ProfileView, error) {
	saved, err := s.b.store.Save(in.Profile, in.SecretKey)
	if err != nil {
		return ProfileView{}, err
	}
	s.b.invalidate(saved.ID)
	return s.view(saved)
}

// Delete는 프로필과 저장된 Secret Key를 삭제한다.
func (s *ProfileService) Delete(id string) error {
	if err := s.b.store.Delete(id); err != nil {
		return err
	}
	s.b.invalidate(id)
	return nil
}

// Test는 저장하지 않은 입력값으로 연결을 시험한다(버킷 목록 조회).
// 기존 프로필을 편집 중이고 SecretKey가 null이면 저장된 Secret Key를 쓴다.
func (s *ProfileService) Test(ctx context.Context, in ProfileInput) (TestResult, error) {
	p := in.Profile
	p.Normalize()
	if err := p.Validate(); err != nil {
		return TestResult{}, err
	}

	secret := ""
	if in.SecretKey != nil {
		secret = *in.SecretKey
	} else if p.ID != "" && p.AuthMode == profile.AuthKeys {
		var err error
		if secret, err = s.b.store.Secrets().Get(p.ID); err != nil {
			return TestResult{}, err
		}
	}

	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	start := time.Now()
	client, err := s3client.New(ctx, p, secret)
	if err != nil {
		return TestResult{}, err
	}
	buckets, err := browser.New(client, usesAWSRegions(p)).ListBuckets(ctx)
	if err != nil {
		return TestResult{}, browser.Describe(err)
	}
	return TestResult{BucketCount: len(buckets), ElapsedMs: time.Since(start).Milliseconds()}, nil
}

// AWSProfiles는 ~/.aws 설정 파일에 있는 프로필 이름 목록을 반환한다.
func (s *ProfileService) AWSProfiles() ([]string, error) {
	names, err := profile.ListAWSProfiles()
	if names == nil {
		names = []string{}
	}
	return names, err
}

// SecretStorage는 Secret Key가 앱 재시작 후에도 유지되는지 알려 준다.
func (s *ProfileService) SecretStorage() SecretStorageInfo {
	return SecretStorageInfo{Persistent: s.b.store.Secrets().Persistent()}
}

func (s *ProfileService) view(p profile.Profile) (ProfileView, error) {
	v := ProfileView{Profile: p}
	if p.AuthMode == profile.AuthKeys {
		secret, err := s.b.store.Secrets().Get(p.ID)
		if err != nil {
			return ProfileView{}, err
		}
		v.HasSecret = secret != ""
	}
	return v, nil
}
