package objects

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
)

// 버킷 설정 항목별 조회 상태
const (
	SectionOK          = "ok"          // 설정이 있음
	SectionNone        = "none"        // 설정하지 않음
	SectionUnsupported = "unsupported" // 스토리지가 지원하지 않음
	SectionError       = "error"       // 조회 실패 (Message에 이유)
)

// 버킷 설정 항목 이름 (BucketInfo.Sections의 키)
const (
	SecGeneral      = "general"
	SecRegion       = "region"
	SecOwner        = "owner"
	SecVersioning   = "versioning"
	SecEncryption   = "encryption"
	SecObjectLock   = "objectLock"
	SecPublicAccess = "publicAccess"
	SecTags         = "tags"
	SecPolicy       = "policy"
	SecCORS         = "cors"
	SecLifecycle    = "lifecycle"
)

// SectionStatus는 설정 항목 하나의 조회 결과 상태다.
type SectionStatus struct {
	State   string `json:"state"`
	Message string `json:"message"`
}

// EncryptionRule은 기본 암호화 규칙 하나다.
type EncryptionRule struct {
	Algorithm        string `json:"algorithm"`
	KMSKeyID         string `json:"kmsKeyId"`
	BucketKeyEnabled bool   `json:"bucketKeyEnabled"`
}

// PublicAccessBlock은 퍼블릭 액세스 차단 설정이다.
type PublicAccessBlock struct {
	BlockPublicAcls       bool `json:"blockPublicAcls"`
	IgnorePublicAcls      bool `json:"ignorePublicAcls"`
	BlockPublicPolicy     bool `json:"blockPublicPolicy"`
	RestrictPublicBuckets bool `json:"restrictPublicBuckets"`
}

// LifecycleRule은 수명 주기 규칙의 요약이다.
type LifecycleRule struct {
	ID     string `json:"id"`
	Status string `json:"status"`
	Prefix string `json:"prefix"`
	// ExpirationDays는 현재 버전 만료 일수다. 0이면 없음.
	ExpirationDays int32 `json:"expirationDays"`
}

// CORSRule은 CORS 규칙의 요약이다.
type CORSRule struct {
	AllowedOrigins []string `json:"allowedOrigins"`
	AllowedMethods []string `json:"allowedMethods"`
}

// BucketInfo는 버킷의 기본 설정 정보다.
// 스토리지마다 지원하는 기능이 달라 항목별 조회 상태를 Sections에 따로 담는다.
type BucketInfo struct {
	Name         string `json:"name"`
	CreationDate string `json:"creationDate"` // RFC3339
	Region       string `json:"region"`
	Owner        string `json:"owner"`

	Versioning string `json:"versioning"` // Enabled / Suspended, 한 번도 켠 적 없으면 빈 문자열
	MFADelete  string `json:"mfaDelete"`

	Encryption []EncryptionRule `json:"encryption"`

	ObjectLock      string `json:"objectLock"`      // Enabled 또는 빈 문자열
	ObjectLockMode  string `json:"objectLockMode"`  // GOVERNANCE / COMPLIANCE
	ObjectLockDays  int32  `json:"objectLockDays"`  //
	ObjectLockYears int32  `json:"objectLockYears"` //

	PublicAccess PublicAccessBlock `json:"publicAccess"`
	Tags         []Tag             `json:"tags"`
	Policy       string            `json:"policy"` // 보기 좋게 들여쓴 JSON
	CORS         []CORSRule        `json:"cors"`
	Lifecycle    []LifecycleRule   `json:"lifecycle"`

	Sections map[string]SectionStatus `json:"sections"`
}

// 해당 설정이 없을 때 S3가 돌려주는 오류 코드
var notConfiguredCodes = map[string]bool{
	"NoSuchBucketPolicy":                             true,
	"NoSuchTagSet":                                   true,
	"NoSuchTagSetError":                              true,
	"NoSuchCORSConfiguration":                        true,
	"NoSuchLifecycleConfiguration":                   true,
	"ServerSideEncryptionConfigurationNotFoundError": true,
	"ObjectLockConfigurationNotFoundError":           true,
	"NoSuchPublicAccessBlockConfiguration":           true,
	// S3 호환 스토리지가 쓰는 코드
	"NoSuchConfiguration":       true,
	"NoSuchPolicyConfiguration": true,
}

// isNotConfigured는 "해당 설정이 없다"는 응답인지 판단한다.
// 알려진 코드 외에도 스토리지마다 이름이 달라서, 버킷 자체가 없는 경우를 뺀 "NoSuch…" 코드와 404 응답은 설정 없음으로 본다.
func isNotConfigured(err error) bool {
	var apiErr smithy.APIError
	if !errors.As(err, &apiErr) {
		return false
	}
	code := apiErr.ErrorCode()
	if code == "NoSuchBucket" {
		return false
	}
	if notConfiguredCodes[code] || strings.HasPrefix(code, "NoSuch") {
		return true
	}
	var re interface{ HTTPStatusCode() int }
	return errors.As(err, &re) && re.HTTPStatusCode() == http.StatusNotFound
}

// 스토리지가 기능을 지원하지 않을 때의 오류 코드
var unsupportedCodes = map[string]bool{
	"NotImplemented":   true,
	"MethodNotAllowed": true,
	"XNotImplemented":  true,
}

// GetBucketInfo는 버킷 설정을 항목별로 동시에 조회한다.
// 일부 항목이 실패해도 나머지는 채워서 반환하고, describe로 오류 메시지를 만든다.
// 버킷 자체에 접근할 수 없는 경우(모든 항목 실패)도 오류 대신 Sections로 알린다.
func GetBucketInfo(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, describe func(error) error) BucketInfo {
	info := BucketInfo{
		Name:       bucket,
		Encryption: []EncryptionRule{},
		Tags:       []Tag{},
		CORS:       []CORSRule{},
		Lifecycle:  []LifecycleRule{},
		Sections:   map[string]SectionStatus{},
	}
	var mu sync.Mutex
	var wg sync.WaitGroup

	// run은 항목 조회 하나를 고루틴으로 실행하고 결과 상태를 기록한다.
	// fn은 info를 고칠 때 mu를 잡은 상태로 호출되는 apply를 반환한다.
	run := func(sec string, fn func() (apply func() bool, err error)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			apply, err := fn()
			mu.Lock()
			defer mu.Unlock()
			info.Sections[sec] = classify(err, describe)
			if err == nil && apply != nil && !apply() {
				info.Sections[sec] = SectionStatus{State: SectionNone}
			}
		}()
	}

	run(SecGeneral, func() (func() bool, error) {
		in := &s3.ListBucketsInput{Prefix: aws.String(bucket)}
		p := s3.NewListBucketsPaginator(c, in)
		for p.HasMorePages() {
			res, err := p.NextPage(ctx)
			if err != nil {
				return nil, err
			}
			for _, b := range res.Buckets {
				if aws.ToString(b.Name) == bucket {
					created := b.CreationDate
					return func() bool {
						if created != nil && !created.IsZero() {
							info.CreationDate = created.UTC().Format(time.RFC3339)
						}
						return true
					}, nil
				}
			}
		}
		return func() bool { return false }, nil
	})

	run(SecRegion, func() (func() bool, error) {
		res, err := c.GetBucketLocation(ctx, &s3.GetBucketLocationInput{Bucket: aws.String(bucket)}, opt)
		if err != nil {
			return nil, err
		}
		return func() bool {
			info.Region = string(res.LocationConstraint)
			return true // 빈 값은 기본 리전(us-east-1)이라는 뜻이므로 화면에서 표시
		}, nil
	})

	run(SecOwner, func() (func() bool, error) {
		res, err := c.GetBucketAcl(ctx, &s3.GetBucketAclInput{Bucket: aws.String(bucket)}, opt)
		if err != nil {
			return nil, err
		}
		return func() bool {
			info.Owner = ownerName(res.Owner)
			return info.Owner != ""
		}, nil
	})

	run(SecVersioning, func() (func() bool, error) {
		res, err := c.GetBucketVersioning(ctx, &s3.GetBucketVersioningInput{Bucket: aws.String(bucket)}, opt)
		if err != nil {
			return nil, err
		}
		return func() bool {
			info.Versioning = string(res.Status)
			info.MFADelete = string(res.MFADelete)
			return true // 빈 값도 "사용 안 함"으로 표시
		}, nil
	})

	run(SecEncryption, func() (func() bool, error) {
		res, err := c.GetBucketEncryption(ctx, &s3.GetBucketEncryptionInput{Bucket: aws.String(bucket)}, opt)
		if err != nil {
			return nil, err
		}
		return func() bool {
			if res.ServerSideEncryptionConfiguration == nil {
				return false
			}
			for _, r := range res.ServerSideEncryptionConfiguration.Rules {
				er := EncryptionRule{BucketKeyEnabled: aws.ToBool(r.BucketKeyEnabled)}
				if d := r.ApplyServerSideEncryptionByDefault; d != nil {
					er.Algorithm = string(d.SSEAlgorithm)
					er.KMSKeyID = aws.ToString(d.KMSMasterKeyID)
				}
				info.Encryption = append(info.Encryption, er)
			}
			return len(info.Encryption) > 0
		}, nil
	})

	run(SecObjectLock, func() (func() bool, error) {
		res, err := c.GetObjectLockConfiguration(ctx, &s3.GetObjectLockConfigurationInput{Bucket: aws.String(bucket)}, opt)
		if err != nil {
			return nil, err
		}
		return func() bool {
			cfg := res.ObjectLockConfiguration
			if cfg == nil || cfg.ObjectLockEnabled == "" {
				return false
			}
			info.ObjectLock = string(cfg.ObjectLockEnabled)
			if cfg.Rule != nil && cfg.Rule.DefaultRetention != nil {
				dr := cfg.Rule.DefaultRetention
				info.ObjectLockMode = string(dr.Mode)
				info.ObjectLockDays = aws.ToInt32(dr.Days)
				info.ObjectLockYears = aws.ToInt32(dr.Years)
			}
			return true
		}, nil
	})

	run(SecPublicAccess, func() (func() bool, error) {
		res, err := c.GetPublicAccessBlock(ctx, &s3.GetPublicAccessBlockInput{Bucket: aws.String(bucket)}, opt)
		if err != nil {
			return nil, err
		}
		return func() bool {
			cfg := res.PublicAccessBlockConfiguration
			if cfg == nil {
				return false
			}
			info.PublicAccess = PublicAccessBlock{
				BlockPublicAcls:       aws.ToBool(cfg.BlockPublicAcls),
				IgnorePublicAcls:      aws.ToBool(cfg.IgnorePublicAcls),
				BlockPublicPolicy:     aws.ToBool(cfg.BlockPublicPolicy),
				RestrictPublicBuckets: aws.ToBool(cfg.RestrictPublicBuckets),
			}
			return true
		}, nil
	})

	run(SecTags, func() (func() bool, error) {
		res, err := c.GetBucketTagging(ctx, &s3.GetBucketTaggingInput{Bucket: aws.String(bucket)}, opt)
		if err != nil {
			return nil, err
		}
		return func() bool {
			for _, t := range res.TagSet {
				info.Tags = append(info.Tags, Tag{Key: aws.ToString(t.Key), Value: aws.ToString(t.Value)})
			}
			sort.Slice(info.Tags, func(i, j int) bool { return info.Tags[i].Key < info.Tags[j].Key })
			return len(info.Tags) > 0
		}, nil
	})

	run(SecPolicy, func() (func() bool, error) {
		res, err := c.GetBucketPolicy(ctx, &s3.GetBucketPolicyInput{Bucket: aws.String(bucket)}, opt)
		if err != nil {
			return nil, err
		}
		return func() bool {
			info.Policy = prettyJSON(aws.ToString(res.Policy))
			return info.Policy != ""
		}, nil
	})

	run(SecCORS, func() (func() bool, error) {
		res, err := c.GetBucketCors(ctx, &s3.GetBucketCorsInput{Bucket: aws.String(bucket)}, opt)
		if err != nil {
			return nil, err
		}
		return func() bool {
			for _, r := range res.CORSRules {
				info.CORS = append(info.CORS, CORSRule{AllowedOrigins: nonNil(r.AllowedOrigins), AllowedMethods: nonNil(r.AllowedMethods)})
			}
			return len(info.CORS) > 0
		}, nil
	})

	run(SecLifecycle, func() (func() bool, error) {
		res, err := c.GetBucketLifecycleConfiguration(ctx, &s3.GetBucketLifecycleConfigurationInput{Bucket: aws.String(bucket)}, opt)
		if err != nil {
			return nil, err
		}
		return func() bool {
			for _, r := range res.Rules {
				lr := LifecycleRule{ID: aws.ToString(r.ID), Status: string(r.Status), Prefix: lifecyclePrefix(r)}
				if r.Expiration != nil {
					lr.ExpirationDays = aws.ToInt32(r.Expiration.Days)
				}
				info.Lifecycle = append(info.Lifecycle, lr)
			}
			return len(info.Lifecycle) > 0
		}, nil
	})

	wg.Wait()
	return info
}

// classify는 항목 조회 오류를 상태로 바꾼다.
func classify(err error, describe func(error) error) SectionStatus {
	if err == nil {
		return SectionStatus{State: SectionOK}
	}
	var apiErr smithy.APIError
	if errors.As(err, &apiErr) {
		code := apiErr.ErrorCode()
		if isNotConfigured(err) {
			return SectionStatus{State: SectionNone}
		}
		if unsupportedCodes[code] {
			return SectionStatus{State: SectionUnsupported, Message: describe(err).Error()}
		}
	}
	return SectionStatus{State: SectionError, Message: describe(err).Error()}
}

func lifecyclePrefix(r types.LifecycleRule) string {
	if r.Filter != nil {
		if p := aws.ToString(r.Filter.Prefix); p != "" {
			return p
		}
		if r.Filter.And != nil {
			return aws.ToString(r.Filter.And.Prefix)
		}
	}
	return aws.ToString(r.Prefix) //nolint:staticcheck // 예전 형식 규칙 호환
}

func prettyJSON(s string) string {
	if s == "" {
		return ""
	}
	var buf bytes.Buffer
	if err := json.Indent(&buf, []byte(s), "", "  "); err != nil {
		return s
	}
	return buf.String()
}

func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}
