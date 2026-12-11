package services

import (
	"context"
	"time"

	"github.com/aws/aws-sdk-go-v2/service/s3"

	"s3-explorer/internal/browser"
	"s3-explorer/internal/objects"
	"s3-explorer/internal/profile"
	"s3-explorer/internal/settings"
	"s3-explorer/internal/transfer"
)

// ObjectService는 폴더·메타데이터·태그·Presigned URL·버킷 관리 기능을 제공한다.
type ObjectService struct {
	b   *Backend
	cfg *settings.Store
}

func NewObjectService(b *Backend, cfg *settings.Store) *ObjectService {
	return &ObjectService{b: b, cfg: cfg}
}

func (s *ObjectService) clientFor(ctx context.Context, profileID, bucket string) (*browser.Browser, func(*s3.Options), error) {
	br, err := s.b.browserFor(ctx, profileID)
	if err != nil {
		return nil, nil, err
	}
	if bucket == "" {
		return br, func(*s3.Options) {}, nil
	}
	opt, err := br.RegionOption(ctx, bucket)
	if err != nil {
		return nil, nil, browser.Describe(err)
	}
	return br, opt, nil
}

// CreateFolder는 prefix 아래에 새 폴더를 만들고 키("prefix/이름/")를 반환한다.
func (s *ObjectService) CreateFolder(ctx context.Context, profileID, bucket, prefix, name string) (string, error) {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return "", err
	}
	key, err := objects.CreateFolder(ctx, br.Client(), opt, bucket, prefix, name)
	return key, browser.Describe(err)
}

// GetMetadata는 객체의 편집 가능한 속성을 반환한다.
func (s *ObjectService) GetMetadata(ctx context.Context, profileID, bucket, key string) (objects.Metadata, error) {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return objects.Metadata{}, err
	}
	md, err := objects.GetMetadata(ctx, br.Client(), opt, bucket, key)
	return md, browser.Describe(err)
}

// UpdateMetadata는 객체 속성을 바꾼다(자기 자신으로 복사).
func (s *ObjectService) UpdateMetadata(ctx context.Context, profileID, bucket, key string, md objects.Metadata) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.UpdateMetadata(ctx, br.Client(), opt, bucket, key, md, s.cfg.Get().PartConcurrency))
}

// GetTags는 객체 태그를 반환한다.
func (s *ObjectService) GetTags(ctx context.Context, profileID, bucket, key string) ([]objects.Tag, error) {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return nil, err
	}
	tags, err := objects.GetTags(ctx, br.Client(), opt, bucket, key)
	return tags, browser.Describe(err)
}

// PutTags는 객체 태그를 통째로 바꾼다.
func (s *ObjectService) PutTags(ctx context.Context, profileID, bucket, key string, tags []objects.Tag) error {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return err
	}
	return browser.Describe(objects.PutTags(ctx, br.Client(), opt, bucket, key, tags))
}

// Presign은 객체 다운로드용 Presigned URL을 만든다. expiresSeconds는 최대 7일(604800초).
func (s *ObjectService) Presign(ctx context.Context, profileID, bucket, key string, expiresSeconds int, attachment bool) (string, error) {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return "", err
	}
	url, err := objects.Presign(ctx, br.Client(), opt, bucket, key, time.Duration(expiresSeconds)*time.Second, attachment)
	return url, browser.Describe(err)
}

// CreateBucket은 버킷을 만든다. region이 비어 있으면 연결 프로필의 Region을 쓴다.
func (s *ObjectService) CreateBucket(ctx context.Context, profileID, name, region string) error {
	br, _, err := s.clientFor(ctx, profileID, "")
	if err != nil {
		return err
	}
	if region == "" {
		p, err := s.b.store.Get(profileID)
		if err != nil {
			return err
		}
		region = p.Region
		if region == "" {
			region = profile.DefaultRegion
		}
	}
	return browser.Describe(objects.CreateBucket(ctx, br.Client(), name, region))
}

// GetBucketInfo는 버킷의 기본 설정 정보(리전, 버전 관리, 암호화, 태그, 정책 등)를 반환한다.
// 항목별 조회 실패는 오류 대신 BucketInfo.Sections에 담긴다.
func (s *ObjectService) GetBucketInfo(ctx context.Context, profileID, bucket string) (objects.BucketInfo, error) {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return objects.BucketInfo{}, err
	}
	return objects.GetBucketInfo(ctx, br.Client(), opt, bucket, browser.Describe), nil
}

// GetObjectInfo는 객체의 기본 정보와 암호화·객체 잠금·체크섬·태그·ACL을 반환한다.
// 태그·ACL 조회 실패는 오류 대신 ObjectInfo.Sections에 담긴다.
func (s *ObjectService) GetObjectInfo(ctx context.Context, profileID, bucket, key string) (objects.ObjectInfo, error) {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return objects.ObjectInfo{}, err
	}
	info, err := objects.GetObjectInfo(ctx, br.Client(), opt, bucket, key, browser.Describe)
	return info, browser.Describe(err)
}

// DeleteBucket은 빈 버킷을 삭제한다.
func (s *ObjectService) DeleteBucket(ctx context.Context, profileID, name string) error {
	br, opt, err := s.clientFor(ctx, profileID, name)
	if err != nil {
		return err
	}
	return browser.Describe(objects.DeleteBucket(ctx, br.Client(), opt, name))
}

// StartCopy는 서버 측 복사·이동(이름 바꾸기 포함)을 시작하고 Batch ID를 반환한다.
func (s *TransferService) StartCopy(req transfer.CopyRequest) (string, error) {
	return s.m.StartCopy(req)
}

// StartDelete는 객체·폴더 삭제를 시작하고 Batch ID를 반환한다.
func (s *TransferService) StartDelete(req transfer.DeleteRequest) (string, error) {
	return s.m.StartDelete(req)
}

// StartPurgeVersions는 폴더 아래(하위 폴더 포함)의 모든 버전과 삭제 표시 영구 삭제를 시작하고 Batch ID를 반환한다.
func (s *TransferService) StartPurgeVersions(req transfer.PurgeVersionsRequest) (string, error) {
	return s.m.StartPurgeVersions(req)
}

// StartStorageClass는 객체·폴더의 스토리지 클래스 변경을 시작하고 작업 ID를 반환한다.
func (s *TransferService) StartStorageClass(req transfer.StorageClassRequest) (string, error) {
	return s.m.StartStorageClass(req)
}

// GetPreview는 미리보기용으로 객체 내용을 limitBytes까지 받는다.
// whole이면 전체가 있어야 보이는 형식(이미지·PDF)이라 한도를 넘으면 받지 않고, 아니면 앞부분만 받는다.
func (s *ObjectService) GetPreview(ctx context.Context, profileID, bucket, key string, limitBytes int64, whole bool) (objects.Preview, error) {
	br, opt, err := s.clientFor(ctx, profileID, bucket)
	if err != nil {
		return objects.Preview{}, err
	}
	p, err := objects.GetPreview(ctx, br.Client(), opt, bucket, key, limitBytes, whole)
	return p, browser.Describe(err)
}
