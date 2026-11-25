package services

import (
	"context"

	"s3-explorer/internal/browser"
	"s3-explorer/internal/objects"
)

// GetBucketConfig는 버킷 정책·CORS·수명 주기 설정을 편집용 JSON으로 반환한다. 설정이 없으면 빈 문자열이다.
func (s *ObjectService) GetBucketConfig(ctx context.Context, profileID, bucket string, kind objects.ConfigKind) (string, error) {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return "", err
	}
	text, err := objects.GetBucketConfig(ctx, br.Client(), opt, bucket, kind)
	return text, browser.Describe(err)
}

// PutBucketConfig는 JSON 설정을 검사해 저장한다. 빈 문자열이면 설정을 삭제한다.
func (s *ObjectService) PutBucketConfig(ctx context.Context, profileID, bucket string, kind objects.ConfigKind, text string) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.PutBucketConfig(ctx, br.Client(), opt, bucket, kind, text))
}
