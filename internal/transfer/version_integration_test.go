package transfer

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"

	"s3-explorer/internal/settings"
)

// 버전을 지정한 다운로드는 현재 버전이 아니라 그 버전의 내용을 받아야 한다.
func TestDownloadVersion(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	t.Cleanup(func() { // 버전이 남아 있으면 버킷을 지울 수 없다 (newEnv 정리보다 먼저 실행됨)
		out, _ := e.client.ListObjectVersions(ctx, &s3.ListObjectVersionsInput{Bucket: aws.String(e.bucket)})
		if out == nil {
			return
		}
		for _, v := range out.Versions {
			e.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(e.bucket), Key: v.Key, VersionId: v.VersionId})
		}
		for _, d := range out.DeleteMarkers {
			e.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(e.bucket), Key: d.Key, VersionId: d.VersionId})
		}
	})
	if _, err := e.client.PutBucketVersioning(ctx, &s3.PutBucketVersioningInput{Bucket: aws.String(e.bucket),
		VersioningConfiguration: &types.VersioningConfiguration{Status: types.BucketVersioningStatusEnabled}}); err != nil {
		t.Fatal(err)
	}

	big := randomBytes(t, 11<<20+5) // 5MiB 파트로 나눠 받는 경로 포함
	e.put("v.bin", string(big))
	first, _ := e.client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(e.bucket), Key: aws.String("v.bin")})
	e.put("v.bin", "current")

	dst := t.TempDir()
	id, err := e.m.StartDownload(DownloadRequest{ProfileID: "p", Bucket: e.bucket, Keys: []string{"v.bin"}, DestDir: dst,
		Conflict: settings.ConflictOverwrite, VersionID: aws.ToString(first.VersionId)})
	if err != nil {
		t.Fatal(err)
	}
	if b := e.wait(id); b.State != StateCompleted || b.TotalBytes != int64(len(big)) {
		t.Fatalf("버전 다운로드 결과: %+v", b)
	}
	data, err := os.ReadFile(filepath.Join(dst, "v.bin"))
	if err != nil || string(data) != string(big) {
		t.Fatalf("이전 버전 내용이 아님 (len=%d, err=%v)", len(data), err)
	}

	if _, err := e.m.StartDownload(DownloadRequest{ProfileID: "p", Bucket: e.bucket, Keys: []string{"a", "b"}, DestDir: dst,
		Conflict: settings.ConflictOverwrite, VersionID: "x"}); err == nil {
		t.Fatal("여러 객체에 버전 지정 다운로드가 허용됨")
	}
}
