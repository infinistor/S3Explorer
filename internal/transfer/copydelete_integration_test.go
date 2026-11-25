package transfer

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	"s3-explorer/internal/settings"
)

func (e *env) put(key, body string) {
	e.t.Helper()
	_, err := e.client.PutObject(context.Background(), &s3.PutObjectInput{Bucket: aws.String(e.bucket), Key: aws.String(key), Body: strings.NewReader(body)})
	if err != nil {
		e.t.Fatal(err)
	}
}

// hasFolder는 prefix 바로 아래 목록에 folder가 공통 prefix(폴더)로 보이는지 확인한다.
func (e *env) hasFolder(prefix, folder string) bool {
	e.t.Helper()
	out, err := e.client.ListObjectsV2(context.Background(), &s3.ListObjectsV2Input{
		Bucket: aws.String(e.bucket), Prefix: aws.String(prefix), Delimiter: aws.String("/"),
	})
	if err != nil {
		e.t.Fatal(err)
	}
	for _, cp := range out.CommonPrefixes {
		if aws.ToString(cp.Prefix) == folder {
			return true
		}
	}
	return false
}

func TestCopyMoveDelete(t *testing.T) {
	e := newEnv(t)
	for _, k := range []string{"src/a.txt", "src/sub/b.txt", "src/sub/c d+e.txt", "other.txt"} {
		e.put(k, "v:"+k)
	}
	e.put("src/empty/", "") // 폴더 표시 객체

	// 폴더 복사: src/ → dst/ 아래로 (dst/src/...)
	id, err := e.m.StartCopy(CopyRequest{ProfileID: "p", SrcBucket: e.bucket, SrcBase: "", Keys: []string{"src/", "other.txt"},
		DstBucket: e.bucket, DstPrefix: "dst/", Conflict: settings.ConflictOverwrite})
	if err != nil {
		t.Fatal(err)
	}
	if b := e.wait(id); b.State != StateCompleted || b.Completed != 5 {
		fails, _ := e.m.Failures(id)
		t.Fatalf("복사: %+v / 실패: %+v", b, fails)
	}
	want := "dst/other.txt=11, dst/src/a.txt=11, dst/src/empty/=0, dst/src/sub/b.txt=15, dst/src/sub/c d+e.txt=19"
	if got := sortedKeys(e.keys("dst/")); got != want {
		t.Errorf("복사 결과\n got %s\nwant %s", got, want)
	}

	// 같은 이름 건너뛰기
	id, _ = e.m.StartCopy(CopyRequest{ProfileID: "p", SrcBucket: e.bucket, Keys: []string{"other.txt"}, DstBucket: e.bucket, DstPrefix: "dst/", Conflict: settings.ConflictSkip})
	if b := e.wait(id); b.Skipped != 1 {
		t.Errorf("복사 건너뛰기: %+v", b)
	}

	// 폴더 이름 바꾸기(이동): dst/src/ → dst/renamed/
	id, _ = e.m.StartCopy(CopyRequest{ProfileID: "p", SrcBucket: e.bucket, SrcBase: "dst/src/", Keys: []string{"dst/src/"},
		DstBucket: e.bucket, DstPrefix: "dst/renamed/", Move: true, Conflict: settings.ConflictOverwrite})
	if b := e.wait(id); b.State != StateCompleted || b.Completed != 4 {
		t.Fatalf("이름 바꾸기: %+v", b)
	}
	if n := len(e.keys("dst/src/")); n != 0 {
		t.Errorf("이동 후 원본이 남음: %d", n)
	}
	if e.hasFolder("dst/", "dst/src/") {
		t.Error("이동 후 원본 폴더가 목록에 남음")
	}
	if got := sortedKeys(e.keys("dst/renamed/")); !strings.Contains(got, "dst/renamed/sub/c d+e.txt") || len(e.keys("dst/renamed/")) != 4 {
		t.Errorf("이동 결과: %s", got)
	}

	// 다른 버킷으로 이동
	other := e.bucket + "-b"
	if _, err := e.client.CreateBucket(context.Background(), &s3.CreateBucketInput{Bucket: aws.String(other)}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx := context.Background()
		out, _ := e.client.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String(other)})
		if out != nil {
			for _, o := range out.Contents {
				e.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(other), Key: o.Key})
			}
		}
		e.client.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: aws.String(other)})
	})
	id, _ = e.m.StartCopy(CopyRequest{ProfileID: "p", SrcBucket: e.bucket, Keys: []string{"other.txt"}, DstBucket: other, DstPrefix: "in/", Move: true, Conflict: settings.ConflictOverwrite})
	if b := e.wait(id); b.State != StateCompleted {
		t.Fatalf("버킷 간 이동: %+v", b)
	}
	if _, ok := e.keys("")["other.txt"]; ok {
		t.Error("버킷 간 이동 후 원본이 남음")
	}

	// 잘못된 요청
	if _, err := e.m.StartCopy(CopyRequest{ProfileID: "p", SrcBucket: e.bucket, Keys: []string{"dst/"}, DstBucket: e.bucket, DstPrefix: "dst/x/", Conflict: settings.ConflictOverwrite}); err == nil {
		t.Error("폴더를 자기 안으로 복사하면 오류여야 함")
	}
	if _, err := e.m.StartCopy(CopyRequest{ProfileID: "p", SrcBucket: e.bucket, SrcBase: "src/a.txt", Keys: []string{"src/a.txt"}, DstBucket: e.bucket, DstPrefix: "src/a.txt", Move: true, Conflict: settings.ConflictOverwrite}); err == nil {
		t.Error("같은 위치로 이동하면 오류여야 함")
	}

	// 폴더 삭제 (2,500개 → DeleteObjects 3번)
	for i := 0; i < 2500; i++ {
		e.put(fmt.Sprintf("bulk/%04d", i), "")
	}
	start := time.Now()
	id, _ = e.m.StartDelete(DeleteRequest{ProfileID: "p", Bucket: e.bucket, Keys: []string{"bulk/", "src/a.txt"}})
	b := e.wait(id)
	if b.State != StateCompleted || b.Completed != 2501 {
		t.Fatalf("삭제: %+v", b)
	}
	t.Logf("2,501개 삭제: %s", time.Since(start).Round(time.Millisecond))
	if n := len(e.keys("bulk/")); n != 0 {
		t.Errorf("삭제 후 남은 객체: %d", n)
	}
	if e.hasFolder("", "bulk/") {
		t.Error("삭제 후 빈 폴더가 목록에 남음")
	}

	// 하위 폴더가 있는 폴더 삭제
	e.put("tree/a/b/c.txt", "c")
	e.put("tree/a/d.txt", "d")
	e.put("tree/x/", "")
	id, _ = e.m.StartDelete(DeleteRequest{ProfileID: "p", Bucket: e.bucket, Keys: []string{"tree/"}})
	if b := e.wait(id); b.State != StateCompleted {
		t.Fatalf("트리 삭제: %+v", b)
	}
	if e.hasFolder("", "tree/") {
		t.Error("하위 폴더가 있던 폴더가 목록에 남음")
	}

	// 객체가 하나도 없는 빈 폴더 삭제
	e.put("hollow/", "")
	id, _ = e.m.StartDelete(DeleteRequest{ProfileID: "p", Bucket: e.bucket, Keys: []string{"hollow/"}})
	e.wait(id)
	if e.hasFolder("", "hollow/") {
		t.Error("빈 폴더가 지워지지 않음")
	}
	if _, ok := e.keys("src/")["src/a.txt"]; ok {
		t.Error("src/a.txt가 지워지지 않음")
	}
}
