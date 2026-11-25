package reqlog

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go/middleware"
)

func TestMiddlewareRecordsRequests(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Amz-Request-Id", "REQ123")
		if r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/missing.txt") {
			w.Header().Set("Content-Type", "application/xml")
			w.WriteHeader(http.StatusNotFound)
			w.Write([]byte(`<?xml version="1.0"?><Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>`))
			return
		}
		w.Header().Set("Content-Type", "application/xml")
		w.Write([]byte(`<?xml version="1.0"?><ListAllMyBucketsResult><Buckets><Bucket><Name>b1</Name></Bucket></Buckets></ListAllMyBucketsResult>`))
	}))
	defer srv.Close()

	log := New()
	c := s3.New(s3.Options{
		Region:       "us-east-1",
		BaseEndpoint: aws.String(srv.URL),
		UsePathStyle: true,
		Credentials:  credentials.NewStaticCredentialsProvider("AKIDEXAMPLE", "secret", "session-token"),
		APIOptions:   []func(*middleware.Stack) error{Middleware(log, "테스트")},
	})
	ctx := context.Background()
	if _, err := c.ListBuckets(ctx, &s3.ListBucketsInput{}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String("b1"), Key: aws.String("missing.txt")}); err == nil {
		t.Fatal("404가 오류로 오지 않음")
	}

	got := log.Since(0)
	if len(got) != 2 {
		t.Fatalf("기록 수 = %d", len(got))
	}
	ok, miss := got[0], got[1]
	if ok.Operation != "ListBuckets" || ok.Status != 200 || ok.Method != "GET" || ok.Profile != "테스트" || ok.RequestID != "REQ123" {
		t.Errorf("성공 기록: %+v", ok)
	}
	if miss.Operation != "GetObject" || miss.Status != 404 || miss.ErrorCode != "NoSuchKey" || !strings.Contains(miss.URL, "/b1/missing.txt") {
		t.Errorf("실패 기록: %+v", miss)
	}
	auth := ok.ReqHeader["Authorization"]
	if !strings.Contains(auth, "Credential=AKIDEXAMPLE/") || !strings.Contains(auth, "Signature=***") || strings.Contains(auth, "Signature=0") {
		t.Errorf("Authorization 가림: %q", auth)
	}
	if ok.ReqHeader["X-Amz-Security-Token"] != "***" {
		t.Errorf("토큰 가림: %q", ok.ReqHeader["X-Amz-Security-Token"])
	}

	if n := len(log.Since(got[0].Seq)); n != 1 {
		t.Errorf("Since(첫 번호) = %d건", n)
	}
	log.Clear()
	if n := len(log.Since(0)); n != 0 {
		t.Errorf("지운 뒤 %d건", n)
	}
}

func TestRingBuffer(t *testing.T) {
	log := New()
	for i := 0; i < Capacity+5; i++ {
		log.add(Entry{Operation: "op"})
	}
	all := log.Since(0)
	if len(all) != Capacity || all[0].Seq != 6 || all[len(all)-1].Seq != Capacity+5 {
		t.Fatalf("원형 버퍼: %d건, 첫 %d, 끝 %d", len(all), all[0].Seq, all[len(all)-1].Seq)
	}
}
