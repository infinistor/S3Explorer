package objects

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"

	"s3-explorer/internal/profile"
	"s3-explorer/internal/s3client"
)

// S3E_TEST_ENDPOINT=http://localhost:8333 go test ./internal/objects/
func setup(t *testing.T) (*s3.Client, string, func(*s3.Options)) {
	t.Helper()
	endpoint := os.Getenv("S3E_TEST_ENDPOINT")
	if endpoint == "" {
		t.Skip("S3E_TEST_ENDPOINT가 없어 통합 테스트를 건너뜀")
	}
	p := profile.Profile{Name: "it", Kind: profile.KindCompatible, Endpoint: endpoint, PathStyle: true, AccessKeyID: "s3explorer-dev"}
	p.Normalize()
	c, err := s3client.New(context.Background(), p, "s3explorer-dev-secret")
	if err != nil {
		t.Fatal(err)
	}
	bucket := fmt.Sprintf("it-objects-%d", time.Now().UnixNano())
	if err := CreateBucket(context.Background(), c, bucket, "us-east-1"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx := context.Background()
		out, _ := c.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String(bucket)})
		if out != nil {
			for _, o := range out.Contents {
				c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: o.Key})
			}
		}
		c.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: aws.String(bucket)})
	})
	return c, bucket, func(*s3.Options) {}
}

func put(t *testing.T, c *s3.Client, bucket, key string, body []byte) {
	t.Helper()
	_, err := c.PutObject(context.Background(), &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String(key),
		Body: bytes.NewReader(body), ContentType: aws.String("text/plain"), Metadata: map[string]string{"owner": "it"}})
	if err != nil {
		t.Fatal(err)
	}
}

func get(t *testing.T, c *s3.Client, bucket, key string) []byte {
	t.Helper()
	out, err := c.GetObject(context.Background(), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
	if err != nil {
		t.Fatalf("%s: %v", key, err)
	}
	defer out.Body.Close()
	b, _ := io.ReadAll(out.Body)
	return b
}

func TestEncodeCopySource(t *testing.T) {
	got := EncodeCopySource("b", "a b/c+d=1&2/한.txt")
	want := "b/a%20b/c%2Bd%3D1%262/%ED%95%9C.txt"
	if got != want {
		t.Errorf("got %s want %s", got, want)
	}
}

func TestCopySpecialKeysAndMultipart(t *testing.T) {
	c, bucket, opt := setup(t)
	ctx := context.Background()

	// 특수 문자 키 서버 측 복사
	src := "특수 문자/a+b=c&d (1).txt"
	put(t, c, bucket, src, []byte("hello"))
	if err := Copy(ctx, c, opt, CopySpec{SrcBucket: bucket, SrcKey: src, DstBucket: bucket, DstKey: "copy/" + src, Size: 5}); err != nil {
		t.Fatal(err)
	}
	if got := string(get(t, c, bucket, "copy/"+src)); got != "hello" {
		t.Errorf("복사 내용 %q", got)
	}

	// 멀티파트 복사 경로 (한도를 낮춰서 작은 객체로 확인)
	oldLimit, oldPart := singleCopyLimit, copyPartSize
	singleCopyLimit, copyPartSize = 5<<20, 5<<20
	defer func() { singleCopyLimit, copyPartSize = oldLimit, oldPart }()

	data := make([]byte, 12<<20+7)
	rand.Read(data)
	put(t, c, bucket, "big.bin", data)
	var copied int64
	err := Copy(ctx, c, opt, CopySpec{SrcBucket: bucket, SrcKey: "big.bin", DstBucket: bucket, DstKey: "big-copy.bin",
		Size: int64(len(data)), PartConcurrency: 2, Progress: func(n int64) { copied += n }})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(get(t, c, bucket, "big-copy.bin"), data) || copied != int64(len(data)) {
		t.Errorf("멀티파트 복사 결과 불일치 (progress=%d)", copied)
	}
	md, err := GetMetadata(ctx, c, opt, bucket, "big-copy.bin")
	if err != nil || md.UserMetadata["owner"] != "it" || md.ContentType != "text/plain" {
		t.Errorf("멀티파트 복사 후 메타데이터 유지 안 됨: %+v %v", md, err)
	}
}

func TestMetadataTagsPresign(t *testing.T) {
	c, bucket, opt := setup(t)
	ctx := context.Background()
	put(t, c, bucket, "doc/한글.txt", []byte("본문"))

	err := UpdateMetadata(ctx, c, opt, bucket, "doc/한글.txt", Metadata{
		ContentType: "text/markdown; charset=utf-8", CacheControl: "max-age=60", ContentDisposition: "inline",
		UserMetadata: map[string]string{"project": "s3x", "Reviewer": "kim"},
	}, 2)
	if err != nil {
		t.Fatal(err)
	}
	md, err := GetMetadata(ctx, c, opt, bucket, "doc/한글.txt")
	if err != nil {
		t.Fatal(err)
	}
	if md.ContentType != "text/markdown; charset=utf-8" || md.CacheControl != "max-age=60" || md.UserMetadata["project"] != "s3x" {
		t.Errorf("메타데이터 변경 결과: %+v", md)
	}
	if _, ok := md.UserMetadata["owner"]; ok {
		t.Error("REPLACE이므로 기존 메타데이터 owner는 지워져야 함")
	}
	if string(get(t, c, bucket, "doc/한글.txt")) != "본문" {
		t.Error("메타데이터 변경 후 내용이 바뀜")
	}
	if err := UpdateMetadata(ctx, c, opt, bucket, "doc/한글.txt", Metadata{UserMetadata: map[string]string{"잘못된키": "x"}}, 1); err == nil {
		t.Error("비ASCII 메타데이터 키는 거부해야 함")
	}

	if err := PutTags(ctx, c, opt, bucket, "doc/한글.txt", []Tag{{"env", "dev"}, {"팀", "스토리지"}}); err != nil {
		t.Fatal(err)
	}
	tags, err := GetTags(ctx, c, opt, bucket, "doc/한글.txt")
	if err != nil || len(tags) != 2 || tags[0].Key != "env" || tags[1].Value != "스토리지" {
		t.Errorf("태그: %+v %v", tags, err)
	}
	if err := PutTags(ctx, c, opt, bucket, "doc/한글.txt", nil); err != nil {
		t.Fatal(err)
	}
	if tags, _ := GetTags(ctx, c, opt, bucket, "doc/한글.txt"); len(tags) != 0 {
		t.Errorf("태그 삭제 후: %+v", tags)
	}
	if err := PutTags(ctx, c, opt, bucket, "doc/한글.txt", []Tag{{"a", "1"}, {"a", "2"}}); err == nil {
		t.Error("중복 태그 키는 거부해야 함")
	}

	url, err := Presign(ctx, c, opt, bucket, "doc/한글.txt", time.Minute, true)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || string(body) != "본문" {
		t.Errorf("Presigned GET: %d %q", resp.StatusCode, body)
	}
	if cd := resp.Header.Get("Content-Disposition"); !strings.HasPrefix(cd, "attachment") {
		t.Errorf("Content-Disposition = %q", cd)
	}
	if _, err := Presign(ctx, c, opt, bucket, "x", 8*24*time.Hour, false); err == nil {
		t.Error("7일 초과는 거부해야 함")
	}
}

func TestFolderAndBucket(t *testing.T) {
	c, bucket, opt := setup(t)
	ctx := context.Background()

	key, err := CreateFolder(ctx, c, opt, bucket, "a/", "새 폴더")
	if err != nil || key != "a/새 폴더/" {
		t.Fatalf("폴더 생성: %q %v", key, err)
	}
	if _, err := CreateFolder(ctx, c, opt, bucket, "a/", "새 폴더"); !errors.Is(err, ErrExists) {
		t.Errorf("중복 폴더: %v", err)
	}
	put(t, c, bucket, "b/file.txt", []byte("x")) // 표시 객체 없이 하위 객체만 있는 폴더
	if _, err := CreateFolder(ctx, c, opt, bucket, "", "b"); !errors.Is(err, ErrExists) {
		t.Errorf("암묵적 폴더 중복: %v", err)
	}
	for _, bad := range []string{"", "a/b", "..", " "} {
		if _, err := CreateFolder(ctx, c, opt, bucket, "", bad); err == nil {
			t.Errorf("이름 %q 는 거부해야 함", bad)
		}
	}

	nb := bucket + "-2"
	if err := CreateBucket(ctx, c, nb, "us-east-1"); err != nil {
		t.Fatal(err)
	}
	put(t, c, nb, "x", []byte("x"))
	if err := DeleteBucket(ctx, c, opt, nb); err == nil {
		t.Error("비어 있지 않은 버킷 삭제는 실패해야 함")
	}
	c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(nb), Key: aws.String("x")})
	if err := DeleteBucket(ctx, c, opt, nb); err != nil {
		t.Errorf("빈 버킷 삭제: %v", err)
	}
	for _, bad := range []string{"ab", "Upper", "-start", "a..b", "has_underscore"} {
		if ValidateBucketName(bad) == nil {
			t.Errorf("버킷 이름 %q 는 거부해야 함", bad)
		}
	}
}

func TestGetBucketInfo(t *testing.T) {
	c, bucket, opt := setup(t)
	ctx := context.Background()
	if _, err := c.PutBucketTagging(ctx, &s3.PutBucketTaggingInput{
		Bucket:  aws.String(bucket),
		Tagging: &types.Tagging{TagSet: []types.Tag{{Key: aws.String("env"), Value: aws.String("dev")}}},
	}, opt); err != nil {
		t.Logf("버킷 태그 설정 실패(무시): %v", err)
	}
	info := GetBucketInfo(ctx, c, opt, bucket, func(err error) error { return err })
	t.Logf("info: %+v", info)
	if info.Name != bucket {
		t.Fatalf("name = %q", info.Name)
	}
	for _, sec := range []string{SecGeneral, SecRegion, SecOwner, SecVersioning, SecEncryption, SecObjectLock, SecPublicAccess, SecTags, SecPolicy, SecCORS, SecLifecycle} {
		st, ok := info.Sections[sec]
		if !ok {
			t.Errorf("section %s 없음", sec)
			continue
		}
		t.Logf("%-13s %-11s %s", sec, st.State, st.Message)
	}
	if info.Sections[SecGeneral].State != SectionOK || info.CreationDate == "" {
		t.Errorf("생성일 조회 실패: %+v %q", info.Sections[SecGeneral], info.CreationDate)
	}
}

func TestGetObjectInfo(t *testing.T) {
	c, bucket, opt := setup(t)
	ctx := context.Background()
	put(t, c, bucket, "info/a.txt", []byte("hello"))
	if err := PutTags(ctx, c, opt, bucket, "info/a.txt", []Tag{{Key: "env", Value: "dev"}}); err != nil {
		t.Logf("태그 설정 실패(무시): %v", err)
	}
	info, err := GetObjectInfo(ctx, c, opt, bucket, "info/a.txt", func(err error) error { return err })
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("info: %+v", info)
	if info.Size != 5 || info.ContentType != "text/plain" || info.Metadata["owner"] != "it" {
		t.Errorf("기본 정보가 다름: size=%d type=%q meta=%v", info.Size, info.ContentType, info.Metadata)
	}
	for _, sec := range []string{SecObjTags, SecObjACL} {
		st := info.Sections[sec]
		t.Logf("%-5s %-11s %s", sec, st.State, st.Message)
	}

	if _, err := GetObjectInfo(ctx, c, opt, bucket, "info/none.txt", func(err error) error { return err }); err == nil {
		t.Error("없는 객체인데 오류가 없음")
	}
}
