package transfer

import (
	"path"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	"s3-explorer/internal/i18n"
)

// StartPurgeVersions는 폴더 아래(하위 폴더 포함)의 모든 버전과 삭제 표시를 영구 삭제하는 Batch를 만들고 ID를 반환한다.
// 버전을 모두 훑어 item으로 만든 뒤, 보통 삭제와 같이 1,000개씩 묶어 버전 ID를 지정해 지운다.
func (m *Manager) StartPurgeVersions(req PurgeVersionsRequest) (string, error) {
	if req.ProfileID == "" || req.Bucket == "" {
		return "", i18n.New("삭제할 버킷이 없습니다")
	}
	// 버킷 전체를 한 번에 지우는 실수를 막기 위해 폴더만 받는다
	if req.Prefix == "" || !strings.HasSuffix(req.Prefix, "/") {
		return "", i18n.New("버전을 지울 폴더를 지정하세요")
	}
	name := path.Base(strings.TrimSuffix(req.Prefix, "/"))
	b := m.newBatch(KindPurgeVersions, req.ProfileID, req.Bucket, req.Prefix, titleFor([]string{name}), req.Bucket+"/"+req.Prefix)
	go func() {
		items, err := m.expandPurge(b, req)
		m.enqueue(b, items, err)
	}()
	return b.ID, nil
}

// expandPurge는 prefix 아래의 버전과 삭제 표시를 모두 item으로 만든다.
// 크기는 넣지 않는다 (삭제는 개수로 진행률을 센다).
func (m *Manager) expandPurge(b *batch, req PurgeVersionsRequest) ([]*item, error) {
	ctx := b.ctx
	c, opt, err := m.resolve(ctx, req.ProfileID, req.Bucket)
	if err != nil {
		return nil, err
	}
	var items []*item
	p := s3.NewListObjectVersionsPaginator(c, &s3.ListObjectVersionsInput{Bucket: aws.String(req.Bucket), Prefix: aws.String(req.Prefix)})
	for p.HasMorePages() {
		if ctx.Err() != nil {
			return items, nil
		}
		page, err := p.NextPage(ctx, opt)
		if err != nil {
			return items, i18n.Errorf("버전 목록을 읽지 못했습니다: %s", describe(err))
		}
		for _, v := range page.Versions {
			items = append(items, &item{b: b, key: aws.ToString(v.Key), ver: aws.ToString(v.VersionId)})
		}
		for _, d := range page.DeleteMarkers {
			items = append(items, &item{b: b, key: aws.ToString(d.Key), ver: aws.ToString(d.VersionId)})
		}
	}
	return items, nil
}
