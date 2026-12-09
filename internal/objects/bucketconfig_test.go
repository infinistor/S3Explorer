package objects

import (
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
)

func TestIsNotConfigured(t *testing.T) {
	for code, want := range map[string]bool{
		"NoSuchBucketPolicy":        true,
		"NoSuchConfiguration":       true, // S3 호환 스토리지
		"NoSuchPolicyConfiguration": true, // S3 호환 스토리지
		"NoSuchWhatever":            true,
		"NoSuchBucket":              false, // 버킷이 없으면 실패로 알린다
		"AccessDenied":              false,
		"NotImplemented":            false,
	} {
		err := &smithy.GenericAPIError{Code: code}
		if got := isNotConfigured(err); got != want {
			t.Errorf("%s: %v, want %v", code, got, want)
		}
	}
	if isNotConfigured(errors.New("network")) {
		t.Error("일반 오류를 설정 없음으로 판단함")
	}
}

func TestDecodeStrictErrors(t *testing.T) {
	cases := map[string]string{
		"{\n  \"CORSRules\": [\n    {\"AllowedOrigins\": [\"*\"],}\n  ]\n}": "3번째 줄",
		`{"CORSRules": [{"AllowedOrigin": ["*"]}]}`:                         `알 수 없는 항목 "AllowedOrigin"`,
		`{"CORSRules": [{"MaxAgeSeconds": "10"}]}`:                          "MaxAgeSeconds",
		`{"CORSRules": [`: "중간에 끝났습니다",
	}
	for text, want := range cases {
		var doc corsDocument
		err := decodeStrict(text, &doc, true)
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q → %v, want %q 포함", text, err, want)
		}
	}
}

func TestLifecycleRoundTrip(t *testing.T) {
	text := `{"Rules": [{"ID": "logs", "Status": "Enabled", "Expiration": {"Days": 30}},
		{"ID": "tmp", "Status": "Disabled", "Filter": {"Prefix": "tmp/"}, "AbortIncompleteMultipartUpload": {"DaysAfterInitiation": 7}}]}`
	var doc lifecycleDocument
	if err := decodeStrict(text, &doc, true); err != nil {
		t.Fatal(err)
	}
	if err := normalizeLifecycle(doc.Rules); err != nil {
		t.Fatal(err)
	}
	if doc.Rules[0].Filter == nil || doc.Rules[0].Filter.Prefix == nil || *doc.Rules[0].Filter.Prefix != "" {
		t.Fatalf("필터가 없는 규칙에 빈 Prefix 필터를 채우지 않음: %+v", doc.Rules[0].Filter)
	}
	out, err := compactJSON(doc)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(out, "null") || !strings.Contains(out, `"Days": 30`) || !strings.Contains(out, `"Prefix": "tmp/"`) {
		t.Fatalf("편집용 JSON:\n%s", out)
	}

	bad := []types.LifecycleRule{{Status: "On"}}
	if err := normalizeLifecycle(bad); err == nil || !strings.Contains(err.Error(), "Status") {
		t.Errorf("잘못된 Status: %v", err)
	}
	noAction := []types.LifecycleRule{{Status: types.ExpirationStatusEnabled}}
	if err := normalizeLifecycle(noAction); err == nil || !strings.Contains(err.Error(), "동작") {
		t.Errorf("동작 없는 규칙: %v", err)
	}
}

func TestParseKsanUsage(t *testing.T) {
	h := http.Header{}
	if _, _, ok := parseKsanUsage(h); ok {
		t.Fatal("헤더가 없으면 ok가 아니어야 한다")
	}
	h.Set("x-ksan-filecount", "1234")
	h.Set("x-ksan-usedsize", " 5368709120 ")
	c, s, ok := parseKsanUsage(h)
	if !ok || c != 1234 || s != 5368709120 {
		t.Fatalf("got %d %d %v", c, s, ok)
	}
	h.Set("x-ksan-usedsize", "abc")
	if _, _, ok := parseKsanUsage(h); ok {
		t.Fatal("숫자가 아니면 ok가 아니어야 한다")
	}
}

func TestOwnerName(t *testing.T) {
	for _, c := range []struct{ name, id, want string }{
		{"sysuser2", "00000000-0000-0000-0000-000000000002", "sysuser2"},
		{"", "00000000-0000-0000-0000-000000000002", "00000000-0000-0000-0000-000000000002"},
		{"same", "same", "same"},
		{"", "", ""},
	} {
		o := &types.Owner{}
		if c.name != "" {
			o.DisplayName = &c.name
		}
		if c.id != "" {
			o.ID = &c.id
		}
		if got := ownerName(o); got != c.want {
			t.Errorf("ownerName(%q, %q) = %q, want %q", c.name, c.id, got, c.want)
		}
	}
}
