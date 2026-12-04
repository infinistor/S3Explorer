package browser

import (
	"context"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/url"

	"github.com/aws/smithy-go"
	smithyhttp "github.com/aws/smithy-go/transport/http"

	"s3-explorer/internal/i18n"
)

// 사용자에게 보여 줄 메시지로 바꿀 S3 오류 코드
var apiErrorMessages = map[string]string{
	"AccessDenied":                 i18n.K("접근 권한이 없습니다"),
	"InvalidAccessKeyId":           i18n.K("Access Key가 올바르지 않습니다"),
	"SignatureDoesNotMatch":        i18n.K("Secret Key가 올바르지 않거나 서명이 일치하지 않습니다"),
	"NoSuchBucket":                 i18n.K("버킷을 찾을 수 없습니다"),
	"NoSuchKey":                    i18n.K("객체를 찾을 수 없습니다"),
	"NotFound":                     i18n.K("대상을 찾을 수 없습니다"),
	"RequestTimeTooSkewed":         i18n.K("PC 시간과 서버 시간 차이가 너무 큽니다"),
	"PermanentRedirect":            i18n.K("버킷이 다른 리전에 있습니다. Region 설정을 확인하세요"),
	"AuthorizationHeaderMalformed": i18n.K("Region 설정이 버킷 리전과 맞지 않습니다"),
	"BucketNotEmpty":               i18n.K("버킷이 비어 있지 않습니다. 먼저 안의 객체를 모두 삭제하세요"),
	"BucketAlreadyOwnedByYou":      i18n.K("이미 가지고 있는 버킷입니다"),
	"BucketAlreadyExists":          i18n.K("같은 이름의 버킷이 이미 있습니다 (버킷 이름은 전역에서 고유해야 합니다)"),
	"InvalidBucketName":            i18n.K("버킷 이름 형식이 올바르지 않습니다"),
	"TooManyBuckets":               i18n.K("만들 수 있는 버킷 수를 넘었습니다"),
	"InvalidTag":                   i18n.K("태그 형식이 올바르지 않습니다"),
	"NotImplemented":               i18n.K("이 스토리지가 지원하지 않는 기능입니다"),
	"EntityTooLarge":               i18n.K("객체가 너무 큽니다"),
	// 객체 소유권이 "ACL 사용 안 함"(BucketOwnerEnforced)일 때 ACL을 쓰거나, 소유자 외 권한이 남은 채 ACL을 끄려 할 때
	"InvalidBucketAclWithObjectOwnership": i18n.K("객체 소유권이 \"ACL 사용 안 함\"이면 버킷에 소유자 외의 ACL 권한을 둘 수 없습니다. ACL을 끄려면 권한을 먼저 private(소유자만)로 바꾸세요"),
	"AccessControlListNotSupported":       i18n.K("객체 소유권이 \"ACL 사용 안 함\"이라 이 버킷에서는 ACL을 쓸 수 없습니다. 권한은 버킷 정책으로 관리하세요"),
}

// Describe는 S3/네트워크 오류를 사용자에게 보여 줄 한국어 메시지로 바꾼다.
// 원래 코드와 메시지는 괄호 안에 남겨 문제 추적에 쓸 수 있게 한다.
func Describe(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.Canceled) {
		return i18n.New("요청이 취소되었습니다")
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return i18n.New("요청 시간이 초과되었습니다")
	}

	var apiErr smithy.APIError
	if errors.As(err, &apiErr) {
		code := apiErr.ErrorCode()
		msg := apiErr.ErrorMessage()
		if friendly, ok := apiErrorMessages[code]; ok {
			return fmt.Errorf("%s (%s)", i18n.T(friendly), code)
		}
		if msg != "" {
			return i18n.Errorf("S3 오류 %s: %s", code, msg)
		}
		var respErr *smithyhttp.ResponseError
		if errors.As(err, &respErr) {
			return i18n.Errorf("S3 오류 %s (HTTP %d)", code, respErr.HTTPStatusCode())
		}
		return i18n.Errorf("S3 오류 %s", code)
	}

	var unknownAuth x509.UnknownAuthorityError
	if errors.As(err, &unknownAuth) {
		return i18n.New("서버 인증서를 신뢰할 수 없습니다. 연결 설정에서 CA 인증서를 지정하거나 TLS 검증을 끄세요")
	}
	var hostErr x509.HostnameError
	if errors.As(err, &hostErr) {
		return i18n.Errorf("서버 인증서의 호스트 이름이 일치하지 않습니다 (%s)", hostErr.Host)
	}

	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		return i18n.Errorf("호스트를 찾을 수 없습니다: %s", dnsErr.Name)
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) && opErr.Op == "dial" {
		return i18n.Errorf("서버에 연결할 수 없습니다 (%v)", opErr.Err)
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		return i18n.Errorf("네트워크 오류: %v", urlErr.Err)
	}
	return err
}
