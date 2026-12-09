package objects

import (
	"context"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"

	"s3-explorer/internal/i18n"
)

// 객체 정보 항목 이름 (ObjectInfo.Sections의 키). 기본 정보(HeadObject)는 실패하면 전체 오류로 반환한다.
const (
	SecObjTags = "tags"
	SecObjACL  = "acl"
)

// Checksum은 객체에 저장된 체크섬 하나다.
type Checksum struct {
	Algorithm string `json:"algorithm"`
	Value     string `json:"value"`
}

// Grant는 ACL 권한 부여 하나다.
type Grant struct {
	Grantee    string `json:"grantee"` // 표시용 이름
	Type       string `json:"type"`    // CanonicalUser / Group / AmazonCustomerByEmail
	ID         string `json:"id"`      // CanonicalUser
	URI        string `json:"uri"`     // Group
	Email      string `json:"email"`   // AmazonCustomerByEmail
	Permission string `json:"permission"`
}

// ObjectInfo는 객체의 기본 정보와 설정이다.
type ObjectInfo struct {
	Key          string `json:"key"`
	Size         int64  `json:"size"`
	LastModified string `json:"lastModified"` // RFC3339
	ETag         string `json:"etag"`
	StorageClass string `json:"storageClass"`
	VersionID    string `json:"versionId"`
	PartsCount   int32  `json:"partsCount"`

	ContentType        string `json:"contentType"`
	ContentEncoding    string `json:"contentEncoding"`
	ContentDisposition string `json:"contentDisposition"`
	ContentLanguage    string `json:"contentLanguage"`
	CacheControl       string `json:"cacheControl"`
	Expires            string `json:"expires"`
	WebsiteRedirect    string `json:"websiteRedirect"`

	ServerSideEncryption string `json:"serverSideEncryption"`
	KMSKeyID             string `json:"kmsKeyId"`
	BucketKeyEnabled     bool   `json:"bucketKeyEnabled"`
	SSECustomerAlgorithm string `json:"sseCustomerAlgorithm"`

	ObjectLockMode        string `json:"objectLockMode"`
	ObjectLockRetainUntil string `json:"objectLockRetainUntil"` // RFC3339
	ObjectLockLegalHold   string `json:"objectLockLegalHold"`   // ON / OFF

	ChecksumType string     `json:"checksumType"`
	Checksums    []Checksum `json:"checksums"`

	Expiration        string `json:"expiration"` // 수명 주기 만료 예정 (x-amz-expiration 원문)
	Restore           string `json:"restore"`    // 아카이브 복원 상태 (x-amz-restore 원문)
	ReplicationStatus string `json:"replicationStatus"`

	Metadata map[string]string `json:"metadata"`
	Tags     []Tag             `json:"tags"`
	Owner    string            `json:"owner"`
	OwnerID  string            `json:"ownerId"`
	Grants   []Grant           `json:"grants"`

	Sections map[string]SectionStatus `json:"sections"`
}

// GetObjectInfo는 객체 정보를 조회한다. HeadObject가 실패하면 오류를 반환하고,
// 태그·ACL 같은 부가 항목은 실패해도 Sections에 상태만 남긴다.
func GetObjectInfo(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key string, describe func(error) error) (ObjectInfo, error) {
	info := ObjectInfo{
		Key:       key,
		Checksums: []Checksum{},
		Metadata:  map[string]string{},
		Tags:      []Tag{},
		Grants:    []Grant{},
		Sections:  map[string]SectionStatus{},
	}

	var wg sync.WaitGroup
	var tagsRes *s3.GetObjectTaggingOutput
	var aclRes *s3.GetObjectAclOutput
	var tagsErr, aclErr error
	wg.Add(2)
	go func() {
		defer wg.Done()
		tagsRes, tagsErr = c.GetObjectTagging(ctx, &s3.GetObjectTaggingInput{Bucket: aws.String(bucket), Key: aws.String(key)}, opt)
	}()
	go func() {
		defer wg.Done()
		aclRes, aclErr = c.GetObjectAcl(ctx, &s3.GetObjectAclInput{Bucket: aws.String(bucket), Key: aws.String(key)}, opt)
	}()

	head, err := c.HeadObject(ctx, &s3.HeadObjectInput{
		Bucket:       aws.String(bucket),
		Key:          aws.String(key),
		ChecksumMode: types.ChecksumModeEnabled,
	}, opt)
	wg.Wait()
	if err != nil {
		return ObjectInfo{}, err
	}

	info.Size = aws.ToInt64(head.ContentLength)
	info.LastModified = rfc3339(head.LastModified)
	info.ETag = strings.Trim(aws.ToString(head.ETag), `"`)
	info.StorageClass = string(head.StorageClass)
	info.VersionID = aws.ToString(head.VersionId)
	info.PartsCount = aws.ToInt32(head.PartsCount)
	info.ContentType = aws.ToString(head.ContentType)
	info.ContentEncoding = aws.ToString(head.ContentEncoding)
	info.ContentDisposition = aws.ToString(head.ContentDisposition)
	info.ContentLanguage = aws.ToString(head.ContentLanguage)
	info.CacheControl = aws.ToString(head.CacheControl)
	info.Expires = aws.ToString(head.ExpiresString)
	info.WebsiteRedirect = aws.ToString(head.WebsiteRedirectLocation)
	info.ServerSideEncryption = string(head.ServerSideEncryption)
	info.KMSKeyID = aws.ToString(head.SSEKMSKeyId)
	info.BucketKeyEnabled = aws.ToBool(head.BucketKeyEnabled)
	info.SSECustomerAlgorithm = aws.ToString(head.SSECustomerAlgorithm)
	info.ObjectLockMode = string(head.ObjectLockMode)
	info.ObjectLockRetainUntil = rfc3339(head.ObjectLockRetainUntilDate)
	info.ObjectLockLegalHold = string(head.ObjectLockLegalHoldStatus)
	info.ChecksumType = string(head.ChecksumType)
	info.Expiration = aws.ToString(head.Expiration)
	info.Restore = aws.ToString(head.Restore)
	info.ReplicationStatus = string(head.ReplicationStatus)
	for k, v := range head.Metadata {
		info.Metadata[k] = v
	}
	for _, cs := range []struct {
		alg string
		v   *string
	}{
		{"CRC32", head.ChecksumCRC32},
		{"CRC32C", head.ChecksumCRC32C},
		{"CRC64NVME", head.ChecksumCRC64NVME},
		{"MD5", head.ChecksumMD5},
		{"SHA1", head.ChecksumSHA1},
		{"SHA256", head.ChecksumSHA256},
		{"SHA512", head.ChecksumSHA512},
		{"XXHASH3", head.ChecksumXXHASH3},
		{"XXHASH64", head.ChecksumXXHASH64},
		{"XXHASH128", head.ChecksumXXHASH128},
	} {
		if v := aws.ToString(cs.v); v != "" {
			info.Checksums = append(info.Checksums, Checksum{Algorithm: cs.alg, Value: v})
		}
	}

	info.Sections[SecObjTags] = classify(tagsErr, describe)
	if tagsErr == nil {
		for _, t := range tagsRes.TagSet {
			info.Tags = append(info.Tags, Tag{Key: aws.ToString(t.Key), Value: aws.ToString(t.Value)})
		}
		sort.Slice(info.Tags, func(i, j int) bool { return info.Tags[i].Key < info.Tags[j].Key })
		if len(info.Tags) == 0 {
			info.Sections[SecObjTags] = SectionStatus{State: SectionNone}
		}
	}

	info.Sections[SecObjACL] = classify(aclErr, describe)
	if aclErr == nil {
		info.Owner = ownerName(aclRes.Owner)
		if aclRes.Owner != nil {
			info.OwnerID = aws.ToString(aclRes.Owner.ID)
		}
		for _, g := range aclRes.Grants {
			if gr, ok := toGrant(g); ok {
				info.Grants = append(info.Grants, gr)
			}
		}
	}
	return info, nil
}

// ownerName은 소유자·권한 대상을 화면에 보일 이름이다.
// 표시 이름(DisplayName)이 있으면 그것만, 없으면 ID를 쓴다. ID는 Grant.ID·OwnerID로 따로 전달한다.
func ownerName(o *types.Owner) string {
	if o == nil {
		return ""
	}
	if name := aws.ToString(o.DisplayName); name != "" {
		return name
	}
	return aws.ToString(o.ID)
}

func granteeName(g *types.Grantee) string {
	switch {
	case aws.ToString(g.URI) != "":
		uri := aws.ToString(g.URI)
		switch {
		case strings.HasSuffix(uri, "/AllUsers"):
			return i18n.T("모든 사용자 (AllUsers)")
		case strings.HasSuffix(uri, "/AuthenticatedUsers"):
			return i18n.T("인증된 사용자 (AuthenticatedUsers)")
		case strings.HasSuffix(uri, "/LogDelivery"):
			return i18n.T("로그 전달 그룹 (LogDelivery)")
		}
		return uri
	case aws.ToString(g.EmailAddress) != "":
		return aws.ToString(g.EmailAddress)
	default:
		return ownerName(&types.Owner{DisplayName: g.DisplayName, ID: g.ID})
	}
}

func rfc3339(t *time.Time) string {
	if t == nil || t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}
