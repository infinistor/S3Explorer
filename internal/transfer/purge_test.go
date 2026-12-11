package transfer

import (
	"context"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	"s3-explorer/internal/settings"
)

// verS3는 버전 목록(두 페이지로 나눔)과 DeleteObjects만 흉내 내는 서버다.
type verS3 struct {
	mu       sync.Mutex
	lists    []string // 요청마다 key-marker|version-id-marker
	deleted  []string // key|versionId
	failOnce string   // 이 key|versionId는 AccessDenied로 실패시킨다
}

func (f *verS3) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	q := r.URL.Query()
	w.Header().Set("Content-Type", "application/xml")
	switch {
	case r.Method == http.MethodGet && q.Has("versions"):
		f.lists = append(f.lists, q.Get("prefix")+"|"+q.Get("key-marker")+"|"+q.Get("version-id-marker"))
		if q.Get("key-marker") == "" {
			io.WriteString(w, `<ListVersionsResult><IsTruncated>true</IsTruncated>
<NextKeyMarker>dir/a.txt</NextKeyMarker><NextVersionIdMarker>a2</NextVersionIdMarker>
<Version><Key>dir/</Key><VersionId>f1</VersionId><IsLatest>true</IsLatest><Size>0</Size></Version>
<Version><Key>dir/a.txt</Key><VersionId>a1</VersionId><IsLatest>false</IsLatest><Size>5</Size></Version>
<DeleteMarker><Key>dir/a.txt</Key><VersionId>a2</VersionId><IsLatest>true</IsLatest></DeleteMarker>
</ListVersionsResult>`)
			return
		}
		io.WriteString(w, `<ListVersionsResult><IsTruncated>false</IsTruncated>
<Version><Key>dir/sub/b.txt</Key><VersionId>b1</VersionId><IsLatest>true</IsLatest><Size>7</Size></Version>
<Version><Key>dir/sub/b.txt</Key><VersionId>b0</VersionId><IsLatest>false</IsLatest><Size>6</Size></Version>
</ListVersionsResult>`)
	case r.Method == http.MethodPost && q.Has("delete"):
		var req struct {
			Objects []struct {
				Key       string `xml:"Key"`
				VersionId string `xml:"VersionId"`
			} `xml:"Object"`
		}
		body, _ := io.ReadAll(r.Body)
		if err := xml.Unmarshal(body, &req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var errs strings.Builder
		for _, o := range req.Objects {
			id := o.Key + "|" + o.VersionId
			if id == f.failOnce {
				fmt.Fprintf(&errs, `<Error><Key>%s</Key><VersionId>%s</VersionId><Code>AccessDenied</Code><Message>no</Message></Error>`, o.Key, o.VersionId)
				continue
			}
			f.deleted = append(f.deleted, id)
		}
		fmt.Fprintf(w, `<DeleteResult>%s</DeleteResult>`, errs.String())
	default:
		w.WriteHeader(http.StatusNotImplemented)
		io.WriteString(w, `<Error><Code>NotImplemented</Code></Error>`)
	}
}

func TestPurgeVersions(t *testing.T) {
	f := &verS3{failOnce: "dir/sub/b.txt|b0"}
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	c := s3.New(s3.Options{
		Region: "us-east-1", BaseEndpoint: aws.String(srv.URL), UsePathStyle: true,
		Credentials:                credentials.NewStaticCredentialsProvider("AK", "SK", ""),
		RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
		ResponseChecksumValidation: aws.ResponseChecksumValidationWhenRequired,
	})
	cfg := settings.Settings{FileConcurrency: 3, PartConcurrency: 3, PartSizeMiB: 5}
	cfg.Normalize()
	m := NewManager(func(context.Context, string, string) (*s3.Client, func(*s3.Options), error) {
		return c, func(*s3.Options) {}, nil
	}, func() settings.Settings { return cfg }, nil)
	t.Cleanup(m.Close)

	// 버킷 전체나 폴더가 아닌 키는 받지 않는다
	for _, p := range []string{"", "dir/a.txt"} {
		if _, err := m.StartPurgeVersions(PurgeVersionsRequest{ProfileID: "A", Bucket: "bk", Prefix: p}); err == nil {
			t.Errorf("prefix %q: 오류가 나야 함", p)
		}
	}

	id, err := m.StartPurgeVersions(PurgeVersionsRequest{ProfileID: "A", Bucket: "bk", Prefix: "dir/"})
	if err != nil {
		t.Fatal(err)
	}
	b := waitBatch(t, m, id)
	if b.Kind != KindPurgeVersions || b.Total != 5 || b.Completed != 4 || b.Failed != 1 || b.State != StateFailed {
		t.Fatalf("결과가 다름: %+v", b)
	}

	f.mu.Lock()
	deleted := append([]string(nil), f.deleted...)
	lists := append([]string(nil), f.lists...)
	f.mu.Unlock()
	sort.Strings(deleted)
	want := []string{"dir/a.txt|a1", "dir/a.txt|a2", "dir/sub/b.txt|b1", "dir/|f1"}
	sort.Strings(want)
	if strings.Join(deleted, ",") != strings.Join(want, ",") {
		t.Errorf("지운 버전이 다름: %v", deleted)
	}
	if len(lists) != 2 || lists[0] != "dir/||" || lists[1] != "dir/|dir/a.txt|a2" {
		t.Errorf("버전 목록 요청이 다름: %v", lists)
	}

	fails, err := m.Failures(id)
	if err != nil {
		t.Fatal(err)
	}
	if len(fails) != 1 || fails[0].Key != "dir/sub/b.txt (b0)" || !strings.Contains(fails[0].Error, "AccessDenied") {
		t.Errorf("실패 항목이 다름: %+v", fails)
	}
}
