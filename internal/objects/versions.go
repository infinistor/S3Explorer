package objects

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"

	"s3-explorer/internal/i18n"
)

const (
	// 객체 하나의 버전 목록 최대 개수
	maxVersions = 10000
	// 삭제된 항목을 찾을 때 훑어볼 버전·삭제 표시 최대 개수
	maxDeletedScan = 200000
)

// ErrNotDeleted는 되살리려는 객체가 삭제된 상태가 아닐 때의 오류다.
var ErrNotDeleted = i18n.Lazy("삭제된 객체가 아닙니다. 다른 사용자가 이미 되살렸거나 새로 올렸을 수 있습니다")

// ObjectVersion은 객체의 버전 하나 또는 삭제 표시(delete marker) 하나다.
type ObjectVersion struct {
	Key          string    `json:"key"`
	VersionID    string    `json:"versionId"` // 버전 관리 전에 만들어진 객체는 "null"
	IsLatest     bool      `json:"isLatest"`
	DeleteMarker bool      `json:"deleteMarker"`
	Size         int64     `json:"size"`
	LastModified time.Time `json:"lastModified"`
	ETag         string    `json:"etag"`
	StorageClass string    `json:"storageClass"`
}

// VersionList는 객체 하나의 버전 목록(최신순)이다.
type VersionList struct {
	Versions  []ObjectVersion `json:"versions"`
	Truncated bool            `json:"truncated"` // maxVersions를 넘어 일부만 담음
}

// ListVersions는 key와 정확히 같은 객체의 모든 버전과 삭제 표시를 최신순으로 반환한다.
func ListVersions(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key string) (VersionList, error) {
	var out VersionList
	p := s3.NewListObjectVersionsPaginator(c, &s3.ListObjectVersionsInput{Bucket: aws.String(bucket), Prefix: aws.String(key)})
	for p.HasMorePages() {
		page, err := p.NextPage(ctx, opt)
		if err != nil {
			return out, err
		}
		passed := false // 결과는 키 순서이므로 key보다 뒤의 키가 나오면 더 볼 필요가 없다
		for _, v := range page.Versions {
			k := aws.ToString(v.Key)
			if k > key {
				passed = true
			}
			if k != key {
				continue
			}
			out.Versions = append(out.Versions, ObjectVersion{
				Key: k, VersionID: aws.ToString(v.VersionId), IsLatest: aws.ToBool(v.IsLatest),
				Size: aws.ToInt64(v.Size), LastModified: aws.ToTime(v.LastModified),
				ETag: strings.Trim(aws.ToString(v.ETag), `"`), StorageClass: string(v.StorageClass),
			})
		}
		for _, d := range page.DeleteMarkers {
			k := aws.ToString(d.Key)
			if k > key {
				passed = true
			}
			if k != key {
				continue
			}
			out.Versions = append(out.Versions, ObjectVersion{
				Key: k, VersionID: aws.ToString(d.VersionId), IsLatest: aws.ToBool(d.IsLatest),
				DeleteMarker: true, LastModified: aws.ToTime(d.LastModified),
			})
		}
		if len(out.Versions) >= maxVersions {
			out.Truncated = p.HasMorePages()
			break
		}
		if passed {
			break
		}
	}
	sortNewestFirst(out.Versions)
	return out, nil
}

// 최신순 정렬. 수정 시각이 같으면 현재 버전(IsLatest)을 앞에 둔다.
func sortNewestFirst(vs []ObjectVersion) {
	sort.SliceStable(vs, func(i, j int) bool {
		if vs[i].IsLatest != vs[j].IsLatest {
			return vs[i].IsLatest
		}
		return vs[i].LastModified.After(vs[j].LastModified)
	})
}

// DeletedObject는 현재 버전이 삭제 표시인(삭제됐지만 이전 버전이 남은) 객체다.
type DeletedObject struct {
	Key       string    `json:"key"`
	DeletedAt time.Time `json:"deletedAt"`
	Size      int64     `json:"size"` // 삭제 직전 버전의 크기 (남은 버전이 없으면 0)
	Versions  int       `json:"versions"`
}

// DeletedList는 prefix 아래에서 삭제된 객체 목록이다.
type DeletedList struct {
	Items     []DeletedObject `json:"items"`
	Truncated bool            `json:"truncated"` // maxDeletedScan을 넘어 일부만 훑음
}

// ListDeleted는 prefix 아래(하위 폴더 포함)에서 현재 버전이 삭제 표시인 객체를 찾는다.
// 폴더 표시 객체("/"로 끝나는 키)는 제외한다.
func ListDeleted(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, prefix string) (DeletedList, error) {
	type state struct {
		deleted   bool
		deletedAt time.Time
		size      int64
		sizeAt    time.Time
		versions  int
	}
	keys := map[string]*state{}
	get := func(k string) *state {
		s := keys[k]
		if s == nil {
			s = &state{}
			keys[k] = s
		}
		return s
	}

	var out DeletedList
	scanned := 0
	p := s3.NewListObjectVersionsPaginator(c, &s3.ListObjectVersionsInput{Bucket: aws.String(bucket), Prefix: aws.String(prefix)})
	for p.HasMorePages() {
		page, err := p.NextPage(ctx, opt)
		if err != nil {
			return out, err
		}
		for _, d := range page.DeleteMarkers {
			k := aws.ToString(d.Key)
			if strings.HasSuffix(k, "/") {
				continue
			}
			s := get(k)
			if aws.ToBool(d.IsLatest) {
				s.deleted, s.deletedAt = true, aws.ToTime(d.LastModified)
			}
		}
		for _, v := range page.Versions {
			k := aws.ToString(v.Key)
			if strings.HasSuffix(k, "/") {
				continue
			}
			s := get(k)
			s.versions++
			if t := aws.ToTime(v.LastModified); s.sizeAt.IsZero() || t.After(s.sizeAt) {
				s.size, s.sizeAt = aws.ToInt64(v.Size), t
			}
		}
		scanned += len(page.Versions) + len(page.DeleteMarkers)
		if scanned >= maxDeletedScan && p.HasMorePages() {
			out.Truncated = true
			break
		}
	}
	for k, s := range keys {
		if s.deleted {
			out.Items = append(out.Items, DeletedObject{Key: k, DeletedAt: s.deletedAt, Size: s.size, Versions: s.versions})
		}
	}
	sort.Slice(out.Items, func(i, j int) bool { return out.Items[i].Key < out.Items[j].Key })
	return out, nil
}

// Undelete는 key 위에 쌓인 삭제 표시를 지워, 가장 최근의 실제 버전이 다시 현재 버전이 되게 한다.
func Undelete(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key string) error {
	list, err := ListVersions(ctx, c, opt, bucket, key)
	if err != nil {
		return err
	}
	removed := 0
	for _, v := range list.Versions {
		if !v.DeleteMarker {
			break
		}
		if err := DeleteVersion(ctx, c, opt, bucket, key, v.VersionID); err != nil {
			return err
		}
		removed++
	}
	if removed == 0 {
		return ErrNotDeleted
	}
	return nil
}

// RestoreVersion은 이전 버전을 같은 키에 복사해 새 현재 버전으로 만든다. 기존 버전은 모두 남는다.
func RestoreVersion(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key, versionID string, size int64, partConcurrency int) error {
	if versionID == "" {
		return i18n.New("복원할 버전을 지정하세요")
	}
	return Copy(ctx, c, opt, CopySpec{
		SrcBucket: bucket, SrcKey: key, SrcVersionID: versionID,
		DstBucket: bucket, DstKey: key,
		Size: size, PartConcurrency: partConcurrency,
	})
}

// DeleteVersion은 버전 하나(또는 삭제 표시 하나)를 영구 삭제한다.
func DeleteVersion(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key, versionID string) error {
	if versionID == "" {
		return i18n.New("삭제할 버전을 지정하세요")
	}
	_, err := c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: aws.String(key), VersionId: aws.String(versionID)}, opt)
	return err
}

// VersionRef는 지울 버전 하나(또는 삭제 표시 하나)다.
type VersionRef struct {
	Key       string `json:"key"`
	VersionID string `json:"versionId"`
}

// GetVersioning은 버킷의 버전 관리 상태를 반환한다. Enabled / Suspended, 한 번도 켠 적 없으면 빈 문자열.
func GetVersioning(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string) (string, error) {
	res, err := c.GetBucketVersioning(ctx, &s3.GetBucketVersioningInput{Bucket: aws.String(bucket)}, opt)
	if err != nil {
		return "", err
	}
	return string(res.Status), nil
}

// SetVersioning은 버킷의 버전 관리를 켜거나(Enabled) 일시 중지한다(Suspended).
// 한 번 켠 버전 관리는 끌 수 없고 일시 중지만 된다.
func SetVersioning(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, enabled bool) error {
	status := types.BucketVersioningStatusSuspended
	if enabled {
		status = types.BucketVersioningStatusEnabled
	}
	_, err := c.PutBucketVersioning(ctx, &s3.PutBucketVersioningInput{
		Bucket:                  aws.String(bucket),
		VersioningConfiguration: &types.VersioningConfiguration{Status: status},
	}, opt)
	return err
}
