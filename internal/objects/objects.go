package objects

import (
	"context"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"

	"s3-explorer/internal/i18n"
)

// Metadata는 사용자가 편집할 수 있는 객체 속성이다.
type Metadata struct {
	ContentType        string            `json:"contentType"`
	ContentEncoding    string            `json:"contentEncoding"`
	ContentDisposition string            `json:"contentDisposition"`
	ContentLanguage    string            `json:"contentLanguage"`
	CacheControl       string            `json:"cacheControl"`
	Expires            string            `json:"expires"` // HTTP 날짜 문자열 그대로 (비우면 없음)
	UserMetadata       map[string]string `json:"userMetadata"`
}

func metadataFromHead(h *s3.HeadObjectOutput) Metadata {
	if h == nil {
		return Metadata{UserMetadata: map[string]string{}}
	}
	md := Metadata{
		ContentType:        aws.ToString(h.ContentType),
		ContentEncoding:    aws.ToString(h.ContentEncoding),
		ContentDisposition: aws.ToString(h.ContentDisposition),
		ContentLanguage:    aws.ToString(h.ContentLanguage),
		CacheControl:       aws.ToString(h.CacheControl),
		Expires:            aws.ToString(h.ExpiresString),
		UserMetadata:       h.Metadata,
	}
	if md.UserMetadata == nil {
		md.UserMetadata = map[string]string{}
	}
	return md
}

func optional(s string) *string {
	if s = strings.TrimSpace(s); s == "" {
		return nil
	}
	return aws.String(s)
}

func parseExpires(s string) *time.Time {
	if s = strings.TrimSpace(s); s == "" {
		return nil
	}
	for _, layout := range []string{time.RFC1123, time.RFC1123Z, time.RFC3339} {
		if t, err := time.Parse(layout, s); err == nil {
			return &t
		}
	}
	return nil
}

func (m Metadata) applyCopy(in *s3.CopyObjectInput) {
	in.ContentType, in.ContentEncoding = optional(m.ContentType), optional(m.ContentEncoding)
	in.ContentDisposition, in.ContentLanguage = optional(m.ContentDisposition), optional(m.ContentLanguage)
	in.CacheControl, in.Expires = optional(m.CacheControl), parseExpires(m.Expires)
	in.Metadata = m.UserMetadata
}

func (m Metadata) applyCreate(in *s3.CreateMultipartUploadInput) {
	in.ContentType, in.ContentEncoding = optional(m.ContentType), optional(m.ContentEncoding)
	in.ContentDisposition, in.ContentLanguage = optional(m.ContentDisposition), optional(m.ContentLanguage)
	in.CacheControl, in.Expires = optional(m.CacheControl), parseExpires(m.Expires)
	in.Metadata = m.UserMetadata
}

// Validate는 사용자 메타데이터 키 형식을 검사한다. (HTTP 헤더 이름으로 쓸 수 있어야 함)
func (m Metadata) Validate() error {
	for k := range m.UserMetadata {
		if k == "" {
			return i18n.New("메타데이터 키가 비어 있습니다")
		}
		for _, r := range k {
			if r > 127 || !(r == '-' || r == '_' || r == '.' || ('a' <= r && r <= 'z') || ('A' <= r && r <= 'Z') || ('0' <= r && r <= '9')) {
				return i18n.Errorf("메타데이터 키 %q에는 영문·숫자·-_. 만 쓸 수 있습니다", k)
			}
		}
	}
	if m.Expires != "" && parseExpires(m.Expires) == nil {
		return i18n.New("Expires는 HTTP 날짜 형식이어야 합니다 (예: Mon, 02 Jan 2006 15:04:05 GMT)")
	}
	return nil
}

// GetMetadata는 객체의 편집 가능한 속성을 조회한다.
func GetMetadata(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key string) (Metadata, error) {
	h, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)}, opt)
	if err != nil {
		return Metadata{}, err
	}
	return metadataFromHead(h), nil
}

// UpdateMetadata는 객체를 자기 자신으로 복사하며 속성을 바꾼다. (S3는 속성만 따로 바꿀 수 없음)
// 버전 관리가 켜진 버킷에서는 새 버전이 생긴다.
func UpdateMetadata(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key string, md Metadata, partConcurrency int) error {
	if err := md.Validate(); err != nil {
		return err
	}
	h, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)}, opt)
	if err != nil {
		return err
	}
	if md.UserMetadata == nil {
		md.UserMetadata = map[string]string{}
	}
	return Copy(ctx, c, opt, CopySpec{
		SrcBucket: bucket, SrcKey: key, DstBucket: bucket, DstKey: key,
		Size: aws.ToInt64(h.ContentLength), Replace: &md, Head: h, PartConcurrency: partConcurrency,
	})
}

// Tag는 객체 태그 하나다.
type Tag struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

// GetTags는 객체 태그를 키 순으로 반환한다.
func GetTags(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key string) ([]Tag, error) {
	out, err := c.GetObjectTagging(ctx, &s3.GetObjectTaggingInput{Bucket: aws.String(bucket), Key: aws.String(key)}, opt)
	if err != nil {
		return nil, err
	}
	tags := make([]Tag, 0, len(out.TagSet))
	for _, t := range out.TagSet {
		tags = append(tags, Tag{Key: aws.ToString(t.Key), Value: aws.ToString(t.Value)})
	}
	sort.Slice(tags, func(i, j int) bool { return tags[i].Key < tags[j].Key })
	return tags, nil
}

// PutTags는 객체 태그를 통째로 바꾼다. 빈 목록이면 태그를 모두 지운다.
func PutTags(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key string, tags []Tag) error {
	set, err := toTagSet(tags, 10, i18n.T("객체당"))
	if err != nil {
		return err
	}
	if len(set) == 0 {
		_, err := c.DeleteObjectTagging(ctx, &s3.DeleteObjectTaggingInput{Bucket: aws.String(bucket), Key: aws.String(key)}, opt)
		return err
	}
	_, err = c.PutObjectTagging(ctx, &s3.PutObjectTaggingInput{
		Bucket: aws.String(bucket), Key: aws.String(key), Tagging: &types.Tagging{TagSet: set},
	}, opt)
	return err
}

// toTagSet은 태그를 검사해 SDK 형식으로 바꾼다 (키 1~128자, 값 256자 이하, 키 중복 금지, 최대 max개).
func toTagSet(tags []Tag, max int, scope string) ([]types.Tag, error) {
	if len(tags) > max {
		return nil, i18n.Errorf("태그는 %s 최대 %d개까지 붙일 수 있습니다", scope, max)
	}
	seen := map[string]bool{}
	set := make([]types.Tag, 0, len(tags))
	for _, t := range tags {
		k := strings.TrimSpace(t.Key)
		switch {
		case k == "":
			return nil, i18n.New("태그 키가 비어 있습니다")
		case len([]rune(k)) > 128:
			return nil, i18n.Errorf("태그 키는 128자 이하여야 합니다: %s", k)
		case len([]rune(t.Value)) > 256:
			return nil, i18n.Errorf("태그 값은 256자 이하여야 합니다: %s", k)
		case seen[k]:
			return nil, i18n.Errorf("태그 키가 중복됩니다: %s", k)
		}
		seen[k] = true
		set = append(set, types.Tag{Key: aws.String(k), Value: aws.String(t.Value)})
	}
	return set, nil
}

// MaxPresignExpiry는 SigV4 Presigned URL의 최대 유효 기간(7일)이다.
const MaxPresignExpiry = 7 * 24 * time.Hour

// Presign은 객체를 내려받을 수 있는 Presigned URL을 만든다.
// attachment가 true면 브라우저가 내려받기 창을 띄우도록 Content-Disposition을 지정한다.
// 자격 증명이 임시(세션 토큰)면 실제 유효 기간은 자격 증명 만료 시각까지로 짧아질 수 있다.
func Presign(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key string, expires time.Duration, attachment bool) (string, error) {
	if expires <= 0 || expires > MaxPresignExpiry {
		return "", i18n.New("유효 기간은 1초 이상 7일 이하여야 합니다")
	}
	in := &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)}
	if attachment {
		name := key[strings.LastIndex(key, "/")+1:]
		in.ResponseContentDisposition = aws.String(`attachment; filename*=UTF-8''` + url.PathEscape(name))
	}
	ps := s3.NewPresignClient(c, func(o *s3.PresignOptions) {
		o.ClientOptions = append(o.ClientOptions, opt)
	})
	req, err := ps.PresignGetObject(ctx, in, s3.WithPresignExpires(expires))
	if err != nil {
		return "", err
	}
	return req.URL, nil
}

// ValidateName은 폴더·파일 이름(경로 구분자 없는 한 단계)을 검사한다.
func ValidateName(name string) error {
	switch {
	case strings.TrimSpace(name) == "":
		return i18n.New("이름을 입력하세요")
	case strings.Contains(name, "/"):
		return i18n.New("이름에 / 를 쓸 수 없습니다")
	case name == "." || name == "..":
		return i18n.New(". 또는 .. 은 이름으로 쓸 수 없습니다")
	case len(name) > 1024:
		return i18n.New("이름이 너무 깁니다")
	}
	return nil
}

// ErrExists는 같은 이름의 객체나 폴더가 이미 있을 때 반환된다.
var ErrExists = i18n.Lazy("같은 이름의 항목이 이미 있습니다")

// CreateFolder는 prefix 아래에 폴더 표시 객체("이름/")를 만든다.
func CreateFolder(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, prefix, name string) (string, error) {
	if err := ValidateName(name); err != nil {
		return "", err
	}
	key := prefix + name + "/"
	exists, err := PrefixExists(ctx, c, opt, bucket, key)
	if err != nil {
		return "", err
	}
	if exists {
		return "", ErrExists
	}
	_, err = c.PutObject(ctx, &s3.PutObjectInput{
		Bucket: aws.String(bucket), Key: aws.String(key), Body: strings.NewReader(""), ContentLength: aws.Int64(0),
	}, opt)
	return key, err
}

// PrefixExists는 key와 같은 객체가 있거나(파일) key로 시작하는 객체가 하나라도 있으면(폴더) true다.
func PrefixExists(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key string) (bool, error) {
	out, err := c.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String(bucket), Prefix: aws.String(key), MaxKeys: aws.Int32(1)}, opt)
	if err != nil {
		return false, err
	}
	return len(out.Contents) > 0, nil
}

// ValidateBucketName은 S3 버킷 이름 규칙을 검사한다.
func ValidateBucketName(name string) error {
	if len(name) < 3 || len(name) > 63 {
		return i18n.New("버킷 이름은 3~63자여야 합니다")
	}
	for i, r := range name {
		ok := ('a' <= r && r <= 'z') || ('0' <= r && r <= '9') || r == '-' || r == '.'
		if !ok {
			return i18n.New("버킷 이름에는 영문 소문자·숫자·하이픈(-)·마침표(.)만 쓸 수 있습니다")
		}
		if (i == 0 || i == len(name)-1) && (r == '-' || r == '.') {
			return i18n.New("버킷 이름은 영문 소문자나 숫자로 시작하고 끝나야 합니다")
		}
	}
	if strings.Contains(name, "..") {
		return i18n.New("버킷 이름에 마침표를 연속으로 쓸 수 없습니다")
	}
	return nil
}

// CreateBucket은 버킷을 만든다. region이 us-east-1이 아니면 LocationConstraint를 지정한다(AWS 규칙).
func CreateBucket(ctx context.Context, c *s3.Client, name, region string) error {
	if err := ValidateBucketName(name); err != nil {
		return err
	}
	in := &s3.CreateBucketInput{Bucket: aws.String(name)}
	if region != "" && region != "us-east-1" {
		in.CreateBucketConfiguration = &types.CreateBucketConfiguration{LocationConstraint: types.BucketLocationConstraint(region)}
	}
	_, err := c.CreateBucket(ctx, in, func(o *s3.Options) {
		if region != "" {
			o.Region = region
		}
	})
	return err
}

// DeleteBucket은 빈 버킷을 삭제한다. 비어 있지 않으면 서버가 BucketNotEmpty 오류를 낸다.
func DeleteBucket(ctx context.Context, c *s3.Client, opt func(*s3.Options), name string) error {
	_, err := c.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: aws.String(name)}, opt)
	return err
}
