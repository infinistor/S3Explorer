package objects

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

// errorServer는 모든 요청에 같은 S3 오류를 돌려준다 (실제 AWS 응답과 같은 형식).
func errorServer(status int, code, message string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		w.Header().Set("Content-Type", "application/xml")
		w.WriteHeader(status)
		io.WriteString(w, `<?xml version="1.0" encoding="UTF-8"?><Error><Code>`+code+`</Code><Message>`+message+`</Message><RequestId>r</RequestId></Error>`)
	})
}

func TestNotificationDestinationHint(t *testing.T) {
	c := fakeClient(t, errorServer(400, "InvalidArgument", "Unable to validate the following destination configurations"))
	err := saveNotification(context.Background(), c, func(*s3.Options) {}, "b", &types.NotificationConfiguration{})
	if err == nil || !strings.Contains(err.Error(), "알림 대상을 확인하지 못해") || !strings.Contains(err.Error(), "(InvalidArgument)") {
		t.Fatalf("알림 대상 확인 실패 안내: %v", err)
	}

	// 다른 InvalidArgument는 그대로 둔다
	c = fakeClient(t, errorServer(400, "InvalidArgument", "Unsupported event"))
	err = saveNotification(context.Background(), c, func(*s3.Options) {}, "b", &types.NotificationConfiguration{})
	if err == nil || strings.Contains(err.Error(), "알림 대상을 확인하지 못해") {
		t.Fatalf("다른 InvalidArgument는 원래 오류여야 함: %v", err)
	}
}

func TestPublicACLDeniedHint(t *testing.T) {
	ctx := context.Background()
	noop := func(*s3.Options) {}
	c := fakeClient(t, errorServer(403, "AccessDenied", "Access Denied"))

	public := []ACLInput{
		{Canned: "public-read"},
		{Canned: "authenticated-read"},
		{OwnerID: "o", Grants: []Grant{{Type: GranteeGroup, URI: GroupAllUsers, Permission: "READ"}}},
		{OwnerID: "o", Grants: []Grant{{Type: GranteeGroup, URI: GroupAuthenticatedUsers, Permission: "READ"}}},
	}
	for i, in := range public {
		if err := PutBucketACL(ctx, c, noop, "b", in); err == nil || !strings.Contains(err.Error(), "퍼블릭 액세스 차단") {
			t.Errorf("버킷 %d: 퍼블릭 액세스 차단 안내가 있어야 함: %v", i+1, err)
		}
	}
	if err := PutObjectACL(ctx, c, noop, "b", "k", ACLInput{Canned: "public-read"}); err == nil || !strings.Contains(err.Error(), "퍼블릭 액세스 차단") {
		t.Errorf("객체: 퍼블릭 액세스 차단 안내가 있어야 함: %v", err)
	}

	// 공개 권한이 없으면 원래 AccessDenied (권한 문제)
	private := ACLInput{OwnerID: "o", Grants: []Grant{{Type: GranteeGroup, URI: GroupLogDelivery, Permission: "WRITE"}}}
	if err := PutBucketACL(ctx, c, noop, "b", private); err == nil || strings.Contains(err.Error(), "퍼블릭 액세스 차단") {
		t.Errorf("공개 권한이 없으면 원래 오류여야 함: %v", err)
	}
}
