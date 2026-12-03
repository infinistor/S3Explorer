package transfer

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	"s3-explorer/internal/settings"
)

// memS3는 연결 사이 복사 테스트용 메모리 S3 서버다(path-style, 인증 검사 없음).
// 목록·HEAD·Range GET(If-Match)·PUT·DELETE·멀티파트를 지원한다.
type memS3 struct {
	mu      sync.Mutex
	objs    map[string]*memObj // "bucket/key"
	uploads map[string]map[int][]byte
	upHdr   map[string]http.Header
	nextID  int
	ranged  atomic.Int64 // Range 요청 수
	copies  atomic.Int64 // CopyObject 요청 수 (연결 사이에는 0이어야 함)
}

type memObj struct {
	data []byte
	hdr  http.Header // Content-Type·Cache-Control·x-amz-meta-*
}

func newMemS3() *memS3 {
	return &memS3{objs: map[string]*memObj{}, uploads: map[string]map[int][]byte{}, upHdr: map[string]http.Header{}}
}

func etagOf(b []byte) string { s := md5.Sum(b); return `"` + hex.EncodeToString(s[:]) + `"` }

var keptHeaders = []string{"Content-Type", "Cache-Control", "Content-Disposition", "Content-Encoding", "Content-Language"}

func (f *memS3) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	q := r.URL.Query()
	path := strings.TrimPrefix(r.URL.Path, "/")
	bucket, key, _ := strings.Cut(path, "/")
	fail := func(status int, code string) {
		w.Header().Set("Content-Type", "application/xml")
		w.WriteHeader(status)
		fmt.Fprintf(w, `<Error><Code>%s</Code></Error>`, code)
	}

	switch {
	case key == "" && r.Method == http.MethodGet: // ListObjectsV2
		prefix := q.Get("prefix")
		var keys []string
		for k := range f.objs {
			if b, kk, _ := strings.Cut(k, "/"); b == bucket && strings.HasPrefix(kk, prefix) {
				keys = append(keys, kk)
			}
		}
		sort.Strings(keys)
		var sb strings.Builder
		for _, k := range keys {
			fmt.Fprintf(&sb, `<Contents><Key>%s</Key><Size>%d</Size><ETag>%s</ETag></Contents>`, k, len(f.objs[bucket+"/"+k].data), etagOf(f.objs[bucket+"/"+k].data))
		}
		fmt.Fprintf(w, `<ListBucketResult><Name>%s</Name><KeyCount>%d</KeyCount><IsTruncated>false</IsTruncated>%s</ListBucketResult>`, bucket, len(keys), sb.String())

	case r.Method == http.MethodPost && q.Has("uploads"):
		f.nextID++
		id := strconv.Itoa(f.nextID)
		f.uploads[id] = map[int][]byte{}
		f.upHdr[id] = keepHdr(r.Header)
		fmt.Fprintf(w, `<InitiateMultipartUploadResult><Bucket>%s</Bucket><Key>%s</Key><UploadId>%s</UploadId></InitiateMultipartUploadResult>`, bucket, key, id)

	case r.Method == http.MethodPut && q.Has("uploadId"):
		parts := f.uploads[q.Get("uploadId")]
		if parts == nil {
			fail(404, "NoSuchUpload")
			return
		}
		n, _ := strconv.Atoi(q.Get("partNumber"))
		parts[n] = body
		w.Header().Set("ETag", etagOf(body))

	case r.Method == http.MethodPost && q.Has("uploadId"):
		id := q.Get("uploadId")
		parts := f.uploads[id]
		var nums []int
		for n := range parts {
			nums = append(nums, n)
		}
		sort.Ints(nums)
		var all []byte
		for _, n := range nums {
			all = append(all, parts[n]...)
		}
		f.objs[path] = &memObj{data: all, hdr: f.upHdr[id]}
		delete(f.uploads, id)
		delete(f.upHdr, id)
		fmt.Fprintf(w, `<CompleteMultipartUploadResult><Key>%s</Key><ETag>"x-%d"</ETag></CompleteMultipartUploadResult>`, key, len(nums))

	case r.Method == http.MethodDelete && q.Has("uploadId"):
		delete(f.uploads, q.Get("uploadId"))
		delete(f.upHdr, q.Get("uploadId"))
		w.WriteHeader(http.StatusNoContent)

	case r.Method == http.MethodPut:
		if r.Header.Get("X-Amz-Copy-Source") != "" {
			f.copies.Add(1)
			fail(501, "NotImplemented")
			return
		}
		f.objs[path] = &memObj{data: body, hdr: keepHdr(r.Header)}
		w.Header().Set("ETag", etagOf(body))

	case r.Method == http.MethodDelete:
		delete(f.objs, path)
		w.WriteHeader(http.StatusNoContent)

	case r.Method == http.MethodHead || r.Method == http.MethodGet:
		o := f.objs[path]
		if o == nil {
			if r.Method == http.MethodHead {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			fail(404, "NoSuchKey")
			return
		}
		for k, v := range o.hdr {
			w.Header()[k] = v
		}
		w.Header().Set("ETag", etagOf(o.data))
		if m := r.Header.Get("If-Match"); m != "" && m != etagOf(o.data) {
			fail(412, "PreconditionFailed")
			return
		}
		data := o.data
		if rg := r.Header.Get("Range"); rg != "" && r.Method == http.MethodGet {
			f.ranged.Add(1)
			var a, b int
			fmt.Sscanf(rg, "bytes=%d-%d", &a, &b)
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", a, b, len(data)))
			w.Header().Set("Content-Length", strconv.Itoa(b-a+1))
			w.WriteHeader(http.StatusPartialContent)
			w.Write(data[a : b+1])
			return
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(data)))
		if r.Method == http.MethodGet {
			w.Write(data)
		}
	default:
		fail(501, "NotImplemented")
	}
}

// keepHdr는 객체와 함께 저장할 헤더(콘텐츠 헤더·사용자 메타데이터)만 고른다.
func keepHdr(h http.Header) http.Header {
	out := http.Header{}
	for _, k := range keptHeaders {
		if v := h.Get(k); v != "" {
			out.Set(k, v)
		}
	}
	for k, v := range h {
		if strings.HasPrefix(strings.ToLower(k), "x-amz-meta-") {
			out[k] = v
		}
	}
	return out
}

func (f *memS3) put(path string, data []byte, hdr http.Header) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if hdr == nil {
		hdr = http.Header{}
	}
	f.objs[path] = &memObj{data: data, hdr: hdr}
}

func (f *memS3) get(path string) *memObj {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.objs[path]
}

func memClient(t *testing.T, h http.Handler) *s3.Client {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return s3.New(s3.Options{
		Region: "us-east-1", BaseEndpoint: aws.String(srv.URL), UsePathStyle: true,
		Credentials:                credentials.NewStaticCredentialsProvider("AK", "SK", ""),
		RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
		ResponseChecksumValidation: aws.ResponseChecksumValidationWhenRequired,
	})
}

// crossEnv는 연결 두 개(A·B)를 가진 전송 관리자다.
func crossEnv(t *testing.T) (*Manager, *memS3, *memS3) {
	a, b := newMemS3(), newMemS3()
	ca, cb := memClient(t, a), memClient(t, b)
	cfg := settings.Settings{FileConcurrency: 3, PartConcurrency: 3, PartSizeMiB: 5}
	cfg.Normalize()
	m := NewManager(func(_ context.Context, profileID, _ string) (*s3.Client, func(*s3.Options), error) {
		if profileID == "B" {
			return cb, func(*s3.Options) {}, nil
		}
		return ca, func(*s3.Options) {}, nil
	}, func() settings.Settings { return cfg }, nil)
	t.Cleanup(m.Close)
	return m, a, b
}

func waitBatch(t *testing.T, m *Manager, id string) Batch {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		for _, b := range m.Snapshot().Batches {
			if b.ID == id && !isActive(b.State) {
				return b
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("전송이 끝나지 않음")
	return Batch{}
}

func pattern(n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = byte(i*7 + i/1000)
	}
	return b
}

func TestCrossProfileCopy(t *testing.T) {
	m, a, b := crossEnv(t)
	big := pattern(12<<20 + 123) // 파트 5MiB → 3개
	a.put("src/docs/big.bin", big, nil)
	a.put("src/docs/a.txt", []byte("hello"), http.Header{
		"Content-Type": {"text/plain; charset=utf-8"}, "Cache-Control": {"max-age=60"}, "X-Amz-Meta-Owner": {"kim"},
	})
	a.put("src/docs/empty/", nil, nil) // 폴더 표시
	a.put("src/docs/zero.txt", []byte{}, nil)
	a.put("src/other.txt", []byte("other"), nil)

	id, err := m.StartCopy(CopyRequest{
		ProfileID: "A", SrcBucket: "src", SrcBase: "", Keys: []string{"docs/", "other.txt"},
		DstProfileID: "B", DstBucket: "dst", DstPrefix: "backup/", Conflict: settings.ConflictOverwrite,
	})
	if err != nil {
		t.Fatal(err)
	}
	res := waitBatch(t, m, id)
	if res.State != StateCompleted || res.Completed != 5 || res.DstProfileID != "B" {
		f, _ := m.Failures(id)
		t.Fatalf("결과: %+v / 실패 %+v", res, f)
	}
	if res.DoneBytes != int64(len(big)+5+5) {
		t.Errorf("진행 바이트 = %d", res.DoneBytes)
	}
	if o := b.get("dst/backup/docs/big.bin"); o == nil || !bytes.Equal(o.data, big) {
		t.Fatal("큰 파일 내용이 다름")
	}
	o := b.get("dst/backup/docs/a.txt")
	if o == nil || string(o.data) != "hello" || o.hdr.Get("Content-Type") != "text/plain; charset=utf-8" ||
		o.hdr.Get("Cache-Control") != "max-age=60" || o.hdr.Get("X-Amz-Meta-Owner") != "kim" {
		t.Fatalf("작은 파일·메타데이터: %+v", o)
	}
	if b.get("dst/backup/docs/empty/") == nil || b.get("dst/backup/docs/zero.txt") == nil || b.get("dst/backup/other.txt") == nil {
		t.Fatal("폴더 표시·빈 파일·단일 파일이 없음")
	}
	if a.get("src/other.txt") == nil {
		t.Fatal("복사인데 원본이 지워짐")
	}
	if a.copies.Load()+b.copies.Load() != 0 {
		t.Fatal("연결 사이 복사에 CopyObject를 씀")
	}
	if n := a.ranged.Load(); n < 3 {
		t.Fatalf("큰 파일을 구간으로 나눠 받지 않음 (Range %d회)", n)
	}

	// 건너뛰기: 이미 있으면 그대로
	b.put("dst/backup/other.txt", []byte("keep"), nil)
	id, _ = m.StartCopy(CopyRequest{ProfileID: "A", SrcBucket: "src", Keys: []string{"other.txt"},
		DstProfileID: "B", DstBucket: "dst", DstPrefix: "backup/", Conflict: settings.ConflictSkip})
	if res := waitBatch(t, m, id); res.Skipped != 1 || string(b.get("dst/backup/other.txt").data) != "keep" {
		t.Fatalf("건너뛰기: %+v", res)
	}

	// 같은 버킷·같은 키라도 연결이 다르면 허용
	id, err = m.StartCopy(CopyRequest{ProfileID: "A", SrcBucket: "src", Keys: []string{"other.txt"},
		DstProfileID: "B", DstBucket: "src", DstPrefix: "", Conflict: settings.ConflictOverwrite})
	if err != nil {
		t.Fatalf("다른 연결의 같은 이름 버킷으로 복사 거부: %v", err)
	}
	waitBatch(t, m, id)
	if b.get("src/other.txt") == nil {
		t.Fatal("다른 연결의 같은 위치로 복사되지 않음")
	}

	// 이동: 원본 삭제
	id, _ = m.StartCopy(CopyRequest{ProfileID: "A", SrcBucket: "src", SrcBase: "docs/", Keys: []string{"docs/a.txt"},
		DstProfileID: "B", DstBucket: "dst", DstPrefix: "moved/", Move: true, Conflict: settings.ConflictOverwrite})
	if res := waitBatch(t, m, id); res.State != StateCompleted {
		t.Fatalf("이동: %+v", res)
	}
	if a.get("src/docs/a.txt") != nil || b.get("dst/moved/a.txt") == nil {
		t.Fatal("이동 후 원본이 남았거나 대상이 없음")
	}
}

// 복사 도중 원본이 바뀌면(If-Match 실패) 섞인 내용을 올리지 않고 실패하고, 멀티파트는 정리한다.
func TestCrossProfileCopySourceChanged(t *testing.T) {
	m, a, b := crossEnv(t)
	a.put("src/big.bin", pattern(11<<20), nil)
	var once sync.Once
	// 첫 Range 요청이 오면 원본을 바꾼다
	orig := a.ServeHTTP
	srv := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Range") != "" {
			once.Do(func() { a.put("src/big.bin", pattern(11<<20+1), nil) })
		}
		orig(w, r)
	})
	cb := memClient(t, b)
	ca := memClient(t, srv)
	m.resolve = func(_ context.Context, profileID, _ string) (*s3.Client, func(*s3.Options), error) {
		if profileID == "B" {
			return cb, func(*s3.Options) {}, nil
		}
		return ca, func(*s3.Options) {}, nil
	}
	id, _ := m.StartCopy(CopyRequest{ProfileID: "A", SrcBucket: "src", Keys: []string{"big.bin"},
		DstProfileID: "B", DstBucket: "dst", Conflict: settings.ConflictOverwrite})
	if res := waitBatch(t, m, id); res.State != StateFailed {
		t.Fatalf("원본이 바뀌었는데 성공함: %+v", res)
	}
	if b.get("dst/big.bin") != nil {
		t.Fatal("섞인 내용이 저장됨")
	}
	b.mu.Lock()
	left := len(b.uploads)
	b.mu.Unlock()
	if left != 0 {
		t.Fatalf("미완료 멀티파트가 남음: %d", left)
	}
}

func TestMemBudget(t *testing.T) {
	mb := newMemBudget(10)
	ctx := context.Background()
	if err := mb.acquire(ctx, 6); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		_ = mb.acquire(ctx, 6) // 4만 남아 기다림
		close(done)
	}()
	select {
	case <-done:
		t.Fatal("한도를 넘었는데 바로 잡음")
	case <-time.After(100 * time.Millisecond):
	}
	mb.release(6)
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("풀린 뒤에도 기다림")
	}
	// 취소되면 일부 잡은 토큰을 돌려준다
	cctx, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	if err := mb.acquire(cctx, 6); err == nil {
		t.Fatal("취소됐는데 성공")
	}
	mb.release(6)
	if err := mb.acquire(ctx, 10); err != nil {
		t.Fatal("토큰이 새어 나감")
	}
	// 한도보다 큰 요청은 한도만큼만 잡는다
	mb.release(10)
	if err := mb.acquire(ctx, 50); err != nil {
		t.Fatal(err)
	}
}
