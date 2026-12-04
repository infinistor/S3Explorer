package objects

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"

	"s3-explorer/internal/i18n"
)

// 정적 웹 사이트 호스팅·이벤트 알림 설정 (JSON 편집, 형식은 AWS CLI 출력과 같음)

// websiteDocument는 get-bucket-website 출력 형식이다.
type websiteDocument struct {
	IndexDocument         *types.IndexDocument         `json:",omitempty"`
	ErrorDocument         *types.ErrorDocument         `json:",omitempty"`
	RedirectAllRequestsTo *types.RedirectAllRequestsTo `json:",omitempty"`
	RoutingRules          []types.RoutingRule          `json:",omitempty"`
}

// notificationDocument는 get-bucket-notification-configuration 출력 형식이다.
// EventBridgeConfiguration은 내용이 없는 객체({})라서 있으면 켜짐이다.
type notificationDocument struct {
	TopicConfigurations          []types.TopicConfiguration          `json:",omitempty"`
	QueueConfigurations          []types.QueueConfiguration          `json:",omitempty"`
	LambdaFunctionConfigurations []types.LambdaFunctionConfiguration `json:",omitempty"`
	EventBridgeConfiguration     *types.EventBridgeConfiguration     `json:",omitempty"`
}

func getWebsiteConfig(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string) (string, error) {
	res, err := c.GetBucketWebsite(ctx, &s3.GetBucketWebsiteInput{Bucket: aws.String(bucket)}, opt)
	if err != nil {
		return notConfigured(err)
	}
	doc := websiteDocument{IndexDocument: res.IndexDocument, ErrorDocument: res.ErrorDocument,
		RedirectAllRequestsTo: res.RedirectAllRequestsTo, RoutingRules: res.RoutingRules}
	if doc.IndexDocument == nil && doc.RedirectAllRequestsTo == nil {
		return "", nil
	}
	text, err := compactJSON(doc)
	if err != nil {
		return "", err
	}
	return dropEmptyStrings(text, "Protocol")
}

// dropEmptyStrings는 JSON에서 이름이 keys 중 하나이고 값이 빈 문자열인 항목을 뺀다.
// SDK의 enum 필드(예: Protocol)는 값이 없어도 ""로 직렬화되어 편집 화면에 불필요하게 보이기 때문이다.
func dropEmptyStrings(text string, keys ...string) (string, error) {
	dec := json.NewDecoder(strings.NewReader(text))
	dec.UseNumber()
	var tree any
	if err := dec.Decode(&tree); err != nil {
		return "", err
	}
	var walk func(v any)
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			for k, e := range x {
				if s, ok := e.(string); ok && s == "" {
					for _, name := range keys {
						if k == name {
							delete(x, k)
						}
					}
					continue
				}
				walk(e)
			}
		case []any:
			for _, e := range x {
				walk(e)
			}
		}
	}
	walk(prune(tree))
	out, err := json.MarshalIndent(tree, "", "  ")
	return string(out), err
}

func putWebsiteConfig(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, text string) error {
	var doc websiteDocument
	if err := decodeStrict(text, &doc, true); err != nil {
		return err
	}
	if err := validateWebsite(&doc); err != nil {
		return err
	}
	_, err := c.PutBucketWebsite(ctx, &s3.PutBucketWebsiteInput{Bucket: aws.String(bucket), WebsiteConfiguration: &types.WebsiteConfiguration{
		IndexDocument: doc.IndexDocument, ErrorDocument: doc.ErrorDocument,
		RedirectAllRequestsTo: doc.RedirectAllRequestsTo, RoutingRules: doc.RoutingRules,
	}}, opt)
	return err
}

// validateWebsite는 웹 사이트 설정을 검사한다.
// "모든 요청 리디렉션"(RedirectAllRequestsTo)과 "호스팅"(IndexDocument …)은 함께 쓸 수 없다.
func validateWebsite(doc *websiteDocument) error {
	validProtocol := func(p types.Protocol, where string) error {
		switch p {
		case "", types.ProtocolHttp, types.ProtocolHttps:
			return nil
		}
		return i18n.Errorf("%s의 Protocol은 \"http\" 또는 \"https\"여야 합니다", where)
	}
	if r := doc.RedirectAllRequestsTo; r != nil {
		if doc.IndexDocument != nil || doc.ErrorDocument != nil || len(doc.RoutingRules) > 0 {
			return i18n.New("RedirectAllRequestsTo(모든 요청 리디렉션)는 IndexDocument·ErrorDocument·RoutingRules와 함께 쓸 수 없습니다")
		}
		r.HostName = aws.String(strings.TrimSpace(aws.ToString(r.HostName)))
		if aws.ToString(r.HostName) == "" {
			return i18n.New("RedirectAllRequestsTo.HostName(리디렉션할 호스트 이름)이 필요합니다")
		}
		return validProtocol(r.Protocol, "RedirectAllRequestsTo")
	}
	if doc.IndexDocument == nil || strings.TrimSpace(aws.ToString(doc.IndexDocument.Suffix)) == "" {
		return i18n.New("IndexDocument.Suffix(인덱스 문서, 예: index.html)가 필요합니다")
	}
	suffix := strings.TrimSpace(aws.ToString(doc.IndexDocument.Suffix))
	if strings.Contains(suffix, "/") {
		return i18n.New("인덱스 문서 이름에는 / 를 쓸 수 없습니다 (예: index.html)")
	}
	doc.IndexDocument.Suffix = aws.String(suffix)
	if e := doc.ErrorDocument; e != nil {
		e.Key = aws.String(strings.TrimSpace(aws.ToString(e.Key)))
		if aws.ToString(e.Key) == "" {
			doc.ErrorDocument = nil
		}
	}
	for i, r := range doc.RoutingRules {
		if r.Redirect == nil {
			return i18n.Errorf("%d번째 라우팅 규칙에 Redirect가 없습니다", i+1)
		}
		if err := validProtocol(r.Redirect.Protocol, i18n.Sprintf("%d번째 라우팅 규칙", i+1)); err != nil {
			return err
		}
		if r.Redirect.ReplaceKeyWith != nil && r.Redirect.ReplaceKeyPrefixWith != nil {
			return i18n.Errorf("%d번째 라우팅 규칙: ReplaceKeyWith와 ReplaceKeyPrefixWith는 함께 쓸 수 없습니다", i+1)
		}
	}
	return nil
}

func getNotificationConfig(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string) (string, error) {
	res, err := c.GetBucketNotificationConfiguration(ctx, &s3.GetBucketNotificationConfigurationInput{Bucket: aws.String(bucket)}, opt)
	if err != nil {
		return notConfigured(err)
	}
	doc := notificationDocument{TopicConfigurations: res.TopicConfigurations, QueueConfigurations: res.QueueConfigurations,
		LambdaFunctionConfigurations: res.LambdaFunctionConfigurations}
	eventBridge := res.EventBridgeConfiguration != nil
	if len(doc.TopicConfigurations)+len(doc.QueueConfigurations)+len(doc.LambdaFunctionConfigurations) == 0 && !eventBridge {
		return "", nil
	}
	text, err := compactJSON(doc)
	if err != nil || !eventBridge {
		return text, err
	}
	// compactJSON은 빈 객체를 빼므로 EventBridgeConfiguration({})은 따로 넣는다.
	var m map[string]json.RawMessage
	if err := json.Unmarshal([]byte(text), &m); err != nil {
		return "", err
	}
	m["EventBridgeConfiguration"] = json.RawMessage("{}")
	out, err := json.MarshalIndent(m, "", "  ")
	return string(out), err
}

func putNotificationConfig(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, text string) error {
	var doc notificationDocument
	if err := decodeStrict(text, &doc, true); err != nil {
		return err
	}
	if err := validateNotification(&doc); err != nil {
		return err
	}
	return saveNotification(ctx, c, opt, bucket, &types.NotificationConfiguration{
		TopicConfigurations: doc.TopicConfigurations, QueueConfigurations: doc.QueueConfigurations,
		LambdaFunctionConfigurations: doc.LambdaFunctionConfigurations, EventBridgeConfiguration: doc.EventBridgeConfiguration,
	})
}

// saveNotification은 알림 설정 전체를 바꾼다. 빈 설정을 보내면 알림을 모두 끈다(S3에는 삭제 요청이 따로 없음).
func saveNotification(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, cfg *types.NotificationConfiguration) error {
	_, err := c.PutBucketNotificationConfiguration(ctx, &s3.PutBucketNotificationConfigurationInput{
		Bucket: aws.String(bucket), NotificationConfiguration: cfg,
	}, opt)
	return describeNotificationError(err)
}

// describeNotificationError는 AWS가 알림 대상을 확인하지 못했을 때 확인할 점을 알려 준다.
// AWS는 저장할 때 대상에 시험 메시지를 보내 보고, 실패하면 어떤 대상인지 없이 InvalidArgument만 돌려준다.
func describeNotificationError(err error) error {
	var apiErr smithy.APIError
	if err != nil && errors.As(err, &apiErr) && apiErr.ErrorCode() == "InvalidArgument" &&
		strings.Contains(apiErr.ErrorMessage(), "Unable to validate the following destination") {
		return i18n.New("알림 대상을 확인하지 못해 저장하지 않았습니다. ARN의 SNS 주제·SQS 대기열·Lambda 함수가 실제로 있는지, 버킷과 같은 리전인지, 대상의 정책(액세스 정책 또는 리소스 기반 정책)이 이 버킷에서 s3.amazonaws.com의 전송을 허용하는지 확인하세요 (InvalidArgument)")
	}
	return err
}

// validateNotification은 알림 대상마다 ARN·이벤트·필터를 검사한다.
func validateNotification(doc *notificationDocument) error {
	check := func(kind string, i int, arn *string, events []types.Event, f *types.NotificationConfigurationFilter) error {
		where := i18n.Sprintf("%s %d번째 설정", kind, i+1)
		if !strings.HasPrefix(strings.TrimSpace(aws.ToString(arn)), "arn:") {
			return i18n.Errorf("%s: 대상 ARN이 없거나 arn: 으로 시작하지 않습니다", where)
		}
		if len(events) == 0 {
			return i18n.Errorf("%s: Events(알림을 보낼 이벤트)가 하나도 없습니다", where)
		}
		for _, e := range events {
			if !strings.HasPrefix(string(e), "s3:") {
				return i18n.Errorf("%s: 이벤트 이름은 s3: 로 시작해야 합니다 (%s)", where, e)
			}
		}
		if f != nil && f.Key != nil {
			seen := map[string]bool{}
			for _, r := range f.Key.FilterRules {
				name := strings.ToLower(string(r.Name))
				if name != "prefix" && name != "suffix" {
					return i18n.Errorf("%s: 필터 이름은 \"prefix\" 또는 \"suffix\"여야 합니다 (%s)", where, r.Name)
				}
				if seen[name] {
					return i18n.Errorf("%s: %s 필터가 두 번 있습니다", where, name)
				}
				seen[name] = true
			}
		}
		return nil
	}
	for i, t := range doc.TopicConfigurations {
		if err := check(i18n.T("SNS 주제"), i, t.TopicArn, t.Events, t.Filter); err != nil {
			return err
		}
	}
	for i, q := range doc.QueueConfigurations {
		if err := check(i18n.T("SQS 대기열"), i, q.QueueArn, q.Events, q.Filter); err != nil {
			return err
		}
	}
	for i, l := range doc.LambdaFunctionConfigurations {
		if err := check(i18n.T("Lambda 함수"), i, l.LambdaFunctionArn, l.Events, l.Filter); err != nil {
			return err
		}
	}
	return nil
}

// ---- 버킷 정보 요약 ----

// BucketWebsite는 정적 웹 사이트 호스팅 설정의 요약이다.
type BucketWebsite struct {
	IndexDocument    string `json:"indexDocument"`
	ErrorDocument    string `json:"errorDocument"`
	RedirectHost     string `json:"redirectHost"`     // 모든 요청 리디렉션 대상 (이때 나머지는 비어 있음)
	RedirectProtocol string `json:"redirectProtocol"` // http / https / 빈 값(요청과 같음)
	RoutingRules     int    `json:"routingRules"`     // 라우팅(리디렉션) 규칙 수
}

// NotificationRule은 이벤트 알림 설정 하나의 요약이다.
type NotificationRule struct {
	ID     string   `json:"id"`
	Kind   string   `json:"kind"` // SNS / SQS / Lambda
	Arn    string   `json:"arn"`
	Events []string `json:"events"`
	Prefix string   `json:"prefix"`
	Suffix string   `json:"suffix"`
}

func summarizeWebsite(res *s3.GetBucketWebsiteOutput) (BucketWebsite, bool) {
	w := BucketWebsite{RoutingRules: len(res.RoutingRules)}
	if res.IndexDocument != nil {
		w.IndexDocument = aws.ToString(res.IndexDocument.Suffix)
	}
	if res.ErrorDocument != nil {
		w.ErrorDocument = aws.ToString(res.ErrorDocument.Key)
	}
	if r := res.RedirectAllRequestsTo; r != nil {
		w.RedirectHost = aws.ToString(r.HostName)
		w.RedirectProtocol = string(r.Protocol)
	}
	return w, w.IndexDocument != "" || w.RedirectHost != ""
}

func summarizeNotifications(res *s3.GetBucketNotificationConfigurationOutput) []NotificationRule {
	out := []NotificationRule{}
	add := func(kind string, id, arn *string, events []types.Event, f *types.NotificationConfigurationFilter) {
		n := NotificationRule{ID: aws.ToString(id), Kind: kind, Arn: aws.ToString(arn), Events: []string{}}
		for _, e := range events {
			n.Events = append(n.Events, string(e))
		}
		if f != nil && f.Key != nil {
			for _, r := range f.Key.FilterRules {
				switch strings.ToLower(string(r.Name)) {
				case "prefix":
					n.Prefix = aws.ToString(r.Value)
				case "suffix":
					n.Suffix = aws.ToString(r.Value)
				}
			}
		}
		out = append(out, n)
	}
	for _, t := range res.TopicConfigurations {
		add("SNS", t.Id, t.TopicArn, t.Events, t.Filter)
	}
	for _, q := range res.QueueConfigurations {
		add("SQS", q.Id, q.QueueArn, q.Events, q.Filter)
	}
	for _, l := range res.LambdaFunctionConfigurations {
		add("Lambda", l.Id, l.LambdaFunctionArn, l.Events, l.Filter)
	}
	return out
}
