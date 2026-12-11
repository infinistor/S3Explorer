package transfer

import (
	"context"
	"errors"
	"fmt"
	"path"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"

	"s3-explorer/internal/i18n"
	"s3-explorer/internal/objects"
	"s3-explorer/internal/settings"
)

// deleteChunk는 DeleteObjects 한 번에 지울 최대 키 수(S3 제한)다.
const deleteChunk = 1000

// listAll은 prefix 아래 모든 객체를 fn에 넘긴다.
func listAll(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, prefix string, fn func(types.Object)) error {
	p := s3.NewListObjectsV2Paginator(c, &s3.ListObjectsV2Input{Bucket: aws.String(bucket), Prefix: aws.String(prefix)})
	for p.HasMorePages() {
		page, err := p.NextPage(ctx, opt)
		if err != nil {
			return err
		}
		for _, o := range page.Contents {
			fn(o)
		}
	}
	return nil
}

// StartCopy는 서버 측 복사·이동 Batch를 만들고 ID를 반환한다.
func (m *Manager) StartCopy(req CopyRequest) (string, error) {
	if req.ProfileID == "" || req.SrcBucket == "" || req.DstBucket == "" {
		return "", i18n.New("원본 또는 대상 버킷이 없습니다")
	}
	if len(req.Keys) == 0 {
		return "", i18n.New("복사할 항목이 없습니다")
	}
	if err := settings.ValidConflict(req.Conflict); err != nil {
		return "", err
	}
	if req.DstProfileID == "" {
		req.DstProfileID = req.ProfileID
	}
	sameProfile := req.DstProfileID == req.ProfileID
	for _, k := range req.Keys {
		if !strings.HasPrefix(k, req.SrcBase) {
			return "", i18n.Errorf("잘못된 요청: %s 는 %s 아래에 있지 않습니다", k, req.SrcBase)
		}
		dst := req.DstPrefix + strings.TrimPrefix(k, req.SrcBase)
		if sameProfile && req.SrcBucket == req.DstBucket {
			if dst == k {
				return "", i18n.New("원본과 같은 위치로는 복사·이동할 수 없습니다")
			}
			if strings.HasSuffix(k, "/") && strings.HasPrefix(dst, k) {
				return "", i18n.Errorf("폴더를 자기 자신 안으로 복사·이동할 수 없습니다: %s", k)
			}
		}
	}

	kind := KindCopy
	if req.Move {
		kind = KindMove
	}
	names := make([]string, len(req.Keys))
	for i, k := range req.Keys {
		names[i] = path.Base(strings.TrimSuffix(k, "/"))
	}
	b := m.newBatch(kind, req.ProfileID, req.SrcBucket, req.SrcBase, titleFor(names), req.DstBucket+"/"+req.DstPrefix)
	b.conflict = req.Conflict
	b.dstBucket = req.DstBucket
	b.DstBucket = req.DstBucket
	b.dstProfile = req.DstProfileID
	if !sameProfile {
		b.DstProfileID = req.DstProfileID
	}
	if req.Move {
		b.folders = folderKeys(req.Keys)
	}

	go func() {
		items, err := m.expandCopy(b, req)
		m.enqueue(b, items, err)
	}()
	return b.ID, nil
}

func (m *Manager) expandCopy(b *batch, req CopyRequest) ([]*item, error) {
	ctx := b.ctx
	c, opt, err := m.resolve(ctx, req.ProfileID, req.SrcBucket)
	if err != nil {
		return nil, err
	}
	var items []*item
	var errs []string
	for _, k := range req.Keys {
		if ctx.Err() != nil {
			return items, nil
		}
		if strings.HasSuffix(k, "/") {
			found := false
			err := listAll(ctx, c, opt, req.SrcBucket, k, func(o types.Object) {
				found = true
				src := aws.ToString(o.Key)
				items = append(items, &item{b: b, src: src, key: req.DstPrefix + strings.TrimPrefix(src, req.SrcBase), size: aws.ToInt64(o.Size)})
			})
			if err != nil {
				errs = append(errs, fmt.Sprintf("%s: %s", k, describe(err)))
			} else if !found {
				errs = append(errs, i18n.Sprintf("%s: 폴더 안에 객체가 없습니다", k))
			}
			continue
		}
		h, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(req.SrcBucket), Key: aws.String(k)}, opt)
		if err != nil {
			errs = append(errs, fmt.Sprintf("%s: %s", k, describe(err)))
			continue
		}
		items = append(items, &item{b: b, src: k, key: req.DstPrefix + strings.TrimPrefix(k, req.SrcBase), size: aws.ToInt64(h.ContentLength)})
	}
	if len(errs) > 0 {
		return items, i18n.Errorf("일부 항목을 준비하지 못했습니다: %s", strings.Join(firstN(errs, 3), "; "))
	}
	return items, nil
}

// copyItem은 객체 하나를 서버 측 복사하고, 이동이면 원본을 지운다.
func (m *Manager) copyItem(ctx context.Context, it *item, cfg settings.Settings) (bool, error) {
	b := it.b
	if b.dstProfile != b.ProfileID {
		return m.streamCopyItem(ctx, it, cfg)
	}
	c, srcOpt, err := m.resolve(ctx, b.ProfileID, b.Bucket)
	if err != nil {
		return false, err
	}
	dstOpt := srcOpt
	if b.dstBucket != b.Bucket {
		if _, dstOpt, err = m.resolve(ctx, b.ProfileID, b.dstBucket); err != nil {
			return false, err
		}
	}

	key, skip, err := resolveUploadKey(ctx, c, dstOpt, b.dstBucket, it.key, b.conflict)
	if err != nil || skip {
		return skip, err
	}
	m.mu.Lock()
	it.key = key
	m.mu.Unlock()

	if strings.HasSuffix(it.src, "/") && it.size == 0 {
		// 폴더 표시 객체: 일부 호환 스토리지(SeaweedFS 등)는 "/"로 끝나는 키의 CopyObject를 지원하지 않으므로 새로 만든다
		_, err = c.PutObject(ctx, &s3.PutObjectInput{
			Bucket: aws.String(b.dstBucket), Key: aws.String(key), Body: strings.NewReader(""), ContentLength: aws.Int64(0),
		}, dstOpt)
	} else {
		err = objects.Copy(ctx, c, dstOpt, objects.CopySpec{
			SrcBucket: b.Bucket, SrcKey: it.src, DstBucket: b.dstBucket, DstKey: key, Size: it.size,
			PartConcurrency: cfg.PartConcurrency, Progress: func(n int64) { it.done.Add(n) },
		})
	}
	if err != nil {
		return false, err
	}
	if b.kind == KindMove && !(b.Bucket == b.dstBucket && it.src == key) {
		if _, err := c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(b.Bucket), Key: aws.String(it.src)}, srcOpt); err != nil {
			return false, i18n.Errorf("복사는 됐지만 원본을 삭제하지 못했습니다: %s", describe(err))
		}
	}
	return false, nil
}

// StartDelete는 삭제 Batch를 만들고 ID를 반환한다. 폴더는 아래 객체를 모두 지운다.
func (m *Manager) StartDelete(req DeleteRequest) (string, error) {
	if req.ProfileID == "" || req.Bucket == "" {
		return "", i18n.New("삭제할 버킷이 없습니다")
	}
	if len(req.Keys) == 0 {
		return "", i18n.New("삭제할 항목이 없습니다")
	}
	names := make([]string, len(req.Keys))
	for i, k := range req.Keys {
		if k == "" {
			return "", i18n.New("빈 키는 삭제할 수 없습니다")
		}
		names[i] = path.Base(strings.TrimSuffix(k, "/"))
	}
	b := m.newBatch(KindDelete, req.ProfileID, req.Bucket, "", titleFor(names), req.Bucket)
	b.folders = folderKeys(req.Keys)
	go func() {
		items, err := m.expandDelete(b, req)
		m.enqueue(b, items, err)
	}()
	return b.ID, nil
}

func (m *Manager) expandDelete(b *batch, req DeleteRequest) ([]*item, error) {
	ctx := b.ctx
	c, opt, err := m.resolve(ctx, req.ProfileID, req.Bucket)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var items []*item
	var errs []string
	add := func(k string) {
		if !seen[k] {
			seen[k] = true
			items = append(items, &item{b: b, key: k})
		}
	}
	for _, k := range req.Keys {
		if ctx.Err() != nil {
			return items, nil
		}
		if !strings.HasSuffix(k, "/") {
			add(k)
			continue
		}
		if err := listAll(ctx, c, opt, req.Bucket, k, func(o types.Object) { add(aws.ToString(o.Key)) }); err != nil {
			errs = append(errs, fmt.Sprintf("%s: %s", k, describe(err)))
		}
	}
	if len(errs) > 0 {
		return items, i18n.Errorf("일부 폴더 목록을 읽지 못했습니다: %s", strings.Join(firstN(errs, 3), "; "))
	}
	return items, nil
}

// runDelete는 item을 1,000개씩 DeleteObjects로 지운다.
// 서버가 DeleteObjects를 지원하지 않으면 DeleteObject를 병렬로 호출한다.
func (m *Manager) runDelete(b *batch, items []*item) {
	ctx := b.ctx
	c, opt, err := m.resolve(ctx, b.ProfileID, b.Bucket)

	finish := func(it *item, e error) {
		switch {
		case e == nil:
			it.state = StateCompleted
			b.Completed++
		case ctx.Err() != nil:
			it.state = StateCanceled
			b.Canceled++
		default:
			it.state = StateFailed
			it.err = describe(e)
			b.Failed++
		}
	}

	if err != nil {
		m.mu.Lock()
		for _, it := range items {
			finish(it, err)
		}
		m.finishLocked(b)
		m.dirty = true
		m.mu.Unlock()
		return
	}

	single := false // DeleteObjects 미지원 서버
	for start := 0; start < len(items); start += deleteChunk {
		chunk := items[start:min(start+deleteChunk, len(items))]
		if ctx.Err() != nil {
			m.mu.Lock()
			for _, it := range chunk {
				finish(it, ctx.Err())
			}
			m.dirty = true
			m.mu.Unlock()
			continue
		}
		m.mu.Lock()
		for _, it := range chunk {
			it.state = StateRunning
		}
		m.mu.Unlock()

		var results map[*item]error
		if !single {
			results, err = deleteBatch(ctx, c, opt, b.Bucket, chunk)
			if err != nil && deleteObjectsUnsupported(err) {
				single = true
			} else if err != nil {
				results = map[*item]error{}
				for _, it := range chunk {
					results[it] = err
				}
			}
		}
		if single {
			results = deleteEach(ctx, c, opt, b.Bucket, chunk, m.settings().FileConcurrency)
		}

		m.mu.Lock()
		for _, it := range chunk {
			finish(it, results[it])
		}
		m.dirty = true
		m.mu.Unlock()
	}

	m.mu.Lock()
	cleanup := len(b.folders) > 0 && b.Failed == 0 && ctx.Err() == nil
	var keys []string
	if cleanup {
		keys = b.completedKeysLocked(false)
	}
	m.mu.Unlock()
	if cleanup {
		m.cleanupFolders(b, keys)
	}

	m.mu.Lock()
	m.finishLocked(b)
	m.dirty = true
	m.mu.Unlock()
}

func folderKeys(keys []string) []string {
	var out []string
	for _, k := range keys {
		if strings.HasSuffix(k, "/") {
			out = append(out, k)
		}
	}
	return out
}

// cleanupFolders는 지운(옮긴) 객체들이 있던 폴더의 표시 키("a/b/")를 깊은 것부터 지운다.
// 일부 호환 스토리지(SeaweedFS 등)는 안을 비워도 디렉터리를 남겨 목록에 빈 폴더로 계속 보이기 때문이다.
// AWS S3에서는 없는 키 삭제라 아무 영향이 없다. 실패는 무시한다.
func (m *Manager) cleanupFolders(b *batch, keys []string) {
	dirs := map[string]bool{}
	for _, root := range b.folders {
		dirs[root] = true
	}
	for _, k := range keys {
		for _, root := range b.folders {
			if !strings.HasPrefix(k, root) {
				continue
			}
			for i := len(root); i < len(k); i++ {
				if k[i] == '/' {
					dirs[k[:i+1]] = true
				}
			}
		}
	}
	list := make([]string, 0, len(dirs))
	for d := range dirs {
		list = append(list, d)
	}
	// 깊은 경로부터 (슬래시 수 내림차순)
	sort.Slice(list, func(i, j int) bool {
		ci, cj := strings.Count(list[i], "/"), strings.Count(list[j], "/")
		if ci != cj {
			return ci > cj
		}
		return list[i] > list[j]
	})
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	c, opt, err := m.resolve(ctx, b.ProfileID, b.Bucket)
	if err != nil {
		return
	}
	for _, d := range list {
		_, _ = c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(b.Bucket), Key: aws.String(d)}, opt)
	}
}

// isDeleteKind는 runDelete로 처리하는(1,000개씩 묶어 지우는) 작업인지다.
func isDeleteKind(k Kind) bool { return k == KindDelete || k == KindPurgeVersions }

// deleteID는 DeleteObjects 결과 오류를 item에 다시 잇는 키다. 버전 영구 삭제는 같은 키가 여러 번 나온다.
func deleteID(key, ver string) string { return key + "\x00" + ver }

// versionArg는 지울 버전 ID다. 비어 있으면(보통 삭제) 버전을 지정하지 않는다.
func versionArg(it *item) *string {
	if it.ver == "" {
		return nil
	}
	return aws.String(it.ver)
}

func deleteBatch(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, chunk []*item) (map[*item]error, error) {
	ids := make([]types.ObjectIdentifier, len(chunk))
	byKey := make(map[string]*item, len(chunk))
	for i, it := range chunk {
		ids[i] = types.ObjectIdentifier{Key: aws.String(it.key), VersionId: versionArg(it)}
		byKey[deleteID(it.key, it.ver)] = it
	}
	out, err := c.DeleteObjects(ctx, &s3.DeleteObjectsInput{
		Bucket: aws.String(bucket), Delete: &types.Delete{Objects: ids, Quiet: aws.Bool(true)},
	}, opt)
	if err != nil {
		return nil, err
	}
	res := map[*item]error{}
	for _, e := range out.Errors {
		if it := byKey[deleteID(aws.ToString(e.Key), aws.ToString(e.VersionId))]; it != nil {
			res[it] = &smithy.GenericAPIError{Code: aws.ToString(e.Code), Message: aws.ToString(e.Message)}
		}
	}
	return res, nil
}

func deleteEach(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, chunk []*item, concurrency int) map[*item]error {
	res := make(map[*item]error, len(chunk))
	var mu sync.Mutex
	var wg sync.WaitGroup
	next := make(chan *item)
	for w := 0; w < max(1, concurrency); w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for it := range next {
				_, err := c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: aws.String(it.key), VersionId: versionArg(it)}, opt)
				mu.Lock()
				res[it] = err
				mu.Unlock()
			}
		}()
	}
	for _, it := range chunk {
		next <- it
	}
	close(next)
	wg.Wait()
	return res
}

// deleteObjectsUnsupported는 서버가 DeleteObjects(다중 삭제)를 처리하지 못하는 오류인지 판단한다.
func deleteObjectsUnsupported(err error) bool {
	var apiErr smithy.APIError
	if !errors.As(err, &apiErr) {
		return false
	}
	switch apiErr.ErrorCode() {
	case "NotImplemented", "MissingContentMD5", "InvalidDigest", "MethodNotAllowed":
		return true
	}
	return false
}
