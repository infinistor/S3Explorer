package objects

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"sort"
	"strings"
	"sync"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// fakeConfigServer는 복제·인벤토리·로그 설정만 흉내 내는 S3 서버다 (로컬 SeaweedFS가 지원하지 않아 요청 내용 확인용).
type fakeConfigServer struct {
	mu          sync.Mutex
	inventory   map[string]string // id → <InventoryConfiguration> XML
	replication string
	logging     string
}

var xmlHeader = regexp.MustCompile(`^<\?xml[^>]*\?>`)

func (f *fakeConfigServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	b := xmlHeader.ReplaceAllString(string(body), "")
	q := r.URL.Query()
	w.Header().Set("Content-Type", "application/xml")
	notFound := func(code string) {
		w.WriteHeader(http.StatusNotFound)
		io.WriteString(w, `<Error><Code>`+code+`</Code><Message>none</Message></Error>`)
	}
	switch {
	case q.Has("inventory") && q.Get("id") != "" && r.Method == http.MethodPut:
		f.inventory[q.Get("id")] = b
	case q.Has("inventory") && q.Get("id") != "" && r.Method == http.MethodDelete:
		delete(f.inventory, q.Get("id"))
		w.WriteHeader(http.StatusNoContent)
	case q.Has("inventory") && r.Method == http.MethodGet:
		ids := make([]string, 0, len(f.inventory))
		for id := range f.inventory {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		io.WriteString(w, `<ListInventoryConfigurationsResult>`)
		for _, id := range ids {
			io.WriteString(w, f.inventory[id])
		}
		io.WriteString(w, `<IsTruncated>false</IsTruncated></ListInventoryConfigurationsResult>`)
	case q.Has("replication") && r.Method == http.MethodPut:
		f.replication = b
	case q.Has("replication") && r.Method == http.MethodDelete:
		f.replication = ""
		w.WriteHeader(http.StatusNoContent)
	case q.Has("replication") && r.Method == http.MethodGet:
		if f.replication == "" {
			notFound("ReplicationConfigurationNotFoundError")
			return
		}
		io.WriteString(w, f.replication)
	case q.Has("logging") && r.Method == http.MethodPut:
		f.logging = b
	default:
		notFound("NoSuchThing")
	}
}

func fakeClient(t *testing.T, h http.Handler) *s3.Client {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return s3.New(s3.Options{
		Region: "us-east-1", BaseEndpoint: aws.String(srv.URL), UsePathStyle: true,
		Credentials: credentials.NewStaticCredentialsProvider("AK", "SK", ""),
	})
}

func TestInventorySaveDiff(t *testing.T) {
	f := &fakeConfigServer{inventory: map[string]string{}}
	c := fakeClient(t, f)
	ctx := context.Background()
	noop := func(*s3.Options) {}
	doc := func(ids ...string) string {
		var parts []string
		for _, id := range ids {
			parts = append(parts, `{"Id": "`+id+`", "Destination": {"S3BucketDestination": {"Bucket": "arn:aws:s3:::dst", "Format": "CSV"}}}`)
		}
		return `{"InventoryConfigurations": [` + strings.Join(parts, ",") + `]}`
	}

	if got, err := GetBucketConfig(ctx, c, noop, "b", ConfigInventory); err != nil || got != "" {
		t.Fatalf("빈 상태 조회 = %q, %v", got, err)
	}
	if err := PutBucketConfig(ctx, c, noop, "b", ConfigInventory, doc("a", "b")); err != nil {
		t.Fatal(err)
	}
	if len(f.inventory) != 2 || !strings.Contains(f.inventory["a"], "<IsEnabled>true</IsEnabled>") ||
		!strings.Contains(f.inventory["a"], "<Frequency>Daily</Frequency>") || !strings.Contains(f.inventory["a"], "<IncludedObjectVersions>Current</IncludedObjectVersions>") {
		t.Fatalf("기본값이 채워지지 않음: %v", f.inventory)
	}
	text, err := GetBucketConfig(ctx, c, noop, "b", ConfigInventory)
	if err != nil || !strings.Contains(text, `"Id": "a"`) || !strings.Contains(text, `"Format": "CSV"`) {
		t.Fatalf("편집용 JSON:\n%s %v", text, err)
	}
	if err := PutBucketConfig(ctx, c, noop, "b", ConfigInventory, doc("b", "c")); err != nil {
		t.Fatal(err)
	}
	if _, ok := f.inventory["a"]; ok || len(f.inventory) != 2 {
		t.Fatalf("목록에서 뺀 a가 지워지지 않음: %v", keys(f.inventory))
	}
	if err := PutBucketConfig(ctx, c, noop, "b", ConfigInventory, ""); err != nil || len(f.inventory) != 0 {
		t.Fatalf("모두 삭제: %v %v", err, keys(f.inventory))
	}
}

func TestReplicationAndLoggingRequests(t *testing.T) {
	f := &fakeConfigServer{inventory: map[string]string{}}
	c := fakeClient(t, f)
	ctx := context.Background()
	noop := func(*s3.Options) {}

	if got, err := GetBucketConfig(ctx, c, noop, "b", ConfigReplication); err != nil || got != "" {
		t.Fatalf("복제 없음 조회 = %q, %v", got, err)
	}
	if err := PutBucketConfig(ctx, c, noop, "b", ConfigReplication, `{"Rules": [{"Status": "Enabled", "Destination": {"Bucket": "x"}}]}`); err == nil || !strings.Contains(err.Error(), "Role") {
		t.Errorf("Role 없는 복제: %v", err)
	}
	err := PutBucketConfig(ctx, c, noop, "b", ConfigReplication,
		`{"Role": "arn:aws:iam::000000000000:role/replication", "Rules": [{"ID": "r1", "Status": "Enabled", "Destination": {"Bucket": "arn:aws:s3:::dst", "StorageClass": "STANDARD_IA"}}]}`)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"<ID>r1</ID>", "<Filter><Prefix></Prefix></Filter>", "<DeleteMarkerReplication><Status>Disabled</Status></DeleteMarkerReplication>", "<Priority>1</Priority>"} {
		if !strings.Contains(f.replication, want) {
			t.Errorf("복제 요청에 %s 없음:\n%s", want, f.replication)
		}
	}
	text, err := GetBucketConfig(ctx, c, noop, "b", ConfigReplication)
	if err != nil || !strings.Contains(text, `"StorageClass": "STANDARD_IA"`) {
		t.Errorf("복제 편집용 JSON:\n%s %v", text, err)
	}

	if err := PutBucketLogging(ctx, c, noop, "b", BucketLogging{TargetBucket: "logs", TargetPrefix: "b/"}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(f.logging, "<TargetBucket>logs</TargetBucket>") || !strings.Contains(f.logging, "<TargetPrefix>b/</TargetPrefix>") {
		t.Errorf("로그 켜기 요청:\n%s", f.logging)
	}
	if err := PutBucketLogging(ctx, c, noop, "b", BucketLogging{}); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(f.logging, "LoggingEnabled") {
		t.Errorf("로그 끄기 요청에 LoggingEnabled가 있음:\n%s", f.logging)
	}
}

func keys(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
