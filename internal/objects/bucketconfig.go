package objects

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"

	"s3-explorer/internal/i18n"
)

// ConfigKind는 JSON으로 편집하는 버킷 설정의 종류다.
type ConfigKind string

const (
	ConfigPolicy    ConfigKind = "policy"
	ConfigCORS      ConfigKind = "cors"
	ConfigLifecycle ConfigKind = "lifecycle"
	// 복제 규칙 (GetBucketReplication 형식)
	ConfigReplication ConfigKind = "replication"
	// 인벤토리 설정 전체 ({"InventoryConfigurations": [...]}). 저장 시 바뀐 설정은 저장, 빠진 ID는 삭제
	ConfigInventory ConfigKind = "inventory"
	// 정적 웹 사이트 호스팅 (get-bucket-website 형식)
	ConfigWebsite ConfigKind = "website"
	// 이벤트 알림 (get-bucket-notification-configuration 형식). 지우면 빈 설정을 저장해 알림을 모두 끈다
	ConfigNotification ConfigKind = "notification"
)

// 편집 형식은 AWS CLI(`aws s3api get-bucket-cors` 등)의 출력과 같다.
// SDK 타입의 필드 이름이 CLI JSON 키와 같으므로 SDK 타입을 그대로 쓴다.
type corsDocument struct {
	CORSRules []types.CORSRule
}

type lifecycleDocument struct {
	Rules []types.LifecycleRule
}

type inventoryDocument struct {
	InventoryConfigurations []types.InventoryConfiguration
}

// GetBucketConfig는 버킷 설정을 편집용 JSON으로 반환한다. 설정이 없으면 빈 문자열이다.
func GetBucketConfig(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, kind ConfigKind) (string, error) {
	var v any
	switch kind {
	case ConfigPolicy:
		res, err := c.GetBucketPolicy(ctx, &s3.GetBucketPolicyInput{Bucket: aws.String(bucket)}, opt)
		if err != nil {
			return notConfigured(err)
		}
		return prettyJSON(aws.ToString(res.Policy)), nil
	case ConfigCORS:
		res, err := c.GetBucketCors(ctx, &s3.GetBucketCorsInput{Bucket: aws.String(bucket)}, opt)
		if err != nil {
			return notConfigured(err)
		}
		if len(res.CORSRules) == 0 {
			return "", nil
		}
		v = corsDocument{CORSRules: res.CORSRules}
	case ConfigLifecycle:
		res, err := c.GetBucketLifecycleConfiguration(ctx, &s3.GetBucketLifecycleConfigurationInput{Bucket: aws.String(bucket)}, opt)
		if err != nil {
			return notConfigured(err)
		}
		if len(res.Rules) == 0 {
			return "", nil
		}
		v = lifecycleDocument{Rules: res.Rules}
	case ConfigReplication:
		res, err := c.GetBucketReplication(ctx, &s3.GetBucketReplicationInput{Bucket: aws.String(bucket)}, opt)
		if err != nil {
			return notConfigured(err)
		}
		if res.ReplicationConfiguration == nil || len(res.ReplicationConfiguration.Rules) == 0 {
			return "", nil
		}
		v = res.ReplicationConfiguration
	case ConfigInventory:
		cfgs, err := listInventory(ctx, c, opt, bucket)
		if err != nil {
			return notConfigured(err)
		}
		if len(cfgs) == 0 {
			return "", nil
		}
		v = inventoryDocument{InventoryConfigurations: cfgs}
	case ConfigWebsite:
		return getWebsiteConfig(ctx, c, opt, bucket)
	case ConfigNotification:
		return getNotificationConfig(ctx, c, opt, bucket)
	default:
		return "", i18n.Errorf("알 수 없는 설정 종류: %s", kind)
	}
	return compactJSON(v)
}

// 설정이 없다는 오류는 빈 설정으로 바꾼다.
func notConfigured(err error) (string, error) {
	if isNotConfigured(err) {
		return "", nil
	}
	return "", err
}

// PutBucketConfig는 JSON 설정을 검사해 저장한다. text가 비어 있으면 설정을 삭제한다.
func PutBucketConfig(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, kind ConfigKind, text string) error {
	text = strings.TrimSpace(text)
	if text == "" {
		return DeleteBucketConfig(ctx, c, opt, bucket, kind)
	}
	switch kind {
	case ConfigPolicy:
		var doc map[string]any
		if err := decodeStrict(text, &doc, false); err != nil {
			return err
		}
		if _, ok := doc["Statement"]; !ok {
			return i18n.New("정책에 \"Statement\" 항목이 없습니다")
		}
		_, err := c.PutBucketPolicy(ctx, &s3.PutBucketPolicyInput{Bucket: aws.String(bucket), Policy: aws.String(text)}, opt)
		return err
	case ConfigCORS:
		var doc corsDocument
		if err := decodeStrict(text, &doc, true); err != nil {
			return err
		}
		if err := validateCORS(doc.CORSRules); err != nil {
			return err
		}
		_, err := c.PutBucketCors(ctx, &s3.PutBucketCorsInput{Bucket: aws.String(bucket),
			CORSConfiguration: &types.CORSConfiguration{CORSRules: doc.CORSRules}}, opt)
		return err
	case ConfigLifecycle:
		var doc lifecycleDocument
		if err := decodeStrict(text, &doc, true); err != nil {
			return err
		}
		if err := normalizeLifecycle(doc.Rules); err != nil {
			return err
		}
		_, err := c.PutBucketLifecycleConfiguration(ctx, &s3.PutBucketLifecycleConfigurationInput{Bucket: aws.String(bucket),
			LifecycleConfiguration: &types.BucketLifecycleConfiguration{Rules: doc.Rules}}, opt)
		return err
	case ConfigReplication:
		var doc types.ReplicationConfiguration
		if err := decodeStrict(text, &doc, true); err != nil {
			return err
		}
		if err := normalizeReplication(&doc); err != nil {
			return err
		}
		_, err := c.PutBucketReplication(ctx, &s3.PutBucketReplicationInput{Bucket: aws.String(bucket), ReplicationConfiguration: &doc}, opt)
		return err
	case ConfigInventory:
		var doc inventoryDocument
		if err := decodeStrict(text, &doc, true); err != nil {
			return err
		}
		if err := normalizeInventory(doc.InventoryConfigurations); err != nil {
			return err
		}
		return saveInventory(ctx, c, opt, bucket, doc.InventoryConfigurations)
	case ConfigWebsite:
		return putWebsiteConfig(ctx, c, opt, bucket, text)
	case ConfigNotification:
		return putNotificationConfig(ctx, c, opt, bucket, text)
	}
	return i18n.Errorf("알 수 없는 설정 종류: %s", kind)
}

// DeleteBucketConfig는 버킷 설정을 삭제한다.
func DeleteBucketConfig(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, kind ConfigKind) error {
	var err error
	switch kind {
	case ConfigPolicy:
		_, err = c.DeleteBucketPolicy(ctx, &s3.DeleteBucketPolicyInput{Bucket: aws.String(bucket)}, opt)
	case ConfigCORS:
		_, err = c.DeleteBucketCors(ctx, &s3.DeleteBucketCorsInput{Bucket: aws.String(bucket)}, opt)
	case ConfigLifecycle:
		_, err = c.DeleteBucketLifecycle(ctx, &s3.DeleteBucketLifecycleInput{Bucket: aws.String(bucket)}, opt)
	case ConfigReplication:
		_, err = c.DeleteBucketReplication(ctx, &s3.DeleteBucketReplicationInput{Bucket: aws.String(bucket)}, opt)
	case ConfigInventory:
		err = saveInventory(ctx, c, opt, bucket, nil)
	case ConfigWebsite:
		_, err = c.DeleteBucketWebsite(ctx, &s3.DeleteBucketWebsiteInput{Bucket: aws.String(bucket)}, opt)
	case ConfigNotification:
		err = saveNotification(ctx, c, opt, bucket, &types.NotificationConfiguration{})
	default:
		return i18n.Errorf("알 수 없는 설정 종류: %s", kind)
	}
	if _, nerr := notConfigured(err); err != nil && nerr == nil {
		return nil // 이미 없는 설정
	}
	return err
}

func validateCORS(rules []types.CORSRule) error {
	if len(rules) == 0 {
		return i18n.New("\"CORSRules\"에 규칙이 하나도 없습니다. 설정을 지우려면 내용을 모두 지우고 저장하세요")
	}
	for i, r := range rules {
		if len(r.AllowedOrigins) == 0 {
			return i18n.Errorf("%d번째 규칙에 AllowedOrigins가 없습니다", i+1)
		}
		if len(r.AllowedMethods) == 0 {
			return i18n.Errorf("%d번째 규칙에 AllowedMethods가 없습니다", i+1)
		}
		for _, m := range r.AllowedMethods {
			switch m {
			case "GET", "PUT", "POST", "DELETE", "HEAD":
			default:
				return i18n.Errorf("%d번째 규칙의 AllowedMethods %q는 쓸 수 없습니다 (GET, PUT, POST, DELETE, HEAD)", i+1, m)
			}
		}
	}
	return nil
}

// normalizeLifecycle은 규칙을 검사하고, 필터가 없으면 버킷 전체 대상(빈 Prefix 필터)으로 채운다.
func normalizeLifecycle(rules []types.LifecycleRule) error {
	if len(rules) == 0 {
		return i18n.New("\"Rules\"에 규칙이 하나도 없습니다. 설정을 지우려면 내용을 모두 지우고 저장하세요")
	}
	for i := range rules {
		r := &rules[i]
		switch r.Status {
		case types.ExpirationStatusEnabled, types.ExpirationStatusDisabled:
		default:
			return i18n.Errorf("%d번째 규칙의 Status는 \"Enabled\" 또는 \"Disabled\"여야 합니다", i+1)
		}
		if r.Filter == nil && r.Prefix == nil {
			r.Filter = &types.LifecycleRuleFilter{Prefix: aws.String("")}
		}
		if r.Expiration == nil && len(r.Transitions) == 0 && r.NoncurrentVersionExpiration == nil &&
			len(r.NoncurrentVersionTransitions) == 0 && r.AbortIncompleteMultipartUpload == nil {
			return i18n.Errorf("%d번째 규칙에 동작(Expiration, Transitions, NoncurrentVersionExpiration 등)이 없습니다", i+1)
		}
	}
	return nil
}

// decodeStrict는 JSON을 읽는다. strict면 모르는 항목 이름을 오류로 알린다(오타 방지).
// 오류 메시지에는 줄 번호를 붙인다.
func decodeStrict(text string, v any, strict bool) error {
	dec := json.NewDecoder(strings.NewReader(text))
	if strict {
		dec.DisallowUnknownFields()
	}
	if err := dec.Decode(v); err != nil {
		return jsonError(text, err)
	}
	if dec.More() {
		return i18n.New("JSON 형식 오류: 최상위 값 뒤에 다른 내용이 있습니다")
	}
	return nil
}

func jsonError(text string, err error) error {
	var syn *json.SyntaxError
	if errors.As(err, &syn) {
		return i18n.Errorf("JSON 형식 오류 (%d번째 줄): %s", lineOf(text, syn.Offset), syn.Error())
	}
	var typ *json.UnmarshalTypeError
	if errors.As(err, &typ) {
		return i18n.Errorf("JSON 값 오류 (%d번째 줄): %q 항목에는 %s 값을 쓸 수 없습니다", lineOf(text, typ.Offset), typ.Field, typ.Value)
	}
	if msg := err.Error(); strings.HasPrefix(msg, "json: unknown field ") {
		return i18n.Errorf("알 수 없는 항목 %s (대소문자까지 정확히 써야 합니다)", strings.TrimPrefix(msg, "json: unknown field "))
	}
	if errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF) {
		return i18n.New("JSON 형식 오류: 내용이 중간에 끝났습니다")
	}
	return i18n.Errorf("JSON 오류: %w", err)
}

func lineOf(text string, offset int64) int {
	if offset > int64(len(text)) {
		offset = int64(len(text))
	}
	return strings.Count(text[:offset], "\n") + 1
}

// compactJSON은 SDK 구조체를 편집하기 좋은 JSON으로 만든다. 값이 없는 항목(null·빈 배열·빈 객체)은 뺀다.
func compactJSON(v any) (string, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var tree any
	if err := dec.Decode(&tree); err != nil {
		return "", err
	}
	out, err := json.MarshalIndent(prune(tree), "", "  ")
	if err != nil {
		return "", err
	}
	return string(out), nil
}

func prune(v any) any {
	switch x := v.(type) {
	case map[string]any:
		for k, e := range x {
			p := prune(e)
			if isEmpty(p) {
				delete(x, k)
			} else {
				x[k] = p
			}
		}
		return x
	case []any:
		out := x[:0]
		for _, e := range x {
			if p := prune(e); !isEmpty(p) {
				out = append(out, p)
			}
		}
		return out
	}
	return v
}

func isEmpty(v any) bool {
	switch x := v.(type) {
	case nil:
		return true
	case map[string]any:
		return len(x) == 0
	case []any:
		return len(x) == 0
	}
	return false
}
