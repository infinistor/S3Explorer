package transfer

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	"s3-explorer/internal/settings"
)

// 대용량 단일 파일 왕복 테스트. 시간이 오래 걸리므로 S3E_LARGE_FILE이 있을 때만 실행한다.
//
//	S3E_TEST_ENDPOINT=http://localhost:8334 S3E_LARGE_FILE=D:\big10g.bin go test -run TestLargeFile -timeout 2h ./internal/transfer/
func TestLargeFile(t *testing.T) {
	src := os.Getenv("S3E_LARGE_FILE")
	if src == "" {
		t.Skip("S3E_LARGE_FILE이 없어 대용량 테스트를 건너뜀")
	}
	e := newEnv(t)
	cfg := settings.Default() // 실제 기본 설정(파트 16MiB, 파트 병렬 4)으로 측정
	e.cfg.Store(&cfg)

	info, err := os.Stat(src)
	if err != nil {
		t.Fatal(err)
	}
	wantHash := fileSHA256(t, src)

	start := time.Now()
	id, err := e.m.StartUpload(UploadRequest{ProfileID: "p", Bucket: e.bucket, Paths: []string{src}, Conflict: settings.ConflictOverwrite})
	if err != nil {
		t.Fatal(err)
	}
	b := e.waitLong(id)
	upDur := time.Since(start)
	if b.State != StateCompleted {
		t.Fatalf("업로드 실패: %+v", b)
	}
	head, err := e.client.HeadObject(context.Background(), &s3.HeadObjectInput{Bucket: aws.String(e.bucket), Key: aws.String(filepath.Base(src))})
	if err != nil {
		t.Fatal(err)
	}
	if aws.ToInt64(head.ContentLength) != info.Size() {
		t.Fatalf("업로드 크기 %d != %d", aws.ToInt64(head.ContentLength), info.Size())
	}
	t.Logf("업로드 %.2f GiB: %s (%.0f MiB/s), ETag %s", gib(info.Size()), upDur.Round(time.Second), mibps(info.Size(), upDur), aws.ToString(head.ETag))

	dst := t.TempDir()
	start = time.Now()
	id, err = e.m.StartDownload(DownloadRequest{ProfileID: "p", Bucket: e.bucket, Keys: []string{filepath.Base(src)}, DestDir: dst, Conflict: settings.ConflictOverwrite})
	if err != nil {
		t.Fatal(err)
	}
	b = e.waitLong(id)
	dlDur := time.Since(start)
	if b.State != StateCompleted {
		t.Fatalf("다운로드 실패: %+v", b)
	}
	t.Logf("다운로드: %s (%.0f MiB/s)", dlDur.Round(time.Second), mibps(info.Size(), dlDur))

	if got := fileSHA256(t, filepath.Join(dst, filepath.Base(src))); got != wantHash {
		t.Fatalf("SHA-256 불일치\n src %s\n dst %s", wantHash, got)
	}
	t.Logf("SHA-256 일치: %s", wantHash)
}

func (e *env) waitLong(id string) Batch {
	e.t.Helper()
	deadline := time.Now().Add(2 * time.Hour)
	lastLog := time.Now()
	for time.Now().Before(deadline) {
		for _, b := range e.m.Snapshot().Batches {
			if b.ID != id {
				continue
			}
			if !isActive(b.State) {
				return b
			}
			if time.Since(lastLog) > 30*time.Second {
				e.t.Logf("  진행 %.1f%% (%.0f MiB/s)", float64(b.DoneBytes)*100/float64(max(b.TotalBytes, 1)), b.BytesPerSec/(1<<20))
				lastLog = time.Now()
			}
		}
		time.Sleep(200 * time.Millisecond)
	}
	e.t.Fatalf("batch %s 가 끝나지 않음", id)
	return Batch{}
}

func fileSHA256(t *testing.T, p string) string {
	t.Helper()
	f, err := os.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(h.Sum(nil))
}

func gib(n int64) float64 { return float64(n) / (1 << 30) }

func mibps(n int64, d time.Duration) float64 { return float64(n) / (1 << 20) / d.Seconds() }
