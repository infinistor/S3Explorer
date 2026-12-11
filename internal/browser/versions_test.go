package browser

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// 버전 목록 두 페이지를 흉내 낸다. 두 번째 요청은 첫 페이지의 마커를 그대로 넘겨야 한다.
func TestListVersionsPaging(t *testing.T) {
	var got []string // 요청마다 key-marker|version-id-marker
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if !q.Has("versions") {
			t.Errorf("버전 목록 요청이 아님: %s", r.URL)
		}
		if q.Get("delimiter") != "/" || q.Get("prefix") != "dir/" {
			t.Errorf("delimiter/prefix가 다름: %s", r.URL.RawQuery)
		}
		got = append(got, q.Get("key-marker")+"|"+q.Get("version-id-marker"))
		w.Header().Set("Content-Type", "application/xml")
		if q.Get("key-marker") == "" {
			io.WriteString(w, `<ListVersionsResult>
<IsTruncated>true</IsTruncated><NextKeyMarker>dir/a.txt</NextKeyMarker><NextVersionIdMarker>v2</NextVersionIdMarker>
<CommonPrefixes><Prefix>dir/sub/</Prefix></CommonPrefixes>
<Version><Key>dir/</Key><VersionId>f</VersionId><IsLatest>true</IsLatest><Size>0</Size></Version>
<Version><Key>dir/a.txt</Key><VersionId>v3</VersionId><IsLatest>true</IsLatest><Size>30</Size><LastModified>2026-12-10T05:00:00.000Z</LastModified><ETag>"e3"</ETag><StorageClass>STANDARD</StorageClass></Version>
<DeleteMarker><Key>dir/a.txt</Key><VersionId>v2</VersionId><IsLatest>false</IsLatest><LastModified>2026-12-09T05:00:00.000Z</LastModified></DeleteMarker>
</ListVersionsResult>`)
			return
		}
		io.WriteString(w, `<ListVersionsResult>
<IsTruncated>false</IsTruncated>
<Version><Key>dir/a.txt</Key><VersionId>v1</VersionId><IsLatest>false</IsLatest><Size>10</Size><LastModified>2026-12-08T05:00:00.000Z</LastModified></Version>
</ListVersionsResult>`)
	}))
	defer srv.Close()

	c := s3.New(s3.Options{
		Region: "us-east-1", BaseEndpoint: aws.String(srv.URL), UsePathStyle: true,
		Credentials: credentials.NewStaticCredentialsProvider("ak", "sk", ""),
	})
	b := New(c, false)
	ctx := context.Background()

	p1, err := b.ListVersions(ctx, "bk", "dir/", "", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(p1.Entries) != 3 {
		t.Fatalf("첫 페이지 항목 수 = %d, 3이어야 함 (폴더 표시 객체 제외): %+v", len(p1.Entries), p1.Entries)
	}
	if f := p1.Entries[0]; !f.IsFolder || f.Name != "sub" {
		t.Errorf("폴더 항목이 다름: %+v", f)
	}
	if v := p1.Entries[1]; v.Name != "a.txt" || v.VersionID != "v3" || !v.IsLatest || v.DeleteMarker || v.Size != 30 || v.ETag != "e3" {
		t.Errorf("현재 버전이 다름: %+v", v)
	}
	if d := p1.Entries[2]; !d.DeleteMarker || d.IsLatest || d.VersionID != "v2" {
		t.Errorf("삭제 표시가 다름: %+v", d)
	}
	if p1.NextToken == "" {
		t.Fatal("다음 페이지 토큰이 없음")
	}

	p2, err := b.ListVersions(ctx, "bk", "dir/", p1.NextToken, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(p2.Entries) != 1 || p2.Entries[0].VersionID != "v1" || p2.NextToken != "" {
		t.Errorf("두 번째 페이지가 다름: %+v", p2)
	}
	if len(got) != 2 || got[1] != "dir/a.txt|v2" {
		t.Errorf("마커 전달이 다름: %v", got)
	}
}
