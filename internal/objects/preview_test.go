package objects

import (
	"bytes"
	"context"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// previewServer는 경로별 내용을 Range·HEAD를 지원해 돌려주고, 보낸 본문 바이트 수를 센다.
type previewServer struct {
	files map[string]string
	sent  atomic.Int64
}

type countingWriter struct {
	http.ResponseWriter
	n *atomic.Int64
}

func (w countingWriter) Write(p []byte) (int, error) {
	w.n.Add(int64(len(p)))
	return w.ResponseWriter.Write(p)
}

func (s *previewServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, ok := s.files[r.URL.Path]
	if !ok {
		w.WriteHeader(http.StatusNotFound)
		w.Write([]byte(`<Error><Code>NoSuchKey</Code></Error>`))
		return
	}
	if strings.HasSuffix(r.URL.Path, ".png") {
		w.Header().Set("Content-Type", "image/png")
	}
	if body == "" && r.Header.Get("Range") != "" { // S3는 빈 객체의 Range 요청에 416을 준다
		w.Header().Set("Content-Type", "application/xml")
		w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
		w.Write([]byte(`<Error><Code>InvalidRange</Code></Error>`))
		return
	}
	http.ServeContent(countingWriter{w, &s.sent}, r, "", time.Time{}, strings.NewReader(body))
}

func TestGetPreview(t *testing.T) {
	long := strings.Repeat("가나다라", 1000) // 12,000바이트
	srv := &previewServer{files: map[string]string{
		"/b/a.txt":     long,
		"/b/small.txt": "hello",
		"/b/empty.txt": "",
		"/b/img.png":   strings.Repeat("x", 3000),
	}}
	c := fakeClient(t, srv)
	ctx := context.Background()
	opt := func(*s3.Options) {}

	// 텍스트: 앞부분만 받음
	p, err := GetPreview(ctx, c, opt, "b", "a.txt", 1000, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Data) != 1000 || !p.Truncated || p.Size != int64(len(long)) || !bytes.Equal(p.Data, []byte(long[:1000])) {
		t.Fatalf("앞부분: len=%d truncated=%v size=%d", len(p.Data), p.Truncated, p.Size)
	}
	if got := srv.sent.Load(); got > 1000 {
		t.Fatalf("Range를 무시하고 %d바이트를 받음", got)
	}

	// 작은 파일: 전체, 잘림 없음
	p, err = GetPreview(ctx, c, opt, "b", "small.txt", 1000, false)
	if err != nil || string(p.Data) != "hello" || p.Truncated || p.Size != 5 {
		t.Fatalf("작은 파일: %+v %v", p, err)
	}

	// 빈 파일: 416도 빈 내용으로
	p, err = GetPreview(ctx, c, opt, "b", "empty.txt", 1000, false)
	if err != nil || len(p.Data) != 0 || p.Truncated {
		t.Fatalf("빈 파일: %+v %v", p, err)
	}

	// 이미지: 한도를 넘으면 내용을 받지 않음
	srv.sent.Store(0)
	p, err = GetPreview(ctx, c, opt, "b", "img.png", 2000, true)
	if err != nil || !p.TooLarge || p.Data != nil || p.Size != 3000 || p.ContentType != "image/png" {
		t.Fatalf("큰 이미지: %+v %v", p, err)
	}
	if got := srv.sent.Load(); got != 0 {
		t.Fatalf("한도를 넘는 이미지인데 %d바이트를 받음", got)
	}

	// 이미지: 한도 안이면 전체
	p, err = GetPreview(ctx, c, opt, "b", "img.png", 5000, true)
	if err != nil || len(p.Data) != 3000 || p.Truncated || p.TooLarge {
		t.Fatalf("이미지: len=%d %+v %v", len(p.Data), p.Truncated, err)
	}

	// 없는 객체
	if _, err := GetPreview(ctx, c, opt, "b", "none.txt", 1000, false); err == nil {
		t.Fatal("없는 객체인데 오류가 없음")
	}
}
