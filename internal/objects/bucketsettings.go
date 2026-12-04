package objects

import (
	"context"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"

	"s3-explorer/internal/i18n"
)

// 버킷 정보 화면에서 입력 창으로 편집하는 설정 (태그·퍼블릭 액세스 차단·기본 암호화·객체 잠금).
// 정책·CORS·수명 주기는 JSON 편집기(bucketconfig.go)로 편집한다.

// PutBucketTags는 버킷 태그를 통째로 바꾼다. 빈 목록이면 태그를 모두 지운다.
func PutBucketTags(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, tags []Tag) error {
	set, err := toTagSet(tags, 50, i18n.T("버킷당"))
	if err != nil {
		return err
	}
	if len(set) == 0 {
		_, err := c.DeleteBucketTagging(ctx, &s3.DeleteBucketTaggingInput{Bucket: aws.String(bucket)}, opt)
		if isNotConfigured(err) {
			return nil
		}
		return err
	}
	_, err = c.PutBucketTagging(ctx, &s3.PutBucketTaggingInput{Bucket: aws.String(bucket), Tagging: &types.Tagging{TagSet: set}}, opt)
	return err
}

// PutPublicAccessBlock은 퍼블릭 액세스 차단 설정을 저장한다. remove가 true면 설정을 지운다(차단 안 함).
func PutPublicAccessBlock(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, v PublicAccessBlock, remove bool) error {
	if remove {
		_, err := c.DeletePublicAccessBlock(ctx, &s3.DeletePublicAccessBlockInput{Bucket: aws.String(bucket)}, opt)
		if isNotConfigured(err) {
			return nil
		}
		return err
	}
	_, err := c.PutPublicAccessBlock(ctx, &s3.PutPublicAccessBlockInput{
		Bucket: aws.String(bucket),
		PublicAccessBlockConfiguration: &types.PublicAccessBlockConfiguration{
			BlockPublicAcls:       aws.Bool(v.BlockPublicAcls),
			IgnorePublicAcls:      aws.Bool(v.IgnorePublicAcls),
			BlockPublicPolicy:     aws.Bool(v.BlockPublicPolicy),
			RestrictPublicBuckets: aws.Bool(v.RestrictPublicBuckets),
		},
	}, opt)
	return err
}

// PutBucketEncryption은 기본 암호화를 저장한다. Algorithm이 비어 있으면 설정을 지운다.
// Algorithm: AES256(SSE-S3), aws:kms(SSE-KMS), aws:kms:dsse(DSSE-KMS)
func PutBucketEncryption(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, r EncryptionRule) error {
	if r.Algorithm == "" {
		_, err := c.DeleteBucketEncryption(ctx, &s3.DeleteBucketEncryptionInput{Bucket: aws.String(bucket)}, opt)
		if isNotConfigured(err) {
			return nil
		}
		return err
	}
	def := &types.ServerSideEncryptionByDefault{SSEAlgorithm: types.ServerSideEncryption(r.Algorithm)}
	rule := types.ServerSideEncryptionRule{ApplyServerSideEncryptionByDefault: def}
	switch types.ServerSideEncryption(r.Algorithm) {
	case types.ServerSideEncryptionAes256:
		if r.KMSKeyID != "" {
			return i18n.New("SSE-S3(AES256)에는 KMS 키를 지정할 수 없습니다")
		}
	case types.ServerSideEncryptionAwsKms, types.ServerSideEncryptionAwsKmsDsse:
		if r.KMSKeyID != "" {
			def.KMSMasterKeyID = aws.String(r.KMSKeyID) // 비우면 AWS 관리형 키(aws/s3)
		}
		rule.BucketKeyEnabled = aws.Bool(r.BucketKeyEnabled)
	default:
		return i18n.Errorf("알 수 없는 암호화 방식: %s", r.Algorithm)
	}
	_, err := c.PutBucketEncryption(ctx, &s3.PutBucketEncryptionInput{
		Bucket:                            aws.String(bucket),
		ServerSideEncryptionConfiguration: &types.ServerSideEncryptionConfiguration{Rules: []types.ServerSideEncryptionRule{rule}},
	}, opt)
	return err
}

// ObjectLockSetting은 객체 잠금 기본 보존 설정이다. Mode가 비어 있으면 기본 보존 없음.
type ObjectLockSetting struct {
	Mode  string `json:"mode"` // GOVERNANCE / COMPLIANCE / ""
	Days  int32  `json:"days"`
	Years int32  `json:"years"`
}

// PutObjectLock은 객체 잠금을 켜고 기본 보존 기간을 저장한다.
// 객체 잠금은 한 번 켜면 끌 수 없고, 버전 관리가 켜져 있어야 한다. 기본 보존을 비우면 규칙만 지운다.
func PutObjectLock(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, s ObjectLockSetting) error {
	cfg := &types.ObjectLockConfiguration{ObjectLockEnabled: types.ObjectLockEnabledEnabled}
	switch types.ObjectLockRetentionMode(s.Mode) {
	case "":
	case types.ObjectLockRetentionModeGovernance, types.ObjectLockRetentionModeCompliance:
		if (s.Days > 0) == (s.Years > 0) {
			return i18n.New("기본 보존 기간은 일 또는 년 중 하나만 1 이상으로 지정하세요")
		}
		dr := &types.DefaultRetention{Mode: types.ObjectLockRetentionMode(s.Mode)}
		if s.Days > 0 {
			dr.Days = aws.Int32(s.Days)
		} else {
			dr.Years = aws.Int32(s.Years)
		}
		cfg.Rule = &types.ObjectLockRule{DefaultRetention: dr}
	default:
		return i18n.Errorf("알 수 없는 보존 모드: %s", s.Mode)
	}
	_, err := c.PutObjectLockConfiguration(ctx, &s3.PutObjectLockConfigurationInput{Bucket: aws.String(bucket), ObjectLockConfiguration: cfg}, opt)
	return err
}
