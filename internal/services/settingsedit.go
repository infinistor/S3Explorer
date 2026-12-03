package services

import (
	"context"

	"s3-explorer/internal/browser"
	"s3-explorer/internal/objects"
)

// 버킷·객체 정보 화면에서 입력 창으로 바꾸는 설정

// SetBucketTags는 버킷 태그를 통째로 바꾼다. 빈 목록이면 모두 지운다.
func (s *ObjectService) SetBucketTags(ctx context.Context, profileID, bucket string, tags []objects.Tag) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.PutBucketTags(ctx, br.Client(), opt, bucket, tags))
}

// SetPublicAccessBlock은 퍼블릭 액세스 차단 설정을 저장한다. remove면 설정을 지운다.
func (s *ObjectService) SetPublicAccessBlock(ctx context.Context, profileID, bucket string, v objects.PublicAccessBlock, remove bool) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.PutPublicAccessBlock(ctx, br.Client(), opt, bucket, v, remove))
}

// SetBucketEncryption은 버킷 기본 암호화를 저장한다. Algorithm이 비면 설정을 지운다.
func (s *ObjectService) SetBucketEncryption(ctx context.Context, profileID, bucket string, r objects.EncryptionRule) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.PutBucketEncryption(ctx, br.Client(), opt, bucket, r))
}

// SetBucketObjectLock은 객체 잠금을 켜고 기본 보존 기간을 저장한다 (한 번 켜면 끌 수 없음).
func (s *ObjectService) SetBucketObjectLock(ctx context.Context, profileID, bucket string, v objects.ObjectLockSetting) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.PutObjectLock(ctx, br.Client(), opt, bucket, v))
}

// SetObjectEncryption은 객체를 같은 키에 다시 복사해 암호화 방식을 바꾼다.
func (s *ObjectService) SetObjectEncryption(ctx context.Context, profileID, bucket, key string, r objects.EncryptionRule) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.SetObjectEncryption(ctx, br.Client(), opt, bucket, key, r, s.cfg.Get().PartConcurrency))
}

// SetObjectLock은 객체의 보존 기간과 법적 보존을 바꾼다. 바뀐 항목만 요청한다.
func (s *ObjectService) SetObjectLock(ctx context.Context, profileID, bucket, key string, v objects.ObjectLockState, retentionChanged, legalHoldChanged bool) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	if retentionChanged {
		if err := objects.SetObjectRetention(ctx, br.Client(), opt, bucket, key, v); err != nil {
			return browser.Describe(err)
		}
	}
	if legalHoldChanged {
		if err := objects.SetObjectLegalHold(ctx, br.Client(), opt, bucket, key, v.LegalHold); err != nil {
			return browser.Describe(err)
		}
	}
	return nil
}

// SetObjectACL은 객체(현재 버전) 권한을 미리 정의된 ACL 또는 권한 목록으로 바꾼다.
func (s *ObjectService) SetObjectACL(ctx context.Context, profileID, bucket, key string, in objects.ACLInput) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.PutObjectACL(ctx, br.Client(), opt, bucket, key, in))
}

// SetBucketACL은 버킷 권한을 미리 정의된 ACL 또는 권한 목록으로 바꾼다.
func (s *ObjectService) SetBucketACL(ctx context.Context, profileID, bucket string, in objects.ACLInput) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.PutBucketACL(ctx, br.Client(), opt, bucket, in))
}

// SetBucketOwnership은 객체 소유권 설정을 바꾼다. 빈 값이면 설정을 지운다.
func (s *ObjectService) SetBucketOwnership(ctx context.Context, profileID, bucket, ownership string) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.PutBucketOwnership(ctx, br.Client(), opt, bucket, ownership))
}

// SetBucketLogging은 서버 액세스 로그를 켜거나(대상 버킷 지정) 끈다(대상 버킷 비움).
func (s *ObjectService) SetBucketLogging(ctx context.Context, profileID, bucket string, l objects.BucketLogging) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.PutBucketLogging(ctx, br.Client(), opt, bucket, l))
}
