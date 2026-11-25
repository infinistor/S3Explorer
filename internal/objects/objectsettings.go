package objects

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

// 객체 정보 화면에서 편집하는 객체 설정 (암호화·객체 잠금·ACL). 모두 현재 버전에 적용한다.

// SetObjectEncryption은 객체를 같은 키에 다시 복사해 서버 측 암호화 방식을 바꾼다.
// 메타데이터·태그·스토리지 클래스는 유지된다. 버전 관리가 켜진 버킷에서는 새 버전이 생긴다.
func SetObjectEncryption(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key string, r EncryptionRule, partConcurrency int) error {
	switch types.ServerSideEncryption(r.Algorithm) {
	case "", types.ServerSideEncryptionAes256:
		if r.KMSKeyID != "" {
			return errors.New("KMS 키는 SSE-KMS·DSSE-KMS에만 지정할 수 있습니다")
		}
	case types.ServerSideEncryptionAwsKms, types.ServerSideEncryptionAwsKmsDsse:
	default:
		return fmt.Errorf("알 수 없는 암호화 방식: %s", r.Algorithm)
	}
	h, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)}, opt)
	if err != nil {
		return err
	}
	if h.SSECustomerAlgorithm != nil {
		return errors.New("고객 제공 키(SSE-C)로 암호화된 객체는 키 없이 바꿀 수 없습니다")
	}
	// 일부 호환 스토리지(SeaweedFS 등)는 암호화 헤더만 바뀐 같은 키 복사를 "변경 없음"으로 거부하므로,
	// 메타데이터를 원본 값 그대로 REPLACE로 함께 보낸다 (내용은 같고 어느 서버에서나 변경으로 인정됨).
	md := metadataFromHead(h)
	return Copy(ctx, c, opt, CopySpec{
		SrcBucket: bucket, SrcKey: key, DstBucket: bucket, DstKey: key,
		Size: aws.ToInt64(h.ContentLength), Head: h, Replace: &md, Encryption: &r, PartConcurrency: partConcurrency,
	})
}

// ObjectLockState는 객체 하나의 잠금 설정이다.
type ObjectLockState struct {
	// Mode가 비어 있으면 보존 기간 없음. GOVERNANCE / COMPLIANCE
	Mode string `json:"mode"`
	// RetainUntil은 보존 기한(RFC3339). Mode가 있을 때만 쓴다.
	RetainUntil string `json:"retainUntil"`
	LegalHold   bool   `json:"legalHold"`
	// BypassGovernance는 GOVERNANCE 보존을 줄이거나 지울 때 필요하다 (s3:BypassGovernanceRetention 권한).
	BypassGovernance bool `json:"bypassGovernance"`
}

// SetObjectRetention은 객체의 보존 기간을 바꾼다. Mode가 비면 보존 기간을 지운다(GOVERNANCE만 가능).
func SetObjectRetention(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key string, s ObjectLockState) error {
	in := &s3.PutObjectRetentionInput{Bucket: aws.String(bucket), Key: aws.String(key), Retention: &types.ObjectLockRetention{}}
	if s.BypassGovernance {
		in.BypassGovernanceRetention = aws.Bool(true)
	}
	switch types.ObjectLockRetentionMode(s.Mode) {
	case "":
		// 빈 Retention으로 보존 기간을 지운다
	case types.ObjectLockRetentionModeGovernance, types.ObjectLockRetentionModeCompliance:
		until, err := time.Parse(time.RFC3339, s.RetainUntil)
		if err != nil {
			return errors.New("보존 기한을 올바른 날짜로 지정하세요")
		}
		if !until.After(time.Now()) {
			return errors.New("보존 기한은 지금보다 뒤여야 합니다")
		}
		in.Retention.Mode = types.ObjectLockRetentionMode(s.Mode)
		in.Retention.RetainUntilDate = aws.Time(until.UTC())
	default:
		return fmt.Errorf("알 수 없는 보존 모드: %s", s.Mode)
	}
	_, err := c.PutObjectRetention(ctx, in, opt)
	return err
}

// SetObjectLegalHold는 객체의 법적 보존을 켜거나 끈다.
func SetObjectLegalHold(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key string, on bool) error {
	status := types.ObjectLockLegalHoldStatusOff
	if on {
		status = types.ObjectLockLegalHoldStatusOn
	}
	_, err := c.PutObjectLegalHold(ctx, &s3.PutObjectLegalHoldInput{
		Bucket: aws.String(bucket), Key: aws.String(key), LegalHold: &types.ObjectLockLegalHold{Status: status},
	}, opt)
	return err
}

// SetObjectACL은 미리 정의된 ACL(canned ACL)로 객체 권한을 바꾼다.
func SetObjectACL(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key, acl string) error {
	valid := false
	for _, v := range types.ObjectCannedACL("").Values() {
		if string(v) == acl {
			valid = true
		}
	}
	if !valid {
		return fmt.Errorf("알 수 없는 ACL: %s", acl)
	}
	_, err := c.PutObjectAcl(ctx, &s3.PutObjectAclInput{Bucket: aws.String(bucket), Key: aws.String(key), ACL: types.ObjectCannedACL(acl)}, opt)
	return err
}
