package browser

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	"s3-explorer/internal/profile"
	"s3-explorer/internal/s3client"
)

// testTarget은 통합 테스트 대상 S3 호환 서버(path-style)의 주소와 키다.
// 세 환경 변수가 모두 있을 때만 실행한다.
//
//	S3E_TEST_ENDPOINT    예: http://192.168.0.10:8080
//	S3E_TEST_ACCESS_KEY
//	S3E_TEST_SECRET_KEY
//
// 테스트는 이름이 it-로 시작하는 버킷을 만들고 끝나면 지운다.
func testTarget(t *testing.T) (endpoint, accessKey, secretKey string) {
	t.Helper()
	endpoint = os.Getenv("S3E_TEST_ENDPOINT")
	accessKey = os.Getenv("S3E_TEST_ACCESS_KEY")
	secretKey = os.Getenv("S3E_TEST_SECRET_KEY")
	if endpoint == "" || accessKey == "" || secretKey == "" {
		t.Skip("S3E_TEST_ENDPOINT·S3E_TEST_ACCESS_KEY·S3E_TEST_SECRET_KEY가 없어 통합 테스트를 건너뜀")
	}
	return endpoint, accessKey, secretKey
}

func testClient(t *testing.T) *s3.Client {
	t.Helper()
	endpoint, ak, sk := testTarget(t)
	p := profile.Profile{Name: "it", Kind: profile.KindCompatible, Endpoint: endpoint, PathStyle: true, AccessKeyID: ak}
	p.Normalize()
	c, err := s3client.New(context.Background(), p, sk)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestBrowserIntegration(t *testing.T) {
	c := testClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()

	bucket := fmt.Sprintf("it-browser-%d", time.Now().UnixNano())
	if _, err := c.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String(bucket)}); err != nil {
		t.Fatal(Describe(err))
	}
	keys := []string{"a.txt", "dir1/", "dir1/b.txt", "dir1/sub/c.txt", "dir2/", "z.bin"}
	for _, k := range keys {
		body := strings.NewReader("")
		if !strings.HasSuffix(k, "/") {
			body = strings.NewReader("hello " + k)
		}
		_, err := c.PutObject(ctx, &s3.PutObjectInput{
			Bucket: aws.String(bucket), Key: aws.String(k), Body: body,
			ContentType: aws.String("text/plain"), Metadata: map[string]string{"owner": "it"},
		})
		if err != nil {
			t.Fatal(Describe(err))
		}
	}
	t.Cleanup(func() {
		for _, k := range keys {
			c.DeleteObject(context.Background(), &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: aws.String(k)})
		}
		c.DeleteBucket(context.Background(), &s3.DeleteBucketInput{Bucket: aws.String(bucket)})
	})

	b := New(c, false)

	buckets, err := b.ListBuckets(ctx)
	if err != nil {
		t.Fatal(Describe(err))
	}
	if !containsBucket(buckets, bucket) {
		t.Errorf("버킷 목록에 %s 없음", bucket)
	}

	root, err := b.List(ctx, bucket, "", "", 0)
	if err != nil {
		t.Fatal(Describe(err))
	}
	if got := names(root.Entries); got != "dir1/,dir2/,a.txt,z.bin" {
		t.Errorf("root = %s", got)
	}
	if root.NextToken != "" {
		t.Error("한 페이지에 다 들어와야 함")
	}

	dir1, err := b.List(ctx, bucket, "dir1/", "", 0)
	if err != nil {
		t.Fatal(Describe(err))
	}
	if got := names(dir1.Entries); got != "sub/,b.txt" {
		t.Errorf("dir1 = %s (폴더 표시 객체 dir1/ 는 숨겨야 함)", got)
	}

	// 페이지 나눔: 2개씩 받아도 전체가 빠짐없이 와야 한다.
	var all []Entry
	token := ""
	pages := 0
	for {
		p, err := b.List(ctx, bucket, "", token, 2)
		if err != nil {
			t.Fatal(Describe(err))
		}
		all = append(all, p.Entries...)
		pages++
		if p.NextToken == "" {
			break
		}
		token = p.NextToken
	}
	if pages < 2 || len(all) != 4 {
		t.Errorf("pages=%d entries=%d", pages, len(all))
	}

	d, err := b.Head(ctx, bucket, "a.txt")
	if err != nil {
		t.Fatal(Describe(err))
	}
	if d.Size != int64(len("hello a.txt")) || d.ContentType != "text/plain" || d.Metadata["owner"] != "it" {
		t.Errorf("head = %+v", d)
	}

	if _, err := b.List(ctx, bucket+"-missing", "", "", 0); err == nil {
		t.Error("없는 버킷은 오류여야 함")
	} else if msg := Describe(err).Error(); !strings.Contains(msg, "NoSuchBucket") {
		t.Errorf("오류 메시지 = %s", msg)
	}
}

func containsBucket(bs []Bucket, name string) bool {
	for _, b := range bs {
		if b.Name == name {
			return true
		}
	}
	return false
}

func names(es []Entry) string {
	out := make([]string, len(es))
	for i, e := range es {
		out[i] = e.Name
		if e.IsFolder {
			out[i] += "/"
		}
	}
	return strings.Join(out, ",")
}
