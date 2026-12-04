package transfer

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync/atomic"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/s3/manager"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	"s3-explorer/internal/i18n"
	"s3-explorer/internal/settings"
)

// 내려받는 중인 임시 파일 접미사. 완료되면 최종 이름으로 바꾼다.
const partialSuffix = ".s3x-partial"

// StartDownload는 다운로드 Batch를 만들고 ID를 반환한다. 폴더(prefix) 펼치기는 백그라운드에서 한다.
func (m *Manager) StartDownload(req DownloadRequest) (string, error) {
	if req.ProfileID == "" || req.Bucket == "" {
		return "", i18n.New("다운로드할 버킷이 없습니다")
	}
	if len(req.Keys) == 0 {
		return "", i18n.New("다운로드할 항목이 없습니다")
	}
	if req.DestDir == "" {
		return "", i18n.New("저장할 폴더를 선택하세요")
	}
	if err := settings.ValidConflict(req.Conflict); err != nil {
		return "", err
	}
	if req.VersionID != "" && (len(req.Keys) != 1 || strings.HasSuffix(req.Keys[0], "/")) {
		return "", i18n.New("버전을 지정한 다운로드는 객체 하나만 할 수 있습니다")
	}
	dest, err := filepath.Abs(req.DestDir)
	if err != nil {
		return "", err
	}
	if fi, err := os.Stat(dest); err != nil || !fi.IsDir() {
		return "", i18n.Errorf("저장할 폴더가 없습니다: %s", dest)
	}
	req.DestDir = dest

	names := make([]string, len(req.Keys))
	for i, k := range req.Keys {
		names[i] = path.Base(strings.TrimSuffix(k, "/"))
	}
	b := m.newBatch(KindDownload, req.ProfileID, req.Bucket, req.BasePrefix, titleFor(names), dest)
	b.conflict = req.Conflict

	go func() {
		items, err := m.expandDownload(b, req)
		m.enqueue(b, items, err)
	}()
	return b.ID, nil
}

func (m *Manager) expandDownload(b *batch, req DownloadRequest) ([]*item, error) {
	ctx := b.ctx
	client, opt, err := m.resolve(ctx, req.ProfileID, req.Bucket)
	if err != nil {
		return nil, err
	}

	var items []*item
	var errs []string

	for _, key := range req.Keys {
		if ctx.Err() != nil {
			return items, nil
		}
		if strings.HasSuffix(key, "/") {
			// 폴더: prefix 아래 모든 객체
			p := s3.NewListObjectsV2Paginator(client, &s3.ListObjectsV2Input{Bucket: aws.String(req.Bucket), Prefix: aws.String(key)})
			found := false
			for p.HasMorePages() {
				page, err := p.NextPage(ctx, opt)
				if err != nil {
					errs = append(errs, fmt.Sprintf("%s: %s", key, describe(err)))
					break
				}
				for _, obj := range page.Contents {
					found = true
					k := aws.ToString(obj.Key)
					local, err := localPath(req.DestDir, req.BasePrefix, k)
					if err != nil {
						errs = append(errs, err.Error())
						continue
					}
					it := &item{b: b, key: k, local: local, size: aws.ToInt64(obj.Size)}
					if obj.LastModified != nil {
						it.mtime = *obj.LastModified
					}
					if strings.HasSuffix(k, "/") { // 폴더 표시 객체 → 폴더만 만든다
						it.dir, it.size = true, 0
					}
					items = append(items, it)
				}
			}
			if !found {
				// 객체가 하나도 없는 폴더(공통 prefix만 있던 경우)는 빈 폴더로 만든다
				if local, err := localPath(req.DestDir, req.BasePrefix, key); err == nil {
					items = append(items, &item{b: b, key: key, local: local, dir: true})
				}
			}
			continue
		}

		hin := &s3.HeadObjectInput{Bucket: aws.String(req.Bucket), Key: aws.String(key)}
		if req.VersionID != "" {
			hin.VersionId = aws.String(req.VersionID)
		}
		head, err := client.HeadObject(ctx, hin, opt)
		if err != nil {
			errs = append(errs, fmt.Sprintf("%s: %s", key, describe(err)))
			continue
		}
		local, err := localPath(req.DestDir, req.BasePrefix, key)
		if err != nil {
			errs = append(errs, err.Error())
			continue
		}
		it := &item{b: b, key: key, local: local, size: aws.ToInt64(head.ContentLength), ver: req.VersionID}
		if head.LastModified != nil {
			it.mtime = *head.LastModified
		}
		items = append(items, it)
	}
	if len(errs) > 0 {
		return items, i18n.Errorf("일부 항목을 준비하지 못했습니다: %s", strings.Join(firstN(errs, 3), "; "))
	}
	return items, nil
}

// download는 item 하나를 내려받는다.
func (m *Manager) download(ctx context.Context, it *item, cfg settings.Settings) (skipped bool, err error) {
	b := it.b
	if it.dir {
		return false, os.MkdirAll(it.local, 0o755)
	}

	local, skip, err := resolveLocalPath(it.local, b.conflict)
	if err != nil || skip {
		return skip, err
	}
	m.mu.Lock()
	it.local = local
	m.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(local), 0o755); err != nil {
		return false, err
	}

	tmp, err := os.CreateTemp(filepath.Dir(local), filepath.Base(local)+".*"+partialSuffix)
	if err != nil {
		return false, err
	}
	tmpName := tmp.Name()
	ok := false
	defer func() {
		if !ok {
			tmp.Close()
			_ = os.Remove(tmpName)
		}
	}()

	if it.size > 0 {
		client, opt, err := m.resolve(ctx, b.ProfileID, b.Bucket)
		if err != nil {
			return false, err
		}
		dl := manager.NewDownloader(client, func(d *manager.Downloader) {
			d.PartSize = max(cfg.PartSize(), minPartSize)
			d.Concurrency = cfg.PartConcurrency
			d.ClientOptions = append(d.ClientOptions, opt)
		})
		w := &countingWriterAt{f: tmp, n: &it.done}
		in := &s3.GetObjectInput{Bucket: aws.String(b.Bucket), Key: aws.String(it.key)}
		if it.ver != "" {
			in.VersionId = aws.String(it.ver)
		}
		if _, err := dl.Download(ctx, w, in); err != nil {
			return false, err
		}
	}
	if err := tmp.Close(); err != nil {
		return false, err
	}
	if err := os.Rename(tmpName, local); err != nil {
		return false, err
	}
	ok = true
	if !it.mtime.IsZero() {
		_ = os.Chtimes(local, it.mtime, it.mtime)
	}
	return false, nil
}

type countingWriterAt struct {
	f *os.File
	n *atomic.Int64
}

func (w *countingWriterAt) WriteAt(p []byte, off int64) (int, error) {
	n, err := w.f.WriteAt(p, off)
	w.n.Add(int64(n))
	return n, err
}

// resolveLocalPath는 충돌 정책에 따라 실제로 쓸 로컬 경로를 정한다.
func resolveLocalPath(p string, c settings.Conflict) (string, bool, error) {
	exists := func(x string) (bool, error) {
		_, err := os.Lstat(x)
		if err == nil {
			return true, nil
		}
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, err
	}
	ok, err := exists(p)
	if err != nil || !ok {
		return p, false, err
	}
	switch c {
	case settings.ConflictOverwrite:
		return p, false, nil
	case settings.ConflictSkip:
		return p, true, nil
	}
	for i := 1; i <= maxRenameTries; i++ {
		cand := renamed(p, i)
		ok, err := exists(cand)
		if err != nil {
			return "", false, err
		}
		if !ok {
			return cand, false, nil
		}
	}
	return "", false, i18n.Errorf("사용할 수 있는 새 이름을 찾지 못했습니다: %s", p)
}

// localPath는 S3 키를 저장 폴더 아래 로컬 경로로 바꾼다.
// basePrefix를 뺀 나머지 경로를 쓰고, OS에서 쓸 수 없는 문자는 '_'로 바꾸며,
// ".." 등으로 저장 폴더 밖을 가리키면 오류를 낸다.
func localPath(destDir, basePrefix, key string) (string, error) {
	rel := strings.TrimPrefix(key, basePrefix)
	parts := strings.Split(strings.Trim(rel, "/"), "/")
	clean := make([]string, 0, len(parts))
	for _, p := range parts {
		switch p {
		case "", ".":
			continue
		case "..":
			return "", i18n.Errorf("안전하지 않은 경로라 건너뜁니다: %s", key)
		}
		clean = append(clean, sanitizeName(p))
	}
	if len(clean) == 0 {
		return "", i18n.Errorf("로컬 이름을 만들 수 없습니다: %s", key)
	}
	full := filepath.Join(append([]string{destDir}, clean...)...)
	if r, err := filepath.Rel(destDir, full); err != nil || strings.HasPrefix(r, "..") {
		return "", i18n.Errorf("안전하지 않은 경로라 건너뜁니다: %s", key)
	}
	return full, nil
}
