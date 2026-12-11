// Package browser는 버킷·객체 목록 조회 등 탐색용 S3 호출을 담당한다. Wails에 의존하지 않는다.
package browser

import (
	"context"
	"errors"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/s3/manager"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"

	"s3-explorer/internal/i18n"
)

// Delimiter는 폴더처럼 보이게 하는 구분자다.
const Delimiter = "/"

// DefaultPageSize는 목록 한 페이지의 최대 키 수다 (S3 최대값).
const DefaultPageSize = 1000

// Bucket은 버킷 목록의 한 항목이다.
type Bucket struct {
	Name         string `json:"name"`
	CreationDate string `json:"creationDate"` // RFC3339, 없으면 빈 문자열
}

// Entry는 현재 prefix 아래의 폴더 또는 객체 하나다.
type Entry struct {
	Key          string `json:"key"`                    // 전체 키 (폴더는 "/"로 끝남)
	Name         string `json:"name"`                   // 현재 prefix를 뺀 표시 이름 (폴더는 "/" 제외)
	IsFolder     bool   `json:"isFolder"`               //
	Size         int64  `json:"size"`                   // 폴더는 0
	LastModified string `json:"lastModified"`           // RFC3339, 폴더는 빈 문자열
	ETag         string `json:"etag"`                   //
	StorageClass string `json:"storageClass"`           //
	VersionID    string `json:"versionId,omitempty"`    // 버전 목록(ListVersions)에서만. 버전 관리 전에 만든 객체는 "null"
	IsLatest     bool   `json:"isLatest,omitempty"`     // 버전 목록에서만. 현재 버전
	DeleteMarker bool   `json:"deleteMarker,omitempty"` // 버전 목록에서만. 삭제 표시
}

// Page는 목록 조회 한 번의 결과다.
type Page struct {
	Entries   []Entry `json:"entries"`
	NextToken string  `json:"nextToken"` // 다음 페이지 토큰. 비어 있으면 마지막 페이지
}

// ObjectDetail은 HeadObject 결과다.
type ObjectDetail struct {
	Key                string            `json:"key"`
	Size               int64             `json:"size"`
	LastModified       string            `json:"lastModified"`
	ETag               string            `json:"etag"`
	ContentType        string            `json:"contentType"`
	ContentEncoding    string            `json:"contentEncoding"`
	ContentDisposition string            `json:"contentDisposition"`
	CacheControl       string            `json:"cacheControl"`
	StorageClass       string            `json:"storageClass"`
	VersionID          string            `json:"versionId"`
	Metadata           map[string]string `json:"metadata"`
}

// Browser는 하나의 S3 클라이언트에 대한 탐색 기능이다.
type Browser struct {
	client *s3.Client
	// resolveRegion이 true면(AWS S3) 버킷별 리전을 조회해 요청에 적용한다.
	resolveRegion bool

	mu      sync.Mutex
	regions map[string]string
}

// New는 Browser를 만든다. AWS S3에 연결할 때는 resolveRegion을 true로 준다.
func New(client *s3.Client, resolveRegion bool) *Browser {
	return &Browser{client: client, resolveRegion: resolveRegion, regions: map[string]string{}}
}

// Client는 이 Browser가 쓰는 S3 클라이언트다.
func (b *Browser) Client() *s3.Client { return b.client }

// ListBuckets는 버킷 목록을 이름순으로 반환한다.
func (b *Browser) ListBuckets(ctx context.Context) ([]Bucket, error) {
	var out []Bucket
	p := s3.NewListBucketsPaginator(b.client, &s3.ListBucketsInput{})
	for p.HasMorePages() {
		res, err := p.NextPage(ctx)
		if err != nil {
			return nil, err
		}
		for _, bk := range res.Buckets {
			out = append(out, Bucket{Name: aws.ToString(bk.Name), CreationDate: formatTime(bk.CreationDate)})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	if out == nil {
		out = []Bucket{}
	}
	return out, nil
}

// List는 prefix 바로 아래의 폴더와 객체를 한 페이지 조회한다.
// prefix는 빈 문자열(버킷 루트)이거나 "/"로 끝나야 한다.
func (b *Browser) List(ctx context.Context, bucket, prefix, token string, pageSize int32) (Page, error) {
	if pageSize <= 0 || pageSize > DefaultPageSize {
		pageSize = DefaultPageSize
	}
	in := &s3.ListObjectsV2Input{
		Bucket:    aws.String(bucket),
		Delimiter: aws.String(Delimiter),
		MaxKeys:   aws.Int32(pageSize),
	}
	if prefix != "" {
		in.Prefix = aws.String(prefix)
	}
	if token != "" {
		in.ContinuationToken = aws.String(token)
	}

	opt, err := b.regionOption(ctx, bucket)
	if err != nil {
		return Page{}, err
	}
	res, err := b.client.ListObjectsV2(ctx, in, opt)
	if err != nil {
		return Page{}, err
	}

	entries := make([]Entry, 0, len(res.CommonPrefixes)+len(res.Contents))
	for _, cp := range res.CommonPrefixes {
		key := aws.ToString(cp.Prefix)
		entries = append(entries, Entry{
			Key:      key,
			Name:     strings.TrimSuffix(strings.TrimPrefix(key, prefix), Delimiter),
			IsFolder: true,
		})
	}
	for _, obj := range res.Contents {
		key := aws.ToString(obj.Key)
		if key == prefix { // 폴더 표시용 0바이트 객체 ("a/b/")는 숨긴다
			continue
		}
		entries = append(entries, Entry{
			Key:          key,
			Name:         strings.TrimPrefix(key, prefix),
			Size:         aws.ToInt64(obj.Size),
			LastModified: formatTime(obj.LastModified),
			ETag:         strings.Trim(aws.ToString(obj.ETag), `"`),
			StorageClass: string(obj.StorageClass),
		})
	}

	page := Page{Entries: entries}
	if aws.ToBool(res.IsTruncated) {
		page.NextToken = aws.ToString(res.NextContinuationToken)
	}
	return page, nil
}

// ListVersions는 prefix 바로 아래의 폴더와, 객체의 모든 버전·삭제 표시를 한 페이지 조회한다.
// 한 페이지의 개수는 버전·삭제 표시·폴더를 모두 합쳐 센다. 그래서 한 객체의 버전이 다음 페이지로 이어질 수 있다.
// token은 이전 페이지의 NextToken이다 ("<버전 ID 마커>\n<키 마커>". 버전 ID에는 줄바꿈이 없다).
func (b *Browser) ListVersions(ctx context.Context, bucket, prefix, token string, pageSize int32) (Page, error) {
	if pageSize <= 0 || pageSize > DefaultPageSize {
		pageSize = DefaultPageSize
	}
	in := &s3.ListObjectVersionsInput{
		Bucket:    aws.String(bucket),
		Delimiter: aws.String(Delimiter),
		MaxKeys:   aws.Int32(pageSize),
	}
	if prefix != "" {
		in.Prefix = aws.String(prefix)
	}
	if token != "" {
		vid, key, _ := strings.Cut(token, "\n")
		in.KeyMarker = aws.String(key)
		if vid != "" {
			in.VersionIdMarker = aws.String(vid)
		}
	}

	opt, err := b.regionOption(ctx, bucket)
	if err != nil {
		return Page{}, err
	}
	res, err := b.client.ListObjectVersions(ctx, in, opt)
	if err != nil {
		return Page{}, err
	}

	entries := make([]Entry, 0, len(res.CommonPrefixes)+len(res.Versions)+len(res.DeleteMarkers))
	for _, cp := range res.CommonPrefixes {
		key := aws.ToString(cp.Prefix)
		entries = append(entries, Entry{
			Key:      key,
			Name:     strings.TrimSuffix(strings.TrimPrefix(key, prefix), Delimiter),
			IsFolder: true,
		})
	}
	for _, v := range res.Versions {
		key := aws.ToString(v.Key)
		if key == prefix { // 폴더 표시용 객체는 숨긴다
			continue
		}
		entries = append(entries, Entry{
			Key:          key,
			Name:         strings.TrimPrefix(key, prefix),
			Size:         aws.ToInt64(v.Size),
			LastModified: formatTime(v.LastModified),
			ETag:         strings.Trim(aws.ToString(v.ETag), `"`),
			StorageClass: string(v.StorageClass),
			VersionID:    aws.ToString(v.VersionId),
			IsLatest:     aws.ToBool(v.IsLatest),
		})
	}
	for _, d := range res.DeleteMarkers {
		key := aws.ToString(d.Key)
		if key == prefix {
			continue
		}
		entries = append(entries, Entry{
			Key:          key,
			Name:         strings.TrimPrefix(key, prefix),
			LastModified: formatTime(d.LastModified),
			VersionID:    aws.ToString(d.VersionId),
			IsLatest:     aws.ToBool(d.IsLatest),
			DeleteMarker: true,
		})
	}

	page := Page{Entries: entries}
	if aws.ToBool(res.IsTruncated) {
		key, vid := aws.ToString(res.NextKeyMarker), aws.ToString(res.NextVersionIdMarker)
		if key != "" { // 마커 없이 잘렸다고만 하면 같은 페이지를 되풀이하게 되므로 거기서 멈춘다
			page.NextToken = vid + "\n" + key
		}
	}
	return page, nil
}

// Head는 객체 메타데이터를 조회한다.
func (b *Browser) Head(ctx context.Context, bucket, key string) (ObjectDetail, error) {
	opt, err := b.regionOption(ctx, bucket)
	if err != nil {
		return ObjectDetail{}, err
	}
	res, err := b.client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)}, opt)
	if err != nil {
		return ObjectDetail{}, err
	}
	md := res.Metadata
	if md == nil {
		md = map[string]string{}
	}
	return ObjectDetail{
		Key:                key,
		Size:               aws.ToInt64(res.ContentLength),
		LastModified:       formatTime(res.LastModified),
		ETag:               strings.Trim(aws.ToString(res.ETag), `"`),
		ContentType:        aws.ToString(res.ContentType),
		ContentEncoding:    aws.ToString(res.ContentEncoding),
		ContentDisposition: aws.ToString(res.ContentDisposition),
		CacheControl:       aws.ToString(res.CacheControl),
		StorageClass:       string(res.StorageClass),
		VersionID:          aws.ToString(res.VersionId),
		Metadata:           md,
	}, nil
}

// MultipartUpload는 완료되지 않은 멀티파트 업로드 하나다.
type MultipartUpload struct {
	Key       string `json:"key"`
	UploadID  string `json:"uploadId"`
	Initiated string `json:"initiated"` // RFC3339
}

// maxMultipartList는 한 번에 보여 줄 미완료 업로드 최대 수다.
const maxMultipartList = 5000

// ListMultipartUploads는 버킷의 미완료 멀티파트 업로드를 시작 시각순으로 반환한다.
// 개수가 많으면 maxMultipartList개까지만 반환하고 truncated=true.
func (b *Browser) ListMultipartUploads(ctx context.Context, bucket string) (out []MultipartUpload, truncated bool, err error) {
	opt, err := b.regionOption(ctx, bucket)
	if err != nil {
		return nil, false, err
	}
	in := &s3.ListMultipartUploadsInput{Bucket: aws.String(bucket)}
	out = []MultipartUpload{}
	for {
		res, err := b.client.ListMultipartUploads(ctx, in, opt)
		if err != nil {
			return nil, false, err
		}
		for _, u := range res.Uploads {
			out = append(out, MultipartUpload{
				Key: aws.ToString(u.Key), UploadID: aws.ToString(u.UploadId), Initiated: formatTime(u.Initiated),
			})
		}
		if len(out) >= maxMultipartList {
			return out[:maxMultipartList], true, nil
		}
		if !aws.ToBool(res.IsTruncated) {
			break
		}
		in.KeyMarker, in.UploadIdMarker = res.NextKeyMarker, res.NextUploadIdMarker
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Initiated < out[j].Initiated })
	return out, false, nil
}

// AbortMultipartUpload는 미완료 멀티파트 업로드를 취소해 업로드된 파트를 지운다.
func (b *Browser) AbortMultipartUpload(ctx context.Context, bucket, key, uploadID string) error {
	opt, err := b.regionOption(ctx, bucket)
	if err != nil {
		return err
	}
	_, err = b.client.AbortMultipartUpload(ctx, &s3.AbortMultipartUploadInput{
		Bucket: aws.String(bucket), Key: aws.String(key), UploadId: aws.String(uploadID),
	}, opt)
	return err
}

// RegionOption은 버킷에 요청할 때 적용할 옵션(AWS S3이면 버킷 리전)을 반환한다.
func (b *Browser) RegionOption(ctx context.Context, bucket string) (func(*s3.Options), error) {
	return b.regionOption(ctx, bucket)
}

// regionOption은 AWS S3일 때 버킷 리전을 요청에 적용하는 옵션을 반환한다.
func (b *Browser) regionOption(ctx context.Context, bucket string) (func(*s3.Options), error) {
	noop := func(*s3.Options) {}
	if !b.resolveRegion {
		return noop, nil
	}
	b.mu.Lock()
	region, ok := b.regions[bucket]
	b.mu.Unlock()
	if !ok {
		r, err := manager.GetBucketRegion(ctx, b.client, bucket)
		if err != nil {
			var nf manager.BucketNotFound
			if errors.As(err, &nf) {
				return nil, &smithy.GenericAPIError{Code: "NoSuchBucket", Message: i18n.T("버킷을 찾을 수 없습니다")}
			}
			return nil, err
		}
		region = r
		b.mu.Lock()
		b.regions[bucket] = region
		b.mu.Unlock()
	}
	return func(o *s3.Options) { o.Region = region }, nil
}

func formatTime(t *time.Time) string {
	if t == nil || t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}
