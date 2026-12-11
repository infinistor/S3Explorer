package services

import (
	"context"

	"s3-explorer/internal/browser"
)

// BrowserService는 버킷·객체 탐색 기능을 제공한다.
// 첫 인자 context는 프론트에서 Promise를 취소하면 함께 취소된다.
type BrowserService struct {
	b *Backend
}

func NewBrowserService(b *Backend) *BrowserService { return &BrowserService{b: b} }

// ListBuckets는 프로필의 버킷 목록을 반환한다.
func (s *BrowserService) ListBuckets(ctx context.Context, profileID string) ([]browser.Bucket, error) {
	br, err := s.b.browserFor(ctx, profileID)
	if err != nil {
		return nil, err
	}
	out, err := br.ListBuckets(ctx)
	return out, browser.Describe(err)
}

// ListObjects는 prefix 바로 아래의 폴더·객체를 한 페이지(최대 1,000개) 반환한다.
// 다음 페이지는 반환된 NextToken을 token으로 넘겨 이어서 조회한다.
func (s *BrowserService) ListObjects(ctx context.Context, profileID, bucket, prefix, token string) (browser.Page, error) {
	br, err := s.b.browserFor(ctx, profileID)
	if err != nil {
		return browser.Page{}, err
	}
	page, err := br.List(ctx, bucket, prefix, token, browser.DefaultPageSize)
	return page, browser.Describe(err)
}

// ListObjectVersions는 prefix 바로 아래의 폴더와 객체의 모든 버전·삭제 표시를 한 페이지(최대 1,000개) 반환한다.
// 다음 페이지는 반환된 NextToken을 token으로 넘겨 이어서 조회한다.
func (s *BrowserService) ListObjectVersions(ctx context.Context, profileID, bucket, prefix, token string) (browser.Page, error) {
	br, err := s.b.browserFor(ctx, profileID)
	if err != nil {
		return browser.Page{}, err
	}
	page, err := br.ListVersions(ctx, bucket, prefix, token, browser.DefaultPageSize)
	return page, browser.Describe(err)
}

// HeadObject는 객체 메타데이터를 반환한다.
func (s *BrowserService) HeadObject(ctx context.Context, profileID, bucket, key string) (browser.ObjectDetail, error) {
	br, err := s.b.browserFor(ctx, profileID)
	if err != nil {
		return browser.ObjectDetail{}, err
	}
	d, err := br.Head(ctx, bucket, key)
	return d, browser.Describe(err)
}
