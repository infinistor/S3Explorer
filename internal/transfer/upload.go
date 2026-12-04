package transfer

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"

	"s3-explorer/internal/i18n"
	"s3-explorer/internal/settings"
)

// S3 멀티파트 제한
const (
	maxParts       = 10000
	minPartSize    = 5 << 20
	maxRenameTries = 1000
)

// StartUpload는 업로드 Batch를 만들고 ID를 반환한다. 폴더 펼치기는 백그라운드에서 한다.
func (m *Manager) StartUpload(req UploadRequest) (string, error) {
	if req.ProfileID == "" || req.Bucket == "" {
		return "", i18n.New("업로드 대상 버킷이 없습니다")
	}
	if len(req.Paths) == 0 {
		return "", i18n.New("업로드할 파일이 없습니다")
	}
	if err := settings.ValidConflict(req.Conflict); err != nil {
		return "", err
	}
	if req.Prefix != "" && !strings.HasSuffix(req.Prefix, "/") {
		req.Prefix += "/"
	}

	names := make([]string, len(req.Paths))
	for i, p := range req.Paths {
		names[i] = filepath.Base(p)
	}
	b := m.newBatch(KindUpload, req.ProfileID, req.Bucket, req.Prefix, titleFor(names), req.Bucket+"/"+req.Prefix)
	b.conflict = req.Conflict

	go func() {
		items, err := expandUpload(b, req)
		m.enqueue(b, items, err)
	}()
	return b.ID, nil
}

// expandUpload는 로컬 경로를 파일 단위 item으로 펼친다.
// 폴더 "photos"를 prefix "a/"로 올리면 키는 "a/photos/..."가 된다.
func expandUpload(b *batch, req UploadRequest) ([]*item, error) {
	var items []*item
	var errs []string
	for _, p := range req.Paths {
		if b.ctx.Err() != nil {
			return items, nil
		}
		p = filepath.Clean(p)
		info, err := os.Stat(p)
		if err != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", p, err))
			continue
		}
		if !info.IsDir() {
			if info.Mode().IsRegular() {
				items = append(items, &item{b: b, local: p, key: req.Prefix + filepath.Base(p), size: info.Size()})
			}
			continue
		}

		root := filepath.Dir(p)
		err = filepath.WalkDir(p, func(fp string, d fs.DirEntry, err error) error {
			if err != nil {
				errs = append(errs, fmt.Sprintf("%s: %v", fp, err))
				if d != nil && d.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
			if b.ctx.Err() != nil {
				return b.ctx.Err()
			}
			rel, _ := filepath.Rel(root, fp)
			key := req.Prefix + filepath.ToSlash(rel)
			if d.IsDir() {
				if empty, _ := isEmptyDir(fp); empty {
					items = append(items, &item{b: b, local: fp, key: key + "/", dir: true})
				}
				return nil
			}
			fi, err := d.Info()
			if err != nil {
				errs = append(errs, fmt.Sprintf("%s: %v", fp, err))
				return nil
			}
			if fi.Mode().IsRegular() { // 심볼릭 링크·장치 파일 등은 건너뜀
				items = append(items, &item{b: b, local: fp, key: key, size: fi.Size()})
			}
			return nil
		})
		if err != nil && !errors.Is(err, context.Canceled) {
			errs = append(errs, err.Error())
		}
	}
	if len(errs) > 0 {
		return items, i18n.Errorf("일부 경로를 읽지 못했습니다: %s", strings.Join(firstN(errs, 3), "; "))
	}
	return items, nil
}

func isEmptyDir(p string) (bool, error) {
	f, err := os.Open(p)
	if err != nil {
		return false, err
	}
	defer f.Close()
	_, err = f.Readdirnames(1)
	if errors.Is(err, io.EOF) {
		return true, nil
	}
	return false, err
}

// upload는 item 하나를 올린다. 충돌 정책으로 건너뛰면 skipped=true.
func (m *Manager) upload(ctx context.Context, it *item, cfg settings.Settings) (skipped bool, err error) {
	b := it.b
	client, opt, err := m.resolve(ctx, b.ProfileID, b.Bucket)
	if err != nil {
		return false, err
	}

	key, skip, err := resolveUploadKey(ctx, client, opt, b.Bucket, it.key, b.conflict)
	if err != nil || skip {
		return skip, err
	}
	m.mu.Lock() // snapshot이 이름을 읽으므로 잠금 안에서 바꾼다
	it.key = key
	m.mu.Unlock()

	if it.dir {
		_, err := client.PutObject(ctx, &s3.PutObjectInput{
			Bucket: aws.String(b.Bucket), Key: aws.String(key), Body: strings.NewReader(""), ContentLength: aws.Int64(0),
		}, opt)
		return false, err
	}

	f, err := os.Open(it.local)
	if err != nil {
		return false, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return false, err
	}
	size := info.Size()
	if size != it.size { // 펼친 뒤 파일 크기가 바뀐 경우
		m.adjustSize(it, size)
	}

	contentType := mime.TypeByExtension(strings.ToLower(path.Ext(key)))
	if contentType == "" {
		contentType = "application/octet-stream"
	}

	partSize := partSizeFor(size, cfg.PartSize())
	if size <= partSize {
		_, err := client.PutObject(ctx, &s3.PutObjectInput{
			Bucket: aws.String(b.Bucket), Key: aws.String(key),
			Body: io.NewSectionReader(f, 0, size), ContentLength: aws.Int64(size), ContentType: aws.String(contentType),
		}, opt)
		return false, err
	}
	create := &s3.CreateMultipartUploadInput{Bucket: aws.String(b.Bucket), Key: aws.String(key), ContentType: aws.String(contentType)}
	return false, uploadMultipart(ctx, client, opt, create, size, partSize, cfg.PartConcurrency, &it.done,
		func(_ context.Context, off, n int64, use func(io.ReadSeeker) error) error {
			return use(io.NewSectionReader(f, off, n))
		})
}

// partSizeFor는 파트 수가 10,000개를 넘지 않도록 파트 크기를 키운다.
func partSizeFor(size, want int64) int64 {
	ps := max(want, minPartSize)
	if need := (size + maxParts - 1) / maxParts; need > ps {
		ps = (need + (1 << 20) - 1) &^ ((1 << 20) - 1) // MiB 단위 올림
	}
	return ps
}

type counter interface{ Add(int64) int64 }

// partSource는 파트 하나(off부터 n바이트)의 내용을 use에 넘긴다. 로컬 파일은 해당 구간을, 다른 연결의 객체는 받은 버퍼를 넘긴다.
type partSource func(ctx context.Context, off, n int64, use func(io.ReadSeeker) error) error

// uploadMultipart는 create로 멀티파트 업로드를 시작해 파트를 병렬로 올린다. 실패·취소되면 Abort한다.
func uploadMultipart(ctx context.Context, client *s3.Client, opt func(*s3.Options), create *s3.CreateMultipartUploadInput,
	size, partSize int64, concurrency int, done counter, source partSource) (err error) {

	bucket, key := aws.ToString(create.Bucket), aws.ToString(create.Key)
	created, err := client.CreateMultipartUpload(ctx, create, opt)
	if err != nil {
		return err
	}
	uploadID := created.UploadId
	defer func() {
		if err != nil {
			// 실패·취소 시 서버에 남은 파트를 정리한다. ctx가 취소됐을 수 있어 별도 컨텍스트 사용.
			actx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			_, _ = client.AbortMultipartUpload(actx, &s3.AbortMultipartUploadInput{
				Bucket: aws.String(bucket), Key: aws.String(key), UploadId: uploadID,
			}, opt)
		}
	}()

	nParts := int((size + partSize - 1) / partSize)
	parts := make([]types.CompletedPart, nParts)

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var (
		wg       sync.WaitGroup
		errOnce  sync.Once
		firstErr error
		next     = make(chan int)
	)
	for w := 0; w < max(1, concurrency); w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range next {
				off := int64(i) * partSize
				n := min(partSize, size-off)
				var out *s3.UploadPartOutput
				err := source(ctx, off, n, func(body io.ReadSeeker) (e error) {
					out, e = client.UploadPart(ctx, &s3.UploadPartInput{
						Bucket: aws.String(bucket), Key: aws.String(key), UploadId: uploadID,
						PartNumber: aws.Int32(int32(i + 1)), Body: body, ContentLength: aws.Int64(n),
					}, opt)
					return e
				})
				if err != nil {
					errOnce.Do(func() { firstErr = err; cancel() })
					continue
				}
				parts[i] = types.CompletedPart{
					PartNumber:        aws.Int32(int32(i + 1)),
					ETag:              out.ETag,
					ChecksumCRC32:     out.ChecksumCRC32,
					ChecksumCRC32C:    out.ChecksumCRC32C,
					ChecksumCRC64NVME: out.ChecksumCRC64NVME,
					ChecksumSHA1:      out.ChecksumSHA1,
					ChecksumSHA256:    out.ChecksumSHA256,
				}
				done.Add(n)
			}
		}()
	}
feed:
	for i := 0; i < nParts; i++ {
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

	_, err = client.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{
		Bucket: aws.String(bucket), Key: aws.String(key), UploadId: uploadID,
		MultipartUpload: &types.CompletedMultipartUpload{Parts: parts},
	}, opt)
	return err
}

// resolveUploadKey는 충돌 정책에 따라 실제로 쓸 키를 정한다.
func resolveUploadKey(ctx context.Context, client *s3.Client, opt func(*s3.Options), bucket, key string, c settings.Conflict) (string, bool, error) {
	if c == settings.ConflictOverwrite {
		return key, false, nil
	}
	exists := func(k string) (bool, error) {
		_, err := client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String(k)}, opt)
		if err == nil {
			return true, nil
		}
		var nf *types.NotFound
		var nsk *types.NoSuchKey
		if errors.As(err, &nf) || errors.As(err, &nsk) {
			return false, nil
		}
		return false, err
	}
	ok, err := exists(key)
	if err != nil || !ok {
		return key, false, err
	}
	if c == settings.ConflictSkip {
		return key, true, nil
	}
	for i := 1; i <= maxRenameTries; i++ {
		cand := renamed(key, i)
		ok, err := exists(cand)
		if err != nil {
			return "", false, err
		}
		if !ok {
			return cand, false, nil
		}
	}
	return "", false, i18n.Errorf("사용할 수 있는 새 이름을 찾지 못했습니다: %s", key)
}

// renamed는 "dir/name.ext" → "dir/name (n).ext" 형식의 이름을 만든다. 폴더 표시 키("x/")는 "x (n)/".
func renamed(name string, n int) string {
	trail := ""
	if strings.HasSuffix(name, "/") {
		trail = "/"
		name = strings.TrimSuffix(name, "/")
	}
	dir, base := "", name
	if i := strings.LastIndexAny(name, `/\`); i >= 0 {
		dir, base = name[:i+1], name[i+1:]
	}
	ext := ""
	if trail == "" {
		if i := strings.LastIndex(base, "."); i > 0 {
			base, ext = base[:i], base[i:]
		}
	}
	return fmt.Sprintf("%s%s (%d)%s%s", dir, base, n, ext, trail)
}

func (m *Manager) adjustSize(it *item, size int64) {
	m.mu.Lock()
	it.b.TotalBytes += size - it.size
	it.size = size
	m.mu.Unlock()
}

func firstN(s []string, n int) []string {
	if len(s) > n {
		return append(s[:n:n], i18n.Sprintf("외 %d건", len(s)-n))
	}
	return s
}
