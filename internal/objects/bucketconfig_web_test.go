package objects

import (
	"context"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"

	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// fakeEchoServer는 하위 리소스(?website, ?notification, ?acl, ?ownershipControls) 요청 본문을 저장했다가 그대로 돌려주는 S3 서버다.
// S3의 GET 응답 형식이 PUT 본문과 같아서 요청 내용과 조회 결과를 함께 확인할 수 있다.
type fakeEchoServer struct {
	mu     sync.Mutex
	store  map[string]string // "경로?하위리소스" → 본문
	canned map[string]string // "경로" → x-amz-acl
}

const ownerXML = `<Owner><ID>owner-id</ID><DisplayName>me</DisplayName></Owner>`

func (f *fakeEchoServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	q := r.URL.Query()
	sub := ""
	for _, s := range []string{"website", "notification", "acl", "ownershipControls"} {
		if q.Has(s) {
			sub = s
		}
	}
	w.Header().Set("Content-Type", "application/xml")
	if sub == "" {
		w.WriteHeader(http.StatusNotFound)
		io.WriteString(w, `<Error><Code>NoSuchThing</Code></Error>`)
		return
	}
	k := r.URL.Path + "?" + sub
	switch r.Method {
	case http.MethodPut:
		if a := r.Header.Get("x-amz-acl"); a != "" {
			f.canned[r.URL.Path] = a
			delete(f.store, k)
			return
		}
		f.store[k] = xmlHeader.ReplaceAllString(string(body), "")
	case http.MethodDelete:
		delete(f.store, k)
		w.WriteHeader(http.StatusNoContent)
	case http.MethodGet:
		if v, ok := f.store[k]; ok {
			io.WriteString(w, v)
			return
		}
		switch sub {
		case "notification":
			io.WriteString(w, `<NotificationConfiguration></NotificationConfiguration>`)
		case "acl":
			io.WriteString(w, `<AccessControlPolicy>`+ownerXML+`<AccessControlList><Grant><Grantee xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="CanonicalUser"><ID>owner-id</ID></Grantee><Permission>FULL_CONTROL</Permission></Grant></AccessControlList></AccessControlPolicy>`)
		case "website":
			w.WriteHeader(http.StatusNotFound)
			io.WriteString(w, `<Error><Code>NoSuchWebsiteConfiguration</Code></Error>`)
		default:
			w.WriteHeader(http.StatusNotFound)
			io.WriteString(w, `<Error><Code>OwnershipControlsNotFoundError</Code></Error>`)
		}
	}
}

func newEcho(t *testing.T) (*fakeEchoServer, *s3.Client) {
	f := &fakeEchoServer{store: map[string]string{}, canned: map[string]string{}}
	return f, fakeClient(t, f)
}

func TestWebsiteConfig(t *testing.T) {
	f, c := newEcho(t)
	ctx := context.Background()
	noop := func(*s3.Options) {}

	if got, err := GetBucketConfig(ctx, c, noop, "b", ConfigWebsite); err != nil || got != "" {
		t.Fatalf("설정 없음 조회 = %q, %v", got, err)
	}
	bad := map[string]string{
		"인덱스 없음":      `{"ErrorDocument": {"Key": "e.html"}}`,
		"인덱스에 슬래시":    `{"IndexDocument": {"Suffix": "a/index.html"}}`,
		"리디렉션과 인덱스":   `{"IndexDocument": {"Suffix": "index.html"}, "RedirectAllRequestsTo": {"HostName": "x.com"}}`,
		"호스트 없음":      `{"RedirectAllRequestsTo": {"HostName": " "}}`,
		"잘못된 프로토콜":    `{"RedirectAllRequestsTo": {"HostName": "x.com", "Protocol": "ftp"}}`,
		"Redirect 없음": `{"IndexDocument": {"Suffix": "index.html"}, "RoutingRules": [{"Condition": {"KeyPrefixEquals": "a/"}}]}`,
		"모르는 항목":      `{"IndexDocument": {"Suffix": "index.html"}, "Index": 1}`,
	}
	for name, doc := range bad {
		if err := PutBucketConfig(ctx, c, noop, "b", ConfigWebsite, doc); err == nil {
			t.Errorf("%s: 오류가 나야 함", name)
		}
	}

	err := PutBucketConfig(ctx, c, noop, "b", ConfigWebsite, `{"IndexDocument": {"Suffix": " index.html "}, "ErrorDocument": {"Key": "error.html"},
		"RoutingRules": [{"Condition": {"KeyPrefixEquals": "docs/"}, "Redirect": {"ReplaceKeyPrefixWith": "documents/", "HttpRedirectCode": "301"}}]}`)
	if err != nil {
		t.Fatal(err)
	}
	put := f.store["/b?website"]
	for _, want := range []string{"<Suffix>index.html</Suffix>", "<Key>error.html</Key>", "<KeyPrefixEquals>docs/</KeyPrefixEquals>", "<ReplaceKeyPrefixWith>documents/</ReplaceKeyPrefixWith>"} {
		if !strings.Contains(put, want) {
			t.Errorf("요청에 %s 없음:\n%s", want, put)
		}
	}
	text, err := GetBucketConfig(ctx, c, noop, "b", ConfigWebsite)
	if err != nil || !strings.Contains(text, `"Suffix": "index.html"`) || !strings.Contains(text, `"HttpRedirectCode": "301"`) || strings.Contains(text, `"Protocol"`) {
		t.Errorf("편집용 JSON:\n%s %v", text, err)
	}
	info := GetBucketInfo(ctx, c, noop, "b", func(e error) error { return e })
	if info.Sections[SecWebsite].State != SectionOK || info.Website.IndexDocument != "index.html" || info.Website.ErrorDocument != "error.html" || info.Website.RoutingRules != 1 {
		t.Errorf("버킷 정보 요약: %+v %+v", info.Sections[SecWebsite], info.Website)
	}

	if err := PutBucketConfig(ctx, c, noop, "b", ConfigWebsite, `{"RedirectAllRequestsTo": {"HostName": "example.com", "Protocol": "https"}}`); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(f.store["/b?website"], "<HostName>example.com</HostName><Protocol>https</Protocol>") {
		t.Errorf("리디렉션 요청:\n%s", f.store["/b?website"])
	}
	if err := PutBucketConfig(ctx, c, noop, "b", ConfigWebsite, ""); err != nil {
		t.Fatal(err)
	}
	if _, ok := f.store["/b?website"]; ok {
		t.Error("호스팅 끄기(삭제) 요청이 가지 않음")
	}
}

func TestNotificationConfig(t *testing.T) {
	f, c := newEcho(t)
	ctx := context.Background()
	noop := func(*s3.Options) {}

	if got, err := GetBucketConfig(ctx, c, noop, "b", ConfigNotification); err != nil || got != "" {
		t.Fatalf("설정 없음 조회 = %q, %v", got, err)
	}
	bad := map[string]string{
		"ARN 없음": `{"QueueConfigurations": [{"QueueArn": "", "Events": ["s3:ObjectCreated:*"]}]}`,
		"이벤트 없음": `{"QueueConfigurations": [{"QueueArn": "arn:aws:sqs:us-east-1:1:q", "Events": []}]}`,
		"이벤트 이름": `{"QueueConfigurations": [{"QueueArn": "arn:aws:sqs:us-east-1:1:q", "Events": ["ObjectCreated"]}]}`,
		"필터 이름":  `{"QueueConfigurations": [{"QueueArn": "arn:aws:sqs:us-east-1:1:q", "Events": ["s3:ObjectCreated:*"], "Filter": {"Key": {"FilterRules": [{"Name": "contains", "Value": "x"}]}}}]}`,
		"필터 중복":  `{"QueueConfigurations": [{"QueueArn": "arn:aws:sqs:us-east-1:1:q", "Events": ["s3:ObjectCreated:*"], "Filter": {"Key": {"FilterRules": [{"Name": "prefix", "Value": "a"}, {"Name": "Prefix", "Value": "b"}]}}}]}`,
	}
	for name, doc := range bad {
		if err := PutBucketConfig(ctx, c, noop, "b", ConfigNotification, doc); err == nil {
			t.Errorf("%s: 오류가 나야 함", name)
		}
	}

	err := PutBucketConfig(ctx, c, noop, "b", ConfigNotification, `{
		"TopicConfigurations": [{"Id": "t1", "TopicArn": "arn:aws:sns:us-east-1:1:topic", "Events": ["s3:ObjectRemoved:*"]}],
		"QueueConfigurations": [{"Id": "q1", "QueueArn": "arn:aws:sqs:us-east-1:1:q", "Events": ["s3:ObjectCreated:Put", "s3:ObjectCreated:Post"],
			"Filter": {"Key": {"FilterRules": [{"Name": "prefix", "Value": "images/"}, {"Name": "suffix", "Value": ".jpg"}]}}}],
		"EventBridgeConfiguration": {}}`)
	if err != nil {
		t.Fatal(err)
	}
	put := f.store["/b?notification"]
	for _, want := range []string{"<Topic>arn:aws:sns:us-east-1:1:topic</Topic>", "<Queue>arn:aws:sqs:us-east-1:1:q</Queue>", "<Event>s3:ObjectCreated:Post</Event>",
		"<Name>prefix</Name><Value>images/</Value>", "<EventBridgeConfiguration></EventBridgeConfiguration>"} {
		if !strings.Contains(put, want) {
			t.Errorf("요청에 %s 없음:\n%s", want, put)
		}
	}
	text, err := GetBucketConfig(ctx, c, noop, "b", ConfigNotification)
	if err != nil || !strings.Contains(text, `"EventBridgeConfiguration": {}`) || !strings.Contains(text, `"QueueArn": "arn:aws:sqs:us-east-1:1:q"`) {
		t.Errorf("편집용 JSON:\n%s %v", text, err)
	}
	// 편집용 JSON을 그대로 다시 저장할 수 있어야 한다
	if err := PutBucketConfig(ctx, c, noop, "b", ConfigNotification, text); err != nil {
		t.Errorf("편집용 JSON 다시 저장: %v", err)
	}

	info := GetBucketInfo(ctx, c, noop, "b", func(e error) error { return e })
	if info.Sections[SecNotification].State != SectionOK || !info.EventBridge || len(info.Notifications) != 2 {
		t.Fatalf("버킷 정보 요약: %+v %+v", info.Sections[SecNotification], info.Notifications)
	}
	q := info.Notifications[1]
	if q.Kind != "SQS" || q.ID != "q1" || q.Prefix != "images/" || q.Suffix != ".jpg" || len(q.Events) != 2 {
		t.Errorf("SQS 요약: %+v", q)
	}

	if err := PutBucketConfig(ctx, c, noop, "b", ConfigNotification, ""); err != nil {
		t.Fatal(err)
	}
	if got := f.store["/b?notification"]; strings.Contains(got, "Queue") || strings.Contains(got, "EventBridge") {
		t.Errorf("알림 끄기 요청에 설정이 남아 있음:\n%s", got)
	}
}

func TestACLAndOwnership(t *testing.T) {
	f, c := newEcho(t)
	ctx := context.Background()
	noop := func(*s3.Options) {}

	info := GetBucketInfo(ctx, c, noop, "b", func(e error) error { return e })
	if info.Sections[SecACL].State != SectionOK || info.OwnerID != "owner-id" || len(info.Grants) != 1 ||
		info.Grants[0].Type != GranteeUser || info.Grants[0].ID != "owner-id" || info.Grants[0].Permission != "FULL_CONTROL" {
		t.Fatalf("ACL 조회: %+v %+v", info.Sections[SecACL], info.Grants)
	}
	if info.Sections[SecOwnership].State != SectionNone {
		t.Errorf("소유권 설정 없음 상태: %+v", info.Sections[SecOwnership])
	}

	bad := []ACLInput{
		{Grants: []Grant{{Type: GranteeUser, ID: "x", Permission: "FULL_CONTROL"}}},                     // 소유자 ID 없음
		{OwnerID: "o", Grants: []Grant{{Type: GranteeUser, Permission: "READ"}}},                        // 사용자 ID 없음
		{OwnerID: "o", Grants: []Grant{{Type: GranteeGroup, URI: GroupAllUsers, Permission: "DELETE"}}}, // 권한 이름
		{OwnerID: "o", Grants: []Grant{{Type: "Robot", ID: "x", Permission: "READ"}}},                   // 대상 유형
		{OwnerID: "o", Grants: []Grant{{Type: GranteeEmail, Email: "nobody", Permission: "READ"}}},      // 이메일
		{Canned: "everyone"},
	}
	for i, in := range bad {
		if err := PutBucketACL(ctx, c, noop, "b", in); err == nil {
			t.Errorf("%d번째 잘못된 입력이 허용됨: %+v", i+1, in)
		}
	}

	err := PutBucketACL(ctx, c, noop, "b", ACLInput{OwnerID: "owner-id", Grants: []Grant{
		{Type: GranteeUser, ID: "owner-id", Permission: "FULL_CONTROL"},
		{Type: GranteeGroup, URI: GroupLogDelivery, Permission: "WRITE"},
		{Type: GranteeGroup, URI: GroupAllUsers, Permission: "READ"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	put := f.store["/b?acl"]
	for _, want := range []string{"<ID>owner-id</ID>", "<URI>" + GroupLogDelivery + "</URI>", "<Permission>WRITE</Permission>", `xsi:type="Group"`} {
		if !strings.Contains(put, want) {
			t.Errorf("요청에 %s 없음:\n%s", want, put)
		}
	}
	info = GetBucketInfo(ctx, c, noop, "b", func(e error) error { return e })
	if len(info.Grants) != 3 || info.Grants[2].Grantee != "모든 사용자 (AllUsers)" || info.Grants[1].Grantee != "로그 전달 그룹 (LogDelivery)" {
		t.Errorf("저장 후 권한: %+v", info.Grants)
	}

	if err := PutBucketACL(ctx, c, noop, "b", ACLInput{Canned: "public-read"}); err != nil || f.canned["/b"] != "public-read" {
		t.Errorf("버킷 canned ACL: %v %v", err, f.canned)
	}
	if err := PutBucketACL(ctx, c, noop, "b", ACLInput{Canned: "log-delivery-write"}); err != nil || f.canned["/b"] != "log-delivery-write" {
		t.Errorf("버킷 log-delivery-write: %v %v", err, f.canned)
	}
	if err := PutObjectACL(ctx, c, noop, "b", "o.txt", ACLInput{Canned: "log-delivery-write"}); err == nil {
		t.Error("객체에 log-delivery-write가 허용됨")
	}
	if err := PutObjectACL(ctx, c, noop, "b", "dir/o.txt", ACLInput{Canned: "bucket-owner-full-control"}); err != nil || f.canned["/b/dir/o.txt"] != "bucket-owner-full-control" {
		t.Errorf("객체 canned ACL: %v %v", err, f.canned)
	}
	if err := PutObjectACL(ctx, c, noop, "b", "o.txt", ACLInput{OwnerID: "owner-id", Grants: []Grant{{Type: GranteeEmail, Email: "a@example.com", Permission: "READ"}}}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(f.store["/b/o.txt?acl"], "<EmailAddress>a@example.com</EmailAddress>") {
		t.Errorf("객체 권한 요청:\n%s", f.store["/b/o.txt?acl"])
	}

	if err := PutBucketOwnership(ctx, c, noop, "b", "Nobody"); err == nil {
		t.Error("알 수 없는 객체 소유권이 허용됨")
	}
	if err := PutBucketOwnership(ctx, c, noop, "b", "BucketOwnerEnforced"); err != nil {
		t.Fatal(err)
	}
	info = GetBucketInfo(ctx, c, noop, "b", func(e error) error { return e })
	if info.Ownership != "BucketOwnerEnforced" {
		t.Errorf("소유권 조회: %q (%s)", info.Ownership, f.store["/b?ownershipControls"])
	}
	if err := PutBucketOwnership(ctx, c, noop, "b", ""); err != nil {
		t.Fatal(err)
	}
	if _, ok := f.store["/b?ownershipControls"]; ok {
		t.Error("소유권 설정 삭제 요청이 가지 않음")
	}
}
