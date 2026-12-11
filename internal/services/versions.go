package services

import (
	"context"
	"fmt"
	"strings"

	"s3-explorer/internal/browser"
	"s3-explorer/internal/i18n"
	"s3-explorer/internal/objects"
)

// ListVersions는 객체 하나의 모든 버전과 삭제 표시를 최신순으로 반환한다.
func (s *ObjectService) ListVersions(ctx context.Context, profileID, bucket, key string) (objects.VersionList, error) {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return objects.VersionList{}, err
	}
	list, err := objects.ListVersions(ctx, br.Client(), opt, bucket, key)
	return list, browser.Describe(err)
}

// ListDeleted는 prefix 아래(하위 폴더 포함)에서 삭제됐지만 이전 버전이 남은 객체를 반환한다.
func (s *ObjectService) ListDeleted(ctx context.Context, profileID, bucket, prefix string) (objects.DeletedList, error) {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return objects.DeletedList{}, err
	}
	list, err := objects.ListDeleted(ctx, br.Client(), opt, bucket, prefix)
	return list, browser.Describe(err)
}

// Undelete는 삭제된 객체들의 삭제 표시를 지워 되살린다. 일부가 실패하면 실패한 키를 오류로 알린다.
func (s *ObjectService) Undelete(ctx context.Context, profileID, bucket string, keys []string) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	var failed []string
	for _, key := range keys {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := objects.Undelete(ctx, br.Client(), opt, bucket, key); err != nil {
			failed = append(failed, fmt.Sprintf("%s: %v", key, browser.Describe(err)))
		}
	}
	if len(failed) > 0 {
		shown := failed
		if len(shown) > 3 {
			shown = shown[:3]
		}
		return i18n.Errorf("%d개 중 %d개를 되살리지 못했습니다. %s", len(keys), len(failed), strings.Join(shown, "; "))
	}
	return nil
}

// RestoreVersion은 이전 버전을 복사해 새 현재 버전으로 만든다.
func (s *ObjectService) RestoreVersion(ctx context.Context, profileID, bucket, key, versionID string, size int64) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.RestoreVersion(ctx, br.Client(), opt, bucket, key, versionID, size, s.cfg.Get().PartConcurrency))
}

// DeleteVersion은 버전 하나(또는 삭제 표시)를 영구 삭제한다.
func (s *ObjectService) DeleteVersion(ctx context.Context, profileID, bucket, key, versionID string) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.DeleteVersion(ctx, br.Client(), opt, bucket, key, versionID))
}

// DeleteVersions는 여러 버전(또는 삭제 표시)을 영구 삭제한다. 일부가 실패하면 실패한 항목을 오류로 알린다.
func (s *ObjectService) DeleteVersions(ctx context.Context, profileID, bucket string, items []objects.VersionRef) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	var failed []string
	for _, it := range items {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := objects.DeleteVersion(ctx, br.Client(), opt, bucket, it.Key, it.VersionID); err != nil {
			failed = append(failed, fmt.Sprintf("%s (%s): %v", it.Key, it.VersionID, browser.Describe(err)))
		}
	}
	if len(failed) > 0 {
		shown := failed
		if len(shown) > 3 {
			shown = shown[:3]
		}
		return i18n.Errorf("%d개 중 %d개를 삭제하지 못했습니다. %s", len(items), len(failed), strings.Join(shown, "; "))
	}
	return nil
}

// GetVersioning은 버킷의 버전 관리 상태(Enabled / Suspended / 켠 적 없으면 빈 문자열)를 반환한다.
func (s *ObjectService) GetVersioning(ctx context.Context, profileID, bucket string) (string, error) {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return "", err
	}
	status, err := objects.GetVersioning(ctx, br.Client(), opt, bucket)
	return status, browser.Describe(err)
}

// SetVersioning은 버킷의 버전 관리를 켜거나 일시 중지한다.
func (s *ObjectService) SetVersioning(ctx context.Context, profileID, bucket string, enabled bool) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.SetVersioning(ctx, br.Client(), opt, bucket, enabled))
}
