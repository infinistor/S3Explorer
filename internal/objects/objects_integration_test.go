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

// S3 호환 서버가 필요하다. 접속 정보는 testTarget 참고.
func setup(t *testing.T) (*s3.Client, string, func(*s3.Options)) {
	t.Helper()
	endpoint, ak, sk := testTarget(t)
	p := profile.Profile{Name: "it", Kind: profile.KindCompatible, Endpoint: endpoint, PathStyle: true, AccessKeyID: ak}
	p.Normalize()
	c, err := s3client.New(context.Background(), p, sk)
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

func TestVersions(t *testing.T) {
	c, bucket, opt := setup(t)
	ctx := context.Background()
	// 버전이 남아 있으면 버킷을 지울 수 없으므로 모든 버전·삭제 표시를 먼저 지운다 (setup 정리보다 먼저 실행됨)
	t.Cleanup(func() {
		p := s3.NewListObjectVersionsPaginator(c, &s3.ListObjectVersionsInput{Bucket: aws.String(bucket)})
		for p.HasMorePages() {
			page, err := p.NextPage(ctx)
			if err != nil {
				return
			}
			for _, v := range page.Versions {
				c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: v.Key, VersionId: v.VersionId})
			}
			for _, d := range page.DeleteMarkers {
				c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: d.Key, VersionId: d.VersionId})
			}
		}
	})

	if err := SetVersioning(ctx, c, opt, bucket, true); err != nil {
		t.Fatal(err)
	}
	put := func(key, body string) {
		t.Helper()
		if _, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String(key), Body: strings.NewReader(body)}); err != nil {
			t.Fatal(err)
		}
	}
	get := func(key string) string {
		t.Helper()
		out, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
		if err != nil {
			t.Fatalf("GetObject %s: %v", key, err)
		}
		defer out.Body.Close()
		b, _ := io.ReadAll(out.Body)
		return string(b)
	}

	for _, key := range []string{"doc.txt", "폴더/a b+c.txt"} {
		t.Run(key, func(t *testing.T) {
			put(key, "one")
			put(key, "two")
			put(key+".bak", "other") // 접두어만 같은 키는 목록에 섞이면 안 된다

			list, err := ListVersions(ctx, c, opt, bucket, key)
			if err != nil {
				t.Fatal(err)
			}
			if len(list.Versions) != 2 || !list.Versions[0].IsLatest || list.Versions[0].Size != 3 {
				t.Fatalf("버전 목록: %+v", list.Versions)
			}
			oldest := list.Versions[1]

			// 이전 버전 복원 → 새 현재 버전, 기존 버전 유지
			if err := RestoreVersion(ctx, c, opt, bucket, key, oldest.VersionID, oldest.Size, 2); err != nil {
				t.Fatal(err)
			}
			if got := get(key); got != "one" {
				t.Fatalf("복원 후 내용 = %q", got)
			}
			list, _ = ListVersions(ctx, c, opt, bucket, key)
			if len(list.Versions) != 3 {
				t.Fatalf("복원 후 버전 수 = %d", len(list.Versions))
			}

			// 삭제 → 삭제 표시가 현재 버전, 삭제된 항목 목록에 나타남
			if _, err := c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)}); err != nil {
				t.Fatal(err)
			}
			list, _ = ListVersions(ctx, c, opt, bucket, key)
			if !list.Versions[0].DeleteMarker || !list.Versions[0].IsLatest {
				t.Fatalf("삭제 후 첫 항목이 삭제 표시가 아님: %+v", list.Versions[0])
			}
			deleted, err := ListDeleted(ctx, c, opt, bucket, "")
			if err != nil {
				t.Fatal(err)
			}
			found := false
			for _, d := range deleted.Items {
				if d.Key == key {
					found = d.Size == 3 && d.Versions == 3
				}
				if d.Key == key+".bak" {
					t.Fatalf("삭제하지 않은 객체가 목록에 있음: %s", d.Key)
				}
			}
			if !found {
				t.Fatalf("삭제된 항목 목록에 %s가 없거나 값이 다름: %+v", key, deleted.Items)
			}

			// 되살리기
			if err := Undelete(ctx, c, opt, bucket, key); err != nil {
				t.Fatal(err)
			}
			if got := get(key); got != "one" {
				t.Fatalf("되살린 뒤 내용 = %q", got)
			}
			if err := Undelete(ctx, c, opt, bucket, key); !errors.Is(err, ErrNotDeleted) {
				t.Fatalf("삭제되지 않은 객체 되살리기: %v", err)
			}

			// 특정 버전 영구 삭제
			if err := DeleteVersion(ctx, c, opt, bucket, key, oldest.VersionID); err != nil {
				t.Fatal(err)
			}
			list, _ = ListVersions(ctx, c, opt, bucket, key)
			for _, v := range list.Versions {
				if v.VersionID == oldest.VersionID {
					t.Fatalf("영구 삭제한 버전이 남아 있음")
				}
			}
		})
	}

	// 큰 이전 버전 복원 (멀티파트 복사 경로, 한도를 낮춰서 확인)
	t.Run("multipart", func(t *testing.T) {
		oldLimit, oldPart := singleCopyLimit, copyPartSize
		singleCopyLimit, copyPartSize = 5<<20, 5<<20
		defer func() { singleCopyLimit, copyPartSize = oldLimit, oldPart }()

		v1 := make([]byte, 11<<20+3)
		rand.Read(v1)
		put("big.bin", string(v1))
		put("big.bin", "small")
		list, err := ListVersions(ctx, c, opt, bucket, "big.bin")
		if err != nil || len(list.Versions) != 2 {
			t.Fatalf("버전 목록: %+v %v", list.Versions, err)
		}
		old := list.Versions[1]
		if err := RestoreVersion(ctx, c, opt, bucket, "big.bin", old.VersionID, old.Size, 2); err != nil {
			t.Fatal(err)
		}
		if got := get("big.bin"); got != string(v1) {
			t.Fatalf("멀티파트 복원 내용 불일치 (길이 %d)", len(got))
		}
	})

	if err := SetVersioning(ctx, c, opt, bucket, false); err != nil {
		t.Fatal(err)
	}
	v, err := c.GetBucketVersioning(ctx, &s3.GetBucketVersioningInput{Bucket: aws.String(bucket)})
	if err != nil || v.Status != types.BucketVersioningStatusSuspended {
		t.Fatalf("일시 중지 후 상태 = %v, %v", v.Status, err)
	}
}

func TestBucketConfig(t *testing.T) {
	c, bucket, opt := setup(t)
	ctx := context.Background()
	results := map[ConfigKind]string{}
	for kind, text := range map[ConfigKind]string{
		ConfigCORS:      `{"CORSRules": [{"AllowedOrigins": ["https://example.com"], "AllowedMethods": ["GET", "PUT"], "AllowedHeaders": ["*"], "MaxAgeSeconds": 600}]}`,
		ConfigLifecycle: `{"Rules": [{"ID": "expire-logs", "Status": "Enabled", "Filter": {"Prefix": "logs/"}, "Expiration": {"Days": 30}}]}`,
		ConfigPolicy: fmt.Sprintf(`{"Version": "2012-10-17", "Statement": [{"Sid": "PublicRead", "Effect": "Allow", "Principal": "*",
			"Action": ["s3:GetObject"], "Resource": ["arn:aws:s3:::%s/*"]}]}`, bucket),
	} {
		before, err := GetBucketConfig(ctx, c, opt, bucket, kind)
		if err != nil || before != "" {
			t.Errorf("%s: 설정 전 조회 = %q, %v", kind, before, err)
		}
		if err := PutBucketConfig(ctx, c, opt, bucket, kind, text); err != nil {
			results[kind] = "저장 실패: " + err.Error()
			continue
		}
		got, err := GetBucketConfig(ctx, c, opt, bucket, kind)
		if err != nil || got == "" {
			results[kind] = fmt.Sprintf("저장 후 조회 실패: %q %v", got, err)
			continue
		}
		if err := PutBucketConfig(ctx, c, opt, bucket, kind, ""); err != nil {
			results[kind] = "삭제 실패: " + err.Error()
			continue
		}
		after, err := GetBucketConfig(ctx, c, opt, bucket, kind)
		if err != nil || after != "" {
			results[kind] = fmt.Sprintf("삭제 후 조회 = %q, %v", after, err)
			continue
		}
		results[kind] = "OK\n" + got
	}
	// 서버마다 지원 범위가 달라 결과를 기록한다. 저장·조회·삭제 중 실패는 지원하지 않는 기능일 수 있다.
	for kind, r := range results {
		t.Logf("%s: %s", kind, r)
	}
	// 잘못된 JSON은 서버에 보내기 전에 막아야 한다
	if err := PutBucketConfig(ctx, c, opt, bucket, ConfigCORS, `{"CORSRules": [{"AllowedOrigins": ["*"], "AllowedMethods": ["PATCH"]}]}`); err == nil {
		t.Error("PATCH 메서드가 허용됨")
	}
	if err := PutBucketConfig(ctx, c, opt, bucket, ConfigPolicy, `{"Version": "2012-10-17"}`); err == nil {
		t.Error("Statement 없는 정책이 허용됨")
	}
}

// 큰 객체(멀티파트 복사)의 스토리지 클래스 변경 경로 (한도를 낮춰서 확인)
func TestCopyStorageClassMultipart(t *testing.T) {
	c, bucket, opt := setup(t)
	ctx := context.Background()
	oldLimit, oldPart := singleCopyLimit, copyPartSize
	singleCopyLimit, copyPartSize = 5<<20, 5<<20
	defer func() { singleCopyLimit, copyPartSize = oldLimit, oldPart }()

	data := make([]byte, 11<<20+1)
	rand.Read(data)
	put(t, c, bucket, "big.bin", data)
	err := Copy(ctx, c, opt, CopySpec{SrcBucket: bucket, SrcKey: "big.bin", DstBucket: bucket, DstKey: "big.bin",
		Size: int64(len(data)), StorageClass: "STANDARD_IA", PartConcurrency: 2})
	if err != nil {
		t.Fatal(err)
	}
	h, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String("big.bin")}, opt)
	if err != nil || h.StorageClass != types.StorageClassStandardIa {
		t.Fatalf("클래스 = %q, %v", h.StorageClass, err)
	}
	if !bytes.Equal(get(t, c, bucket, "big.bin"), data) {
		t.Error("내용이 바뀜")
	}
}

// 입력 창으로 편집하는 버킷 설정. 서버마다 지원 범위가 달라 결과를 기록하고, 저장에 성공하면 조회 결과가 맞는지 본다.
func TestBucketSettings(t *testing.T) {
	c, bucket, opt := setup(t)
	ctx := context.Background()
	info := func() BucketInfo { return GetBucketInfo(ctx, c, opt, bucket, func(err error) error { return err }) }

	// 태그
	if err := PutBucketTags(ctx, c, opt, bucket, []Tag{{Key: "team", Value: "storage"}, {Key: "env", Value: "dev"}}); err != nil {
		t.Logf("태그 저장 실패: %v", err)
	} else if got := info(); len(got.Tags) != 2 {
		t.Errorf("태그 조회: %+v %+v", got.Tags, got.Sections[SecTags])
	} else if err := PutBucketTags(ctx, c, opt, bucket, nil); err != nil || len(info().Tags) != 0 {
		t.Errorf("태그 삭제: %v", err)
	} else {
		t.Log("태그: OK")
	}
	if err := PutBucketTags(ctx, c, opt, bucket, []Tag{{Key: "a"}, {Key: "a"}}); err == nil {
		t.Error("중복 키가 허용됨")
	}

	// 퍼블릭 액세스 차단
	pab := PublicAccessBlock{BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: false, RestrictPublicBuckets: true}
	if err := PutPublicAccessBlock(ctx, c, opt, bucket, pab, false); err != nil {
		t.Logf("퍼블릭 액세스 차단 저장 실패: %v", err)
	} else if got := info(); got.PublicAccess != pab {
		t.Errorf("퍼블릭 액세스 차단 조회: %+v", got.PublicAccess)
	} else if err := PutPublicAccessBlock(ctx, c, opt, bucket, PublicAccessBlock{}, true); err != nil {
		t.Errorf("퍼블릭 액세스 차단 삭제: %v", err)
	} else {
		t.Log("퍼블릭 액세스 차단: OK")
	}

	// 기본 암호화
	if err := PutBucketEncryption(ctx, c, opt, bucket, EncryptionRule{Algorithm: "AES256"}); err != nil {
		t.Logf("기본 암호화 저장 실패: %v", err)
	} else if got := info(); len(got.Encryption) != 1 || got.Encryption[0].Algorithm != "AES256" {
		t.Errorf("기본 암호화 조회: %+v %+v", got.Encryption, got.Sections[SecEncryption])
	} else if err := PutBucketEncryption(ctx, c, opt, bucket, EncryptionRule{}); err != nil || len(info().Encryption) != 0 {
		t.Errorf("기본 암호화 삭제: %v", err)
	} else {
		t.Log("기본 암호화: OK")
	}
	if err := PutBucketEncryption(ctx, c, opt, bucket, EncryptionRule{Algorithm: "AES256", KMSKeyID: "k"}); err == nil {
		t.Error("AES256에 KMS 키가 허용됨")
	}

	// 객체 잠금 (버전 관리 필요)
	if err := PutObjectLock(ctx, c, opt, bucket, ObjectLockSetting{Mode: "GOVERNANCE", Days: 1, Years: 1}); err == nil {
		t.Error("일·년 동시 지정이 허용됨")
	}
	if err := SetVersioning(ctx, c, opt, bucket, true); err != nil {
		t.Fatal(err)
	}
	if err := PutObjectLock(ctx, c, opt, bucket, ObjectLockSetting{Mode: "GOVERNANCE", Days: 1}); err != nil {
		t.Logf("객체 잠금 저장 실패: %v", err)
	} else if got := info(); got.ObjectLock != "Enabled" || got.ObjectLockMode != "GOVERNANCE" || got.ObjectLockDays != 1 {
		t.Errorf("객체 잠금 조회: %s %s %d %+v", got.ObjectLock, got.ObjectLockMode, got.ObjectLockDays, got.Sections[SecObjectLock])
	} else if err := PutObjectLock(ctx, c, opt, bucket, ObjectLockSetting{}); err != nil || info().ObjectLockMode != "" {
		t.Errorf("기본 보존 지우기: %v", err)
	} else {
		t.Log("객체 잠금: OK")
		objectLockOnLockedBucket(t, c, bucket, opt)
	}
	// 버전 관리를 켰으므로 정리 때 버킷을 지울 수 있게 일시 중지는 하지 않는다 (객체가 없어 삭제 가능)
}

// 객체 정보 화면에서 편집하는 객체 설정. 서버마다 지원 범위가 달라 결과를 기록한다.
func TestObjectSettings(t *testing.T) {
	c, bucket, opt := setup(t)
	ctx := context.Background()
	put(t, c, bucket, "o.txt", []byte("hello"))
	info := func() ObjectInfo {
		i, err := GetObjectInfo(ctx, c, opt, bucket, "o.txt", func(err error) error { return err })
		if err != nil {
			t.Fatal(err)
		}
		return i
	}

	// 암호화 방식 지정 없이(버킷 기본값) 다시 쓰기: 같은 키 복사 자체가 되는지 확인
	if err := SetObjectEncryption(ctx, c, opt, bucket, "o.txt", EncryptionRule{}, 2); err != nil {
		t.Fatalf("암호화 기본값으로 다시 쓰기 실패: %v", err)
	}
	if string(get(t, c, bucket, "o.txt")) != "hello" || info().Metadata["owner"] != "it" || info().ContentType != "text/plain" {
		t.Errorf("다시 쓴 뒤 내용·메타데이터가 바뀜")
	}
	// 암호화: 내용·메타데이터 유지
	if err := SetObjectEncryption(ctx, c, opt, bucket, "o.txt", EncryptionRule{Algorithm: "AES256"}, 2); err != nil {
		t.Logf("암호화 변경 실패: %v", err)
	} else {
		i := info()
		t.Logf("암호화 변경 후: %q", i.ServerSideEncryption)
		if string(get(t, c, bucket, "o.txt")) != "hello" || i.Metadata["owner"] != "it" {
			t.Errorf("암호화 변경 후 내용·메타데이터가 바뀜: %v", i.Metadata)
		}
	}
	if err := SetObjectEncryption(ctx, c, opt, bucket, "o.txt", EncryptionRule{Algorithm: "AES256", KMSKeyID: "k"}, 2); err == nil {
		t.Error("AES256에 KMS 키가 허용됨")
	}

	// ACL
	if err := PutObjectACL(ctx, c, opt, bucket, "o.txt", ACLInput{Canned: "public-read"}); err != nil {
		t.Logf("ACL 변경 실패: %v", err)
	} else {
		t.Logf("ACL 변경 후 권한: %+v", info().Grants)
		_ = PutObjectACL(ctx, c, opt, bucket, "o.txt", ACLInput{Canned: "private"})
	}
	if err := PutObjectACL(ctx, c, opt, bucket, "o.txt", ACLInput{Canned: "everyone"}); err == nil {
		t.Error("알 수 없는 ACL이 허용됨")
	}

	// 보존·법적 보존 (객체 잠금이 켜진 버킷이 아니면 서버가 거부하는 것이 정상)
	err := SetObjectRetention(ctx, c, opt, bucket, "o.txt", ObjectLockState{Mode: "GOVERNANCE", RetainUntil: time.Now().Add(time.Hour).UTC().Format(time.RFC3339)})
	t.Logf("잠금 안 된 버킷에 보존 설정: %v", err)
	if err := SetObjectRetention(ctx, c, opt, bucket, "o.txt", ObjectLockState{Mode: "GOVERNANCE", RetainUntil: "2000-01-01T00:00:00Z"}); err == nil {
		t.Error("지난 날짜 보존 기한이 허용됨")
	}
}

// 객체 잠금이 켜진 버킷에서 객체 보존 기간·법적 보존을 바꾸고, 우회 권한으로 풀어 정리한다.
func objectLockOnLockedBucket(t *testing.T, c *s3.Client, bucket string, opt func(*s3.Options)) {
	ctx := context.Background()
	put(t, c, bucket, "locked.txt", []byte("x"))
	objInfo := func() ObjectInfo {
		i, err := GetObjectInfo(ctx, c, opt, bucket, "locked.txt", func(err error) error { return err })
		if err != nil {
			t.Fatal(err)
		}
		return i
	}
	defer func() { // 버전을 모두 지워 버킷을 지울 수 있게 한다 (GOVERNANCE는 우회 권한으로 삭제)
		_ = SetObjectLegalHold(ctx, c, opt, bucket, "locked.txt", false)
		out, _ := c.ListObjectVersions(ctx, &s3.ListObjectVersionsInput{Bucket: aws.String(bucket)})
		if out == nil {
			return
		}
		for _, v := range out.Versions {
			c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: v.Key, VersionId: v.VersionId, BypassGovernanceRetention: aws.Bool(true)})
		}
		for _, d := range out.DeleteMarkers {
			c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: d.Key, VersionId: d.VersionId})
		}
	}()

	until := time.Now().Add(time.Hour).UTC().Truncate(time.Second)
	if err := SetObjectRetention(ctx, c, opt, bucket, "locked.txt", ObjectLockState{Mode: "GOVERNANCE", RetainUntil: until.Format(time.RFC3339)}); err != nil {
		t.Errorf("보존 기간 설정: %v", err)
		return
	}
	if i := objInfo(); i.ObjectLockMode != "GOVERNANCE" || i.ObjectLockRetainUntil == "" {
		t.Errorf("보존 기간 조회: %q %q", i.ObjectLockMode, i.ObjectLockRetainUntil)
	}
	if err := SetObjectLegalHold(ctx, c, opt, bucket, "locked.txt", true); err != nil {
		t.Errorf("법적 보존 켜기: %v", err)
	} else if i := objInfo(); i.ObjectLockLegalHold != "ON" {
		t.Errorf("법적 보존 조회: %q", i.ObjectLockLegalHold)
	}
	// 우회 없이 보존 해제는 거부되어야 하고, 우회하면 풀린다
	err := SetObjectRetention(ctx, c, opt, bucket, "locked.txt", ObjectLockState{})
	t.Logf("우회 없이 GOVERNANCE 해제: %v", err)
	// AWS 문서의 해제 방법(빈 Retention + 우회 헤더). SeaweedFS는 InvalidRequest로 거부하므로 결과만 기록한다.
	if err := SetObjectRetention(ctx, c, opt, bucket, "locked.txt", ObjectLockState{BypassGovernance: true}); err != nil {
		t.Logf("우회 권한으로 보존 해제: %v", err)
	} else {
		t.Logf("우회 해제 후 모드: %q", objInfo().ObjectLockMode)
	}
	t.Log("객체 보존·법적 보존: 확인")
}

// 서버 액세스 로그·복제·인벤토리. 서버마다 지원 범위가 달라 결과를 기록하고, 저장되면 조회 결과를 확인한다.
func TestBucketLoggingReplicationInventory(t *testing.T) {
	c, bucket, opt := setup(t)
	ctx := context.Background()
	info := func() BucketInfo { return GetBucketInfo(ctx, c, opt, bucket, func(err error) error { return err }) }
	t.Logf("처음 상태: 로그 %+v, 복제 %+v, 인벤토리 %+v", info().Sections[SecLogging], info().Sections[SecReplication], info().Sections[SecInventory])

	// 서버 액세스 로그
	if err := PutBucketLogging(ctx, c, opt, bucket, BucketLogging{TargetBucket: bucket, TargetPrefix: "access-logs/"}); err != nil {
		t.Logf("로그 켜기 실패: %v", err)
	} else if got := info(); got.Logging.TargetBucket != bucket || got.Logging.TargetPrefix != "access-logs/" {
		t.Errorf("로그 조회: %+v %+v", got.Logging, got.Sections[SecLogging])
	} else if err := PutBucketLogging(ctx, c, opt, bucket, BucketLogging{}); err != nil || info().Logging.TargetBucket != "" {
		t.Errorf("로그 끄기: %v", err)
	} else {
		t.Log("서버 액세스 로그: OK")
	}

	// 복제 (원본·대상 모두 버전 관리 필요)
	dst := bucket + "-dst"
	if err := CreateBucket(ctx, c, dst, "us-east-1"); err != nil {
		t.Fatal(err)
	}
	defer c.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: aws.String(dst)})
	_ = SetVersioning(ctx, c, opt, bucket, true)
	_ = SetVersioning(ctx, c, opt, dst, true)
	repl := fmt.Sprintf(`{"Role": "arn:aws:iam::123456789012:role/replication", "Rules": [{"ID": "to-dst", "Status": "Enabled", "Filter": {"Prefix": "docs/"}, "Destination": {"Bucket": "arn:aws:s3:::%s"}}]}`, dst)
	if err := PutBucketConfig(ctx, c, opt, bucket, ConfigReplication, repl); err != nil {
		t.Logf("복제 저장 실패: %v", err)
	} else if got := info(); len(got.Replication) != 1 || got.Replication[0].Prefix != "docs/" {
		t.Errorf("복제 조회: %+v %+v", got.Replication, got.Sections[SecReplication])
	} else {
		text, _ := GetBucketConfig(ctx, c, opt, bucket, ConfigReplication)
		t.Logf("복제 편집용 JSON:\n%s", text)
		if err := PutBucketConfig(ctx, c, opt, bucket, ConfigReplication, ""); err != nil || len(info().Replication) != 0 {
			t.Errorf("복제 삭제: %v", err)
		} else {
			t.Log("복제: OK")
		}
	}

	// 인벤토리: 2개 저장 → 1개로 줄이면 빠진 ID가 지워져야 함
	inv := func(ids ...string) string {
		var parts []string
		for _, id := range ids {
			parts = append(parts, fmt.Sprintf(`{"Id": %q, "Destination": {"S3BucketDestination": {"Bucket": "arn:aws:s3:::%s", "Format": "CSV"}}}`, id, dst))
		}
		return `{"InventoryConfigurations": [` + strings.Join(parts, ",") + `]}`
	}
	if err := PutBucketConfig(ctx, c, opt, bucket, ConfigInventory, inv("daily-a", "daily-b")); err != nil {
		t.Logf("인벤토리 저장 실패: %v", err)
	} else if got := info(); len(got.Inventory) != 2 || !got.Inventory[0].Enabled || got.Inventory[0].Frequency != "Daily" {
		t.Errorf("인벤토리 조회: %+v %+v", got.Inventory, got.Sections[SecInventory])
	} else if err := PutBucketConfig(ctx, c, opt, bucket, ConfigInventory, inv("daily-b")); err != nil || len(info().Inventory) != 1 {
		t.Errorf("인벤토리 줄이기: %v %+v", err, info().Inventory)
	} else if err := PutBucketConfig(ctx, c, opt, bucket, ConfigInventory, ""); err != nil || len(info().Inventory) != 0 {
		t.Errorf("인벤토리 모두 삭제: %v", err)
	} else {
		t.Log("인벤토리: OK")
	}

	// 서버에 보내기 전에 막아야 하는 값
	if err := PutBucketConfig(ctx, c, opt, bucket, ConfigInventory, inv("x", "x")); err == nil {
		t.Error("중복 Id가 허용됨")
	}
	if err := PutBucketConfig(ctx, c, opt, bucket, ConfigReplication, `{"Rules": [{"Status": "Enabled"}]}`); err == nil {
		t.Error("대상 없는 복제 규칙이 허용됨")
	}
}
