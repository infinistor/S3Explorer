package transfer

import (
	"context"
	"fmt"
	"path"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"

	"s3-explorer/internal/i18n"
	"s3-explorer/internal/objects"
	"s3-explorer/internal/settings"
)

// StartStorageClass는 스토리지 클래스 변경 Batch를 만들고 ID를 반환한다. 폴더는 아래 객체를 모두 바꾼다.
func (m *Manager) StartStorageClass(req StorageClassRequest) (string, error) {
	if req.ProfileID == "" || req.Bucket == "" {
		return "", i18n.New("버킷이 없습니다")
	}
	if len(req.Keys) == 0 {
		return "", i18n.New("바꿀 항목이 없습니다")
	}
	req.StorageClass = strings.TrimSpace(req.StorageClass)
	if req.StorageClass == "" {
		return "", i18n.New("바꿀 스토리지 클래스를 선택하세요")
	}
	names := make([]string, len(req.Keys))
	for i, k := range req.Keys {
		if k == "" {
			return "", i18n.New("빈 키는 바꿀 수 없습니다")
		}
		names[i] = path.Base(strings.TrimSuffix(k, "/"))
	}
	b := m.newBatch(KindStorageClass, req.ProfileID, req.Bucket, "", titleFor(names), req.StorageClass)
	b.storageClass = req.StorageClass
	go func() {
		items, err := m.expandStorageClass(b, req)
		m.enqueue(b, items, err)
	}()
	return b.ID, nil
}

func (m *Manager) expandStorageClass(b *batch, req StorageClassRequest) ([]*item, error) {
	ctx := b.ctx
	c, opt, err := m.resolve(ctx, req.ProfileID, req.Bucket)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var items []*item
	var errs []string
	add := func(key string, size int64) {
		// 폴더 표시 객체("dir/", 0바이트)는 내용이 없으므로 건너뛴다
		if seen[key] || (strings.HasSuffix(key, "/") && size == 0) {
			return
		}
		seen[key] = true
		items = append(items, &item{b: b, key: key, src: key, size: size})
	}
	for _, k := range req.Keys {
		if ctx.Err() != nil {
			return items, nil
		}
		if strings.HasSuffix(k, "/") {
			if err := listAll(ctx, c, opt, req.Bucket, k, func(o types.Object) { add(aws.ToString(o.Key), aws.ToInt64(o.Size)) }); err != nil {
				errs = append(errs, fmt.Sprintf("%s: %s", k, describe(err)))
			}
			continue
		}
		h, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(req.Bucket), Key: aws.String(k)}, opt)
		if err != nil {
			errs = append(errs, fmt.Sprintf("%s: %s", k, describe(err)))
			continue
		}
		add(k, aws.ToInt64(h.ContentLength))
	}
	if len(errs) > 0 {
		return items, i18n.Errorf("일부 항목을 준비하지 못했습니다: %s", strings.Join(firstN(errs, 3), "; "))
	}
	return items, nil
}

// changeClass는 객체 하나를 같은 키로 복사해 스토리지 클래스를 바꾼다. 이미 같은 클래스면 건너뛴다.
func (m *Manager) changeClass(ctx context.Context, it *item, cfg settings.Settings) (bool, error) {
	b := it.b
	c, opt, err := m.resolve(ctx, b.ProfileID, b.Bucket)
	if err != nil {
		return false, err
	}
	h, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(b.Bucket), Key: aws.String(it.key)}, opt)
	if err != nil {
		return false, err
	}
	current := string(h.StorageClass)
	if current == "" {
		current = string(types.StorageClassStandard) // HeadObject는 STANDARD일 때 값을 비워 둔다
	}
	if current == b.storageClass {
		return true, nil
	}
	err = objects.Copy(ctx, c, opt, objects.CopySpec{
		SrcBucket: b.Bucket, SrcKey: it.key, DstBucket: b.Bucket, DstKey: it.key,
		Size: aws.ToInt64(h.ContentLength), Head: h, StorageClass: b.storageClass,
		PartConcurrency: cfg.PartConcurrency, Progress: func(n int64) { it.done.Add(n) },
	})
	if err != nil {
		return false, err
	}
	return false, nil
}
