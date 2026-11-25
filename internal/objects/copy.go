// Package objects는 객체·버킷 관리 작업(복사, 메타데이터, 태그, Presigned URL, 폴더·버킷 생성 등)을 담당한다.
// Wails에 의존하지 않는다.
package objects

import (
	"context"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

// MaxSingleCopy는 CopyObject 한 번으로 복사할 수 있는 최대 크기(5GiB)다. 넘으면 멀티파트 복사.
const MaxSingleCopy int64 = 5 << 30

const maxParts = 10000

// 테스트에서 멀티파트 복사 경로를 작은 객체로 확인할 수 있도록 변수로 둔다.
var (
	singleCopyLimit       = MaxSingleCopy
	copyPartSize    int64 = 512 << 20
)

// EncodeCopySource는 CopySource 헤더 값("bucket/key")을 만든다.
// 영문·숫자·"-_.~"와 경로 구분자 "/"만 그대로 두고 나머지는 퍼센트 인코딩한다("+"·공백·한글 포함).
func EncodeCopySource(bucket, key string) string {
	return escape(bucket) + "/" + escape(key)
}

func escape(s string) string {
	const hex = "0123456789ABCDEF"
	var sb strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case 'a' <= c && c <= 'z', 'A' <= c && c <= 'Z', '0' <= c && c <= '9',
			c == '-', c == '_', c == '.', c == '~', c == '/':
			sb.WriteByte(c)
		default:
			sb.WriteByte('%')
			sb.WriteByte(hex[c>>4])
			sb.WriteByte(hex[c&15])
		}
	}
	return sb.String()
}

// CopySpec은 객체 하나의 서버 측 복사 요청이다.
type CopySpec struct {
	SrcBucket, SrcKey string
	SrcVersionID      string // 비어 있지 않으면 원본의 해당 버전을 복사한다 (이전 버전 복원)
	DstBucket, DstKey string
	Size              int64 // 원본 크기 (멀티파트 여부 판단)

	// Replace가 nil이면 원본 메타데이터를 그대로 복사하고, 있으면 그 값으로 바꾼다.
	Replace *Metadata
	// StorageClass가 비어 있지 않으면 대상 객체의 스토리지 클래스를 이 값으로 바꾼다 (메타데이터·암호화는 유지).
	StorageClass string
	// Encryption이 nil이 아니면 대상 객체의 서버 측 암호화를 이 값으로 바꾼다 (Algorithm이 비면 암호화 헤더를 보내지 않아 버킷 기본값을 따름).
	Encryption *EncryptionRule

	// Head는 Replace를 쓰거나 멀티파트 복사일 때 원본 속성(스토리지 클래스·암호화 등)을 유지하는 데 쓴다. 없으면 조회한다.
	Head *s3.HeadObjectOutput

	PartConcurrency int
	Progress        func(n int64) // 복사된 바이트 (nil 가능)
}

// copySource는 CopySource 헤더 값이다. 버전을 지정하면 "?versionId="를 붙인다.
func (spec CopySpec) copySource() string {
	src := EncodeCopySource(spec.SrcBucket, spec.SrcKey)
	if spec.SrcVersionID != "" {
		src += "?versionId=" + url.QueryEscape(spec.SrcVersionID)
	}
	return src
}

// Copy는 서버 측 복사를 한다. 5GiB를 넘으면 UploadPartCopy로 나눠 복사한다.
func Copy(ctx context.Context, c *s3.Client, opt func(*s3.Options), spec CopySpec) error {
	progress := spec.Progress
	if progress == nil {
		progress = func(int64) {}
	}
	needHead := spec.Head == nil && (spec.Replace != nil || spec.Size > singleCopyLimit || spec.StorageClass != "" || spec.Encryption != nil)
	if needHead {
		in := &s3.HeadObjectInput{Bucket: aws.String(spec.SrcBucket), Key: aws.String(spec.SrcKey)}
		if spec.SrcVersionID != "" {
			in.VersionId = aws.String(spec.SrcVersionID)
		}
		h, err := c.HeadObject(ctx, in, opt)
		if err != nil {
			return err
		}
		spec.Head = h
	}

	if spec.Size <= singleCopyLimit {
		in := &s3.CopyObjectInput{
			Bucket:     aws.String(spec.DstBucket),
			Key:        aws.String(spec.DstKey),
			CopySource: aws.String(spec.copySource()),
		}
		if spec.Replace != nil {
			in.MetadataDirective = types.MetadataDirectiveReplace
			spec.Replace.applyCopy(in)
			keepAttributes(spec.Head, &in.StorageClass, &in.ServerSideEncryption, &in.SSEKMSKeyId)
		}
		if spec.StorageClass != "" {
			// 같은 키에 복사해도 메타데이터는 COPY로 유지되지만, 암호화 방식은 지정하지 않으면 버킷 기본값으로 바뀌므로 원본 값을 넘긴다
			keepAttributes(spec.Head, &in.StorageClass, &in.ServerSideEncryption, &in.SSEKMSKeyId)
			in.StorageClass = types.StorageClass(spec.StorageClass)
		}
		if e := spec.Encryption; e != nil {
			keepAttributes(spec.Head, &in.StorageClass, &in.ServerSideEncryption, &in.SSEKMSKeyId) // 스토리지 클래스 유지
			in.ServerSideEncryption, in.SSEKMSKeyId, in.BucketKeyEnabled = encryptionHeaders(*e)
		}
		if _, err := c.CopyObject(ctx, in, opt); err != nil {
			return err
		}
		progress(spec.Size)
		return nil
	}
	return copyMultipart(ctx, c, opt, spec, progress)
}

func copyMultipart(ctx context.Context, c *s3.Client, opt func(*s3.Options), spec CopySpec, progress func(int64)) (err error) {
	md := metadataFromHead(spec.Head)
	if spec.Replace != nil {
		md = *spec.Replace
	}
	create := &s3.CreateMultipartUploadInput{Bucket: aws.String(spec.DstBucket), Key: aws.String(spec.DstKey)}
	md.applyCreate(create)
	keepAttributes(spec.Head, &create.StorageClass, &create.ServerSideEncryption, &create.SSEKMSKeyId)
	if spec.StorageClass != "" {
		create.StorageClass = types.StorageClass(spec.StorageClass)
	}
	if e := spec.Encryption; e != nil {
		create.ServerSideEncryption, create.SSEKMSKeyId, create.BucketKeyEnabled = encryptionHeaders(*e)
	}
	up, err := c.CreateMultipartUpload(ctx, create, opt)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			actx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			_, _ = c.AbortMultipartUpload(actx, &s3.AbortMultipartUploadInput{
				Bucket: aws.String(spec.DstBucket), Key: aws.String(spec.DstKey), UploadId: up.UploadId,
			}, opt)
		}
	}()

	partSize := max(copyPartSize, (spec.Size+maxParts-1)/maxParts)
	n := int((spec.Size + partSize - 1) / partSize)
	parts := make([]types.CompletedPart, n)
	source := spec.copySource()

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var (
		wg       sync.WaitGroup
		once     sync.Once
		firstErr error
		next     = make(chan int)
	)
	for w := 0; w < max(1, spec.PartConcurrency); w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range next {
				start := int64(i) * partSize
				end := min(start+partSize, spec.Size) - 1
				out, err := c.UploadPartCopy(ctx, &s3.UploadPartCopyInput{
					Bucket: aws.String(spec.DstBucket), Key: aws.String(spec.DstKey), UploadId: up.UploadId,
					PartNumber: aws.Int32(int32(i + 1)), CopySource: aws.String(source),
					CopySourceRange: aws.String(fmt.Sprintf("bytes=%d-%d", start, end)),
				}, opt)
				if err != nil {
					once.Do(func() { firstErr = err; cancel() })
					continue
				}
				p := types.CompletedPart{PartNumber: aws.Int32(int32(i + 1))}
				if r := out.CopyPartResult; r != nil {
					p.ETag, p.ChecksumCRC32, p.ChecksumCRC32C = r.ETag, r.ChecksumCRC32, r.ChecksumCRC32C
					p.ChecksumCRC64NVME, p.ChecksumSHA1, p.ChecksumSHA256 = r.ChecksumCRC64NVME, r.ChecksumSHA1, r.ChecksumSHA256
				}
				parts[i] = p
				progress(end - start + 1)
			}
		}()
	}
feed:
	for i := 0; i < n; i++ {
		select {
		case next <- i:
		case <-ctx.Done():
			break feed
		}
	}
	close(next)
	wg.Wait()
	if firstErr != nil {
		return firstErr
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	_, err = c.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{
		Bucket: aws.String(spec.DstBucket), Key: aws.String(spec.DstKey), UploadId: up.UploadId,
		MultipartUpload: &types.CompletedMultipartUpload{Parts: parts},
	}, opt)
	return err
}

// keepAttributes는 메타데이터를 바꿔 복사할 때 원본의 스토리지 클래스·서버 측 암호화를 유지한다.
// (지정하지 않으면 STANDARD·암호화 없음으로 바뀐다)
// encryptionHeaders는 암호화 설정을 요청 헤더 값으로 바꾼다. Algorithm이 비면 모두 비운다(버킷 기본값).
func encryptionHeaders(e EncryptionRule) (types.ServerSideEncryption, *string, *bool) {
	if e.Algorithm == "" {
		return "", nil, nil
	}
	alg := types.ServerSideEncryption(e.Algorithm)
	if alg == types.ServerSideEncryptionAes256 {
		return alg, nil, nil
	}
	var kms *string
	if e.KMSKeyID != "" {
		kms = aws.String(e.KMSKeyID)
	}
	return alg, kms, aws.Bool(e.BucketKeyEnabled)
}

func keepAttributes(h *s3.HeadObjectOutput, sc *types.StorageClass, sse *types.ServerSideEncryption, kms **string) {
	if h == nil {
		return
	}
	if h.StorageClass != "" && h.StorageClass != types.StorageClassStandard {
		*sc = h.StorageClass
	}
	if h.ServerSideEncryption != "" {
		*sse = h.ServerSideEncryption
		if h.ServerSideEncryption == types.ServerSideEncryptionAwsKms {
			*kms = h.SSEKMSKeyId
		}
	}
}
