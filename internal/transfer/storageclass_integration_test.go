package transfer

import (
	"context"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

func TestStorageClass(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	if _, err := e.client.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String(e.bucket), Key: aws.String("docs/a.txt"),
		Body: nil, ContentType: aws.String("text/plain"), Metadata: map[string]string{"owner": "it"}}); err != nil {
		t.Fatal(err)
	}
	e.put("docs/sub/b.txt", "bbb")
	e.put("docs/", "") // 폴더 표시 객체는 건너뛴다
	e.put("single.txt", "single")

	class := func(key string) string {
		t.Helper()
		h, err := e.client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(e.bucket), Key: aws.String(key)})
		if err != nil {
			t.Fatal(err)
		}
		if h.StorageClass == "" {
			return string(types.StorageClassStandard)
		}
		return string(h.StorageClass)
	}

	id, err := e.m.StartStorageClass(StorageClassRequest{ProfileID: "p", Bucket: e.bucket, Keys: []string{"docs/", "single.txt"}, StorageClass: "STANDARD_IA"})
	if err != nil {
		t.Fatal(err)
	}
	b := e.wait(id)
	if b.State != StateCompleted || b.Total != 3 || b.Completed != 3 {
		t.Fatalf("변경 결과: %+v", b)
	}
	for _, k := range []string{"docs/a.txt", "docs/sub/b.txt", "single.txt"} {
		if got := class(k); got != "STANDARD_IA" {
			t.Errorf("%s 클래스 = %s", k, got)
		}
	}
	h, _ := e.client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(e.bucket), Key: aws.String("docs/a.txt")})
	if aws.ToString(h.ContentType) != "text/plain" || h.Metadata["owner"] != "it" {
		t.Errorf("메타데이터가 유지되지 않음: %s %v", aws.ToString(h.ContentType), h.Metadata)
	}

	// 이미 같은 클래스면 건너뛴다
	id, _ = e.m.StartStorageClass(StorageClassRequest{ProfileID: "p", Bucket: e.bucket, Keys: []string{"single.txt"}, StorageClass: "STANDARD_IA"})
	if b := e.wait(id); b.Skipped != 1 {
		t.Errorf("같은 클래스 건너뛰기: %+v", b)
	}
	// 되돌리기
	id, _ = e.m.StartStorageClass(StorageClassRequest{ProfileID: "p", Bucket: e.bucket, Keys: []string{"single.txt"}, StorageClass: "STANDARD"})
	if b := e.wait(id); b.Completed != 1 || class("single.txt") != "STANDARD" {
		t.Errorf("STANDARD로 되돌리기: %+v, %s", b, class("single.txt"))
	}
}
