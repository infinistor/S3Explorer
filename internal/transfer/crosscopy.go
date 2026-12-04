package transfer

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	"s3-explorer/internal/i18n"
	"s3-explorer/internal/settings"
)

// 다른 연결(프로필) 사이 복사·이동.
// 서로 다른 스토리지끼리는 서버 측 복사(CopyObject)를 쓸 수 없으므로, 원본에서 구간(Range)을 받아
// 메모리 버퍼를 거쳐 대상에 올린다. 디스크에 임시 파일을 남기지 않고, 데이터는 이 PC를 거쳐 간다.

// streamBudgetMiB는 연결 사이 복사가 동시에 잡을 수 있는 버퍼 메모리 총량(MiB)이다.
// 동시 파일 수 × 파트 수 × 파트 크기가 이보다 크면 버퍼가 풀릴 때까지 기다린다.
const streamBudgetMiB = 256

// memBudget은 MiB 단위 토큰으로 버퍼 메모리를 제한한다.
// 한 번에 한 고루틴만 토큰을 모으므로(lock) 여럿이 일부씩 쥐고 서로 기다리는 일이 없다.
type memBudget struct {
	lock   chan struct{}
	tokens chan struct{}
}

func newMemBudget(mib int) *memBudget {
	return &memBudget{lock: make(chan struct{}, 1), tokens: make(chan struct{}, mib)}
}

func (m *memBudget) acquire(ctx context.Context, mib int) error {
	mib = min(mib, cap(m.tokens))
	select {
	case m.lock <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	defer func() { <-m.lock }()
	for i := 0; i < mib; i++ {
		select {
		case m.tokens <- struct{}{}:
		case <-ctx.Done():
			m.release(i)
			return ctx.Err()
		}
	}
	return nil
}

func (m *memBudget) release(mib int) {
	mib = min(mib, cap(m.tokens))
	for i := 0; i < mib; i++ {
		<-m.tokens
	}
}

// withBuffer는 n바이트 버퍼를 메모리 한도 안에서 빌려 fn을 실행한다.
func (m *Manager) withBuffer(ctx context.Context, n int64, fn func(buf []byte) error) error {
	mib := int((n + (1 << 20) - 1) >> 20)
	if err := m.mem.acquire(ctx, mib); err != nil {
		return err
	}
	defer m.mem.release(mib)
	return fn(make([]byte, n))
}

// fetchRange는 원본 객체의 off부터 len(buf)바이트를 buf에 받는다.
// etag가 있으면 If-Match로 받아, 복사 도중 원본이 바뀌면 섞인 내용을 올리지 않고 실패한다.
func fetchRange(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key, etag string, off int64, buf []byte) error {
	in := &s3.GetObjectInput{
		Bucket: aws.String(bucket), Key: aws.String(key),
		Range: aws.String(fmt.Sprintf("bytes=%d-%d", off, off+int64(len(buf))-1)),
	}
	if etag != "" {
		in.IfMatch = aws.String(etag)
	}
	out, err := c.GetObject(ctx, in, opt)
	if err != nil {
		return err
	}
	defer out.Body.Close()
	if _, err := io.ReadFull(out.Body, buf); err != nil {
		return i18n.Errorf("원본을 읽는 중 끊겼습니다: %w", err)
	}
	return nil
}

// streamCopyItem은 객체 하나를 다른 연결로 복사하고, 이동이면 원본을 지운다.
// 콘텐츠 헤더(Content-Type 등)와 사용자 메타데이터는 옮기고, 스토리지 클래스·암호화·태그·ACL은 대상의 기본값을 따른다.
func (m *Manager) streamCopyItem(ctx context.Context, it *item, cfg settings.Settings) (bool, error) {
	b := it.b
	src, srcOpt, err := m.resolve(ctx, b.ProfileID, b.Bucket)
	if err != nil {
		return false, err
	}
	dst, dstOpt, err := m.resolve(ctx, b.dstProfile, b.dstBucket)
	if err != nil {
		return false, i18n.Errorf("대상 연결: %w", err)
	}

	key, skip, err := resolveUploadKey(ctx, dst, dstOpt, b.dstBucket, it.key, b.conflict)
	if err != nil || skip {
		return skip, err
	}
	m.mu.Lock()
	it.key = key
	m.mu.Unlock()

	if strings.HasSuffix(it.src, "/") && it.size == 0 {
		// 폴더 표시 객체
		_, err = dst.PutObject(ctx, &s3.PutObjectInput{
			Bucket: aws.String(b.dstBucket), Key: aws.String(key), Body: bytes.NewReader(nil), ContentLength: aws.Int64(0),
		}, dstOpt)
	} else {
		err = m.streamObject(ctx, it, cfg, src, srcOpt, dst, dstOpt, key)
	}
	if err != nil {
		return false, err
	}
	if b.kind == KindMove {
		if _, err := src.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(b.Bucket), Key: aws.String(it.src)}, srcOpt); err != nil {
			return false, i18n.Errorf("복사는 됐지만 원본을 삭제하지 못했습니다: %s", describe(err))
		}
	}
	return false, nil
}

func (m *Manager) streamObject(ctx context.Context, it *item, cfg settings.Settings,
	src *s3.Client, srcOpt func(*s3.Options), dst *s3.Client, dstOpt func(*s3.Options), key string) error {

	b := it.b
	head, err := src.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(b.Bucket), Key: aws.String(it.src)}, srcOpt)
	if err != nil {
		return err
	}
	size := aws.ToInt64(head.ContentLength)
	if size != it.size { // 펼친 뒤 크기가 바뀐 경우
		m.adjustSize(it, size)
	}
	etag := aws.ToString(head.ETag)

	// 콘텐츠 헤더와 사용자 메타데이터
	put := &s3.PutObjectInput{
		Bucket: aws.String(b.dstBucket), Key: aws.String(key),
		ContentType: head.ContentType, CacheControl: head.CacheControl, ContentDisposition: head.ContentDisposition,
		ContentEncoding: head.ContentEncoding, ContentLanguage: head.ContentLanguage, Metadata: head.Metadata,
	}

	partSize := partSizeFor(size, cfg.PartSize())
	if size <= partSize {
		return m.withBuffer(ctx, size, func(buf []byte) error {
			if size > 0 {
				if err := fetchRange(ctx, src, srcOpt, b.Bucket, it.src, etag, 0, buf); err != nil {
					return err
				}
			}
			put.Body, put.ContentLength = bytes.NewReader(buf), aws.Int64(size)
			if _, err := dst.PutObject(ctx, put, dstOpt); err != nil {
				return err
			}
			it.done.Add(size)
			return nil
		})
	}

	create := &s3.CreateMultipartUploadInput{
		Bucket: put.Bucket, Key: put.Key,
		ContentType: put.ContentType, CacheControl: put.CacheControl, ContentDisposition: put.ContentDisposition,
		ContentEncoding: put.ContentEncoding, ContentLanguage: put.ContentLanguage, Metadata: put.Metadata,
	}
	return uploadMultipart(ctx, dst, dstOpt, create, size, partSize, cfg.PartConcurrency, &it.done,
		func(ctx context.Context, off, n int64, use func(io.ReadSeeker) error) error {
			return m.withBuffer(ctx, n, func(buf []byte) error {
				if err := fetchRange(ctx, src, srcOpt, b.Bucket, it.src, etag, off, buf); err != nil {
					return err
				}
				return use(bytes.NewReader(buf))
			})
		})
}
