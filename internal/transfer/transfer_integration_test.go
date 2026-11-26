package transfer

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	"s3-explorer/internal/profile"
	"s3-explorer/internal/s3client"
	"s3-explorer/internal/settings"
)

// S3 호환 서버가 필요하다. 접속 정보는 testTarget 참고.
type env struct {
	t       *testing.T
	client  *s3.Client
	bucket  string
	m       *Manager
	failRes atomic.Bool // true면 resolver가 오류를 반환 (재시도 테스트용)
	cfg     atomic.Pointer[settings.Settings]
}

func newEnv(t *testing.T) *env {
	t.Helper()
	endpoint, ak, sk := testTarget(t)
	p := profile.Profile{Name: "it", Kind: profile.KindCompatible, Endpoint: endpoint, PathStyle: true, AccessKeyID: ak}
	p.Normalize()
	c, err := s3client.New(context.Background(), p, sk)
	if err != nil {
		t.Fatal(err)
	}
	e := &env{t: t, client: c, bucket: fmt.Sprintf("it-transfer-%d", time.Now().UnixNano())}
	if _, err := c.CreateBucket(context.Background(), &s3.CreateBucketInput{Bucket: aws.String(e.bucket)}); err != nil {
		t.Fatal(err)
	}
	cfg := settings.Settings{FileConcurrency: 2, PartConcurrency: 2, PartSizeMiB: 5}
	cfg.Normalize()
	e.cfg.Store(&cfg)
	e.m = NewManager(func(ctx context.Context, _, _ string) (*s3.Client, func(*s3.Options), error) {
		if e.failRes.Load() {
			return nil, nil, errors.New("일부러 낸 오류")
		}
		return c, func(*s3.Options) {}, nil
	}, func() settings.Settings { return *e.cfg.Load() }, nil)
	t.Cleanup(func() {
		e.m.Close()
		e.emptyBucket()
		c.DeleteBucket(context.Background(), &s3.DeleteBucketInput{Bucket: aws.String(e.bucket)})
	})
	return e
}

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

func (e *env) emptyBucket() {
	ctx := context.Background()
	p := s3.NewListObjectsV2Paginator(e.client, &s3.ListObjectsV2Input{Bucket: aws.String(e.bucket)})
	for p.HasMorePages() {
		page, err := p.NextPage(ctx)
		if err != nil {
			return
		}
		for _, o := range page.Contents {
			e.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(e.bucket), Key: o.Key})
		}
	}
	ups, _ := e.client.ListMultipartUploads(ctx, &s3.ListMultipartUploadsInput{Bucket: aws.String(e.bucket)})
	if ups != nil {
		for _, u := range ups.Uploads {
			e.client.AbortMultipartUpload(ctx, &s3.AbortMultipartUploadInput{Bucket: aws.String(e.bucket), Key: u.Key, UploadId: u.UploadId})
		}
	}
}

// wait는 Batch가 끝날 때까지 기다려 최종 요약을 반환한다.
func (e *env) wait(id string) Batch {
	e.t.Helper()
	deadline := time.Now().Add(2 * time.Minute)
	for time.Now().Before(deadline) {
		for _, b := range e.m.Snapshot().Batches {
			if b.ID == id && !isActive(b.State) {
				return b
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	e.t.Fatalf("batch %s 가 끝나지 않음", id)
	return Batch{}
}

// waitFor는 cond가 참이 될 때까지 Batch 상태를 확인한다.
func (e *env) waitFor(id string, cond func(Batch) bool) Batch {
	e.t.Helper()
	deadline := time.Now().Add(time.Minute)
	for time.Now().Before(deadline) {
		for _, b := range e.m.Snapshot().Batches {
			if b.ID == id && cond(b) {
				return b
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	e.t.Fatalf("batch %s 조건 시간 초과", id)
	return Batch{}
}

func (e *env) keys(prefix string) map[string]int64 {
	out := map[string]int64{}
	p := s3.NewListObjectsV2Paginator(e.client, &s3.ListObjectsV2Input{Bucket: aws.String(e.bucket), Prefix: aws.String(prefix)})
	for p.HasMorePages() {
		page, err := p.NextPage(context.Background())
		if err != nil {
			e.t.Fatal(err)
		}
		for _, o := range page.Contents {
			out[aws.ToString(o.Key)] = aws.ToInt64(o.Size)
		}
	}
	return out
}

func randomBytes(t *testing.T, n int) []byte {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return b
}

func writeFile(t *testing.T, p string, data []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, data, 0o644); err != nil {
		t.Fatal(err)
	}
}

func sortedKeys(m map[string]int64) string {
	ks := make([]string, 0, len(m))
	for k, v := range m {
		ks = append(ks, fmt.Sprintf("%s=%d", k, v))
	}
	sort.Strings(ks)
	return strings.Join(ks, ", ")
}

func TestUploadDownloadRoundTrip(t *testing.T) {
	e := newEnv(t)
	src := t.TempDir()
	big := randomBytes(t, 12<<20+123) // 5MiB 파트 → 멀티파트 3개
	small := []byte("hello")
	writeFile(t, filepath.Join(src, "root", "a.txt"), small)
	writeFile(t, filepath.Join(src, "root", "sub", "big.bin"), big)
	writeFile(t, filepath.Join(src, "root", "한글 이름.txt"), []byte("한글"))
	if err := os.MkdirAll(filepath.Join(src, "root", "empty"), 0o755); err != nil {
		t.Fatal(err)
	}
	single := filepath.Join(src, "single.dat")
	writeFile(t, single, []byte("single"))

	id, err := e.m.StartUpload(UploadRequest{ProfileID: "p", Bucket: e.bucket, Prefix: "up/",
		Paths: []string{filepath.Join(src, "root"), single}, Conflict: settings.ConflictOverwrite})
	if err != nil {
		t.Fatal(err)
	}
	b := e.wait(id)
	if b.State != StateCompleted || b.Total != 5 || b.Completed != 5 || b.DoneBytes != b.TotalBytes {
		t.Fatalf("업로드 결과: %+v", b)
	}
	got := sortedKeys(e.keys("up/"))
	want := fmt.Sprintf("up/root/a.txt=5, up/root/empty/=0, up/root/sub/big.bin=%d, up/root/한글 이름.txt=6, up/single.dat=6", len(big))
	if got != want {
		t.Fatalf("업로드 키\n got: %s\nwant: %s", got, want)
	}
	if ups, _ := e.client.ListMultipartUploads(context.Background(), &s3.ListMultipartUploadsInput{Bucket: aws.String(e.bucket)}); len(ups.Uploads) != 0 {
		t.Errorf("완료 후 미완료 멀티파트가 남음: %d", len(ups.Uploads))
	}

	// 폴더 다운로드: 현재 위치가 "up/"이고 root/ 폴더를 받는다
	dst := t.TempDir()
	id, err = e.m.StartDownload(DownloadRequest{ProfileID: "p", Bucket: e.bucket, BasePrefix: "up/",
		Keys: []string{"up/root/", "up/single.dat"}, DestDir: dst, Conflict: settings.ConflictOverwrite})
	if err != nil {
		t.Fatal(err)
	}
	b = e.wait(id)
	if b.State != StateCompleted || b.Completed != 5 {
		t.Fatalf("다운로드 결과: %+v", b)
	}
	for rel, want := range map[string][]byte{
		"root/a.txt": small, "root/sub/big.bin": big, "root/한글 이름.txt": []byte("한글"), "single.dat": []byte("single"),
	} {
		data, err := os.ReadFile(filepath.Join(dst, filepath.FromSlash(rel)))
		if err != nil || !bytes.Equal(data, want) {
			t.Errorf("%s 내용 불일치 (err=%v, len=%d)", rel, err, len(data))
		}
	}
	if fi, err := os.Stat(filepath.Join(dst, "root", "empty")); err != nil || !fi.IsDir() {
		t.Errorf("빈 폴더가 만들어지지 않음: %v", err)
	}
	if leftovers, _ := filepath.Glob(filepath.Join(dst, "root", "sub", "*"+partialSuffix)); len(leftovers) > 0 {
		t.Errorf("임시 파일이 남음: %v", leftovers)
	}

	// 충돌: 건너뛰기 / 이름 바꾸기 (업로드)
	id, _ = e.m.StartUpload(UploadRequest{ProfileID: "p", Bucket: e.bucket, Prefix: "up/", Paths: []string{single}, Conflict: settings.ConflictSkip})
	if b := e.wait(id); b.Skipped != 1 || b.Completed != 0 {
		t.Errorf("업로드 건너뛰기: %+v", b)
	}
	id, _ = e.m.StartUpload(UploadRequest{ProfileID: "p", Bucket: e.bucket, Prefix: "up/", Paths: []string{single}, Conflict: settings.ConflictRename})
	if b := e.wait(id); b.Completed != 1 {
		t.Errorf("업로드 이름 바꾸기: %+v", b)
	}
	if _, ok := e.keys("up/")["up/single (1).dat"]; !ok {
		t.Errorf("이름 바꾼 키가 없음: %s", sortedKeys(e.keys("up/")))
	}

	// 충돌: 다운로드 이름 바꾸기
	id, _ = e.m.StartDownload(DownloadRequest{ProfileID: "p", Bucket: e.bucket, BasePrefix: "up/", Keys: []string{"up/single.dat"}, DestDir: dst, Conflict: settings.ConflictRename})
	if b := e.wait(id); b.Completed != 1 {
		t.Errorf("다운로드 이름 바꾸기: %+v", b)
	}
	if _, err := os.Stat(filepath.Join(dst, "single (1).dat")); err != nil {
		t.Errorf("이름 바꾼 파일이 없음: %v", err)
	}
	id, _ = e.m.StartDownload(DownloadRequest{ProfileID: "p", Bucket: e.bucket, BasePrefix: "up/", Keys: []string{"up/single.dat"}, DestDir: dst, Conflict: settings.ConflictSkip})
	if b := e.wait(id); b.Skipped != 1 {
		t.Errorf("다운로드 건너뛰기: %+v", b)
	}
}

func TestCancelCleansUp(t *testing.T) {
	e := newEnv(t)
	cfg := settings.Settings{FileConcurrency: 1, PartConcurrency: 1, PartSizeMiB: 5}
	cfg.Normalize()
	e.cfg.Store(&cfg)

	src := t.TempDir()
	big := filepath.Join(src, "big.bin")
	writeFile(t, big, randomBytes(t, 60<<20))

	// 업로드 중 취소 → 미완료 멀티파트가 남지 않아야 함
	id, _ := e.m.StartUpload(UploadRequest{ProfileID: "p", Bucket: e.bucket, Paths: []string{big}, Conflict: settings.ConflictOverwrite})
	e.waitFor(id, func(b Batch) bool { return b.DoneBytes > 0 })
	if err := e.m.Cancel(id); err != nil {
		t.Fatal(err)
	}
	if b := e.wait(id); b.State != StateCanceled {
		t.Fatalf("업로드 취소 상태: %+v", b)
	}
	ups, err := e.client.ListMultipartUploads(context.Background(), &s3.ListMultipartUploadsInput{Bucket: aws.String(e.bucket)})
	if err != nil {
		t.Fatal(err)
	}
	if len(ups.Uploads) != 0 {
		t.Errorf("취소 후 미완료 멀티파트가 남음: %d", len(ups.Uploads))
	}
	if _, ok := e.keys("")["big.bin"]; ok {
		t.Error("취소한 객체가 생성됨")
	}

	// 다시 올린 뒤 다운로드 중 취소 → 임시 파일·최종 파일이 남지 않아야 함
	id, _ = e.m.StartUpload(UploadRequest{ProfileID: "p", Bucket: e.bucket, Paths: []string{big}, Conflict: settings.ConflictOverwrite})
	if b := e.wait(id); b.State != StateCompleted {
		t.Fatalf("재업로드: %+v", b)
	}
	dst := t.TempDir()
	id, _ = e.m.StartDownload(DownloadRequest{ProfileID: "p", Bucket: e.bucket, Keys: []string{"big.bin"}, DestDir: dst, Conflict: settings.ConflictOverwrite})
	e.waitFor(id, func(b Batch) bool { return b.DoneBytes > 0 })
	e.m.Cancel(id)
	if b := e.wait(id); b.State != StateCanceled {
		t.Fatalf("다운로드 취소 상태: %+v", b)
	}
	entries, _ := os.ReadDir(dst)
	if len(entries) != 0 {
		t.Errorf("취소 후 로컬 파일이 남음: %v", entries)
	}
}

func TestRetryFailed(t *testing.T) {
	e := newEnv(t)
	src := t.TempDir()
	writeFile(t, filepath.Join(src, "x", "1.txt"), []byte("1"))
	writeFile(t, filepath.Join(src, "x", "2.txt"), []byte("22"))

	e.failRes.Store(true)
	id, _ := e.m.StartUpload(UploadRequest{ProfileID: "p", Bucket: e.bucket, Paths: []string{filepath.Join(src, "x")}, Conflict: settings.ConflictOverwrite})
	b := e.wait(id)
	if b.State != StateFailed || b.Failed != 2 {
		t.Fatalf("실패해야 함: %+v", b)
	}
	fails, _ := e.m.Failures(id)
	if len(fails) != 2 || !strings.Contains(fails[0].Error, "일부러") {
		t.Fatalf("실패 목록: %+v", fails)
	}

	e.failRes.Store(false)
	if err := e.m.RetryFailed(id); err != nil {
		t.Fatal(err)
	}
	b = e.wait(id)
	if b.State != StateCompleted || b.Completed != 2 || b.Failed != 0 {
		t.Fatalf("재시도 결과: %+v", b)
	}
	if got := sortedKeys(e.keys("x/")); got != "x/1.txt=1, x/2.txt=2" {
		t.Errorf("키: %s", got)
	}
}
