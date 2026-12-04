// Package s3client는 연결 프로필로부터 aws-sdk-go-v2 S3 클라이언트를 만든다.
//
// S3 호환 스토리지를 위해 endpoint, path-style, HTTP/HTTPS, 사용자 CA, TLS 검증 생략,
// 프록시, 체크섬 정책을 프로필 단위로 적용한다.
package s3client

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"net"
	"net/http"
	"net/url"
	"os"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	awshttp "github.com/aws/aws-sdk-go-v2/aws/transport/http"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	"s3-explorer/internal/i18n"
	"s3-explorer/internal/profile"
	"s3-explorer/internal/reqlog"
)

const appID = "S3Explorer"

// New는 프로필과 Secret Key로 S3 클라이언트를 만든다.
// AuthKeys 방식이면 secret이 필요하고, AuthAWSProfile 방식이면 무시한다.
func New(ctx context.Context, p profile.Profile, secret string) (*s3.Client, error) {
	hc, err := newHTTPClient(p)
	if err != nil {
		return nil, err
	}

	var cfg aws.Config
	switch p.AuthMode {
	case profile.AuthKeys:
		if secret == "" {
			return nil, i18n.New("Secret Key가 없습니다. 연결 설정에서 다시 입력하세요")
		}
		// 사용자의 ~/.aws 설정이나 AWS_* 환경 변수가 섞이지 않도록 직접 구성한다.
		cfg = aws.Config{
			Region:      regionOrDefault(p.Region),
			Credentials: aws.NewCredentialsCache(credentials.NewStaticCredentialsProvider(p.AccessKeyID, secret, "")),
			HTTPClient:  hc,
			AppID:       appID,
		}
	case profile.AuthAWSProfile:
		opts := []func(*config.LoadOptions) error{
			config.WithSharedConfigProfile(p.AWSProfile),
			config.WithHTTPClient(hc),
			config.WithAppID(appID),
		}
		if p.Region != "" {
			opts = append(opts, config.WithRegion(p.Region))
		}
		cfg, err = config.LoadDefaultConfig(ctx, opts...)
		if err != nil {
			return nil, i18n.Errorf("AWS 프로필 %q 로드 실패: %w", p.AWSProfile, err)
		}
		if cfg.Region == "" {
			cfg.Region = profile.DefaultRegion
		}
	default:
		return nil, i18n.Errorf("알 수 없는 인증 방식: %q", p.AuthMode)
	}

	client := s3.NewFromConfig(cfg, func(o *s3.Options) {
		if p.Endpoint != "" {
			o.BaseEndpoint = aws.String(p.Endpoint)
		}
		o.UsePathStyle = p.PathStyle
		o.APIOptions = append(o.APIOptions, reqlog.Middleware(reqlog.Default, p.Name)) // 요청 로그 뷰어용 기록
		if p.ChecksumMode == profile.ChecksumWhenSupported {
			o.RequestChecksumCalculation = aws.RequestChecksumCalculationWhenSupported
			o.ResponseChecksumValidation = aws.ResponseChecksumValidationWhenSupported
		} else {
			o.RequestChecksumCalculation = aws.RequestChecksumCalculationWhenRequired
			o.ResponseChecksumValidation = aws.ResponseChecksumValidationWhenRequired
		}
	})
	return client, nil
}

func regionOrDefault(r string) string {
	if r == "" {
		return profile.DefaultRegion
	}
	return r
}

func newHTTPClient(p profile.Profile) (*awshttp.BuildableClient, error) {
	var tlsCfg *tls.Config
	if p.InsecureSkipVerify || p.CACertPath != "" {
		tlsCfg = &tls.Config{MinVersion: tls.VersionTLS12}
		if p.InsecureSkipVerify {
			tlsCfg.InsecureSkipVerify = true //nolint:gosec // 사용자가 프로필에서 명시적으로 켠 경우만
		}
		if p.CACertPath != "" {
			pem, err := os.ReadFile(p.CACertPath)
			if err != nil {
				return nil, i18n.Errorf("CA 인증서 파일을 읽을 수 없습니다: %w", err)
			}
			pool, err := x509.SystemCertPool()
			if err != nil || pool == nil {
				pool = x509.NewCertPool()
			}
			if !pool.AppendCertsFromPEM(pem) {
				return nil, i18n.New("CA 인증서 파일에서 PEM 인증서를 찾지 못했습니다")
			}
			tlsCfg.RootCAs = pool
		}
	}

	var proxy func(*http.Request) (*url.URL, error)
	switch p.ProxyMode {
	case profile.ProxyNone:
		proxy = nil
	case profile.ProxyCustom:
		u, err := url.Parse(p.ProxyURL)
		if err != nil {
			return nil, i18n.Errorf("프록시 URL 오류: %w", err)
		}
		proxy = http.ProxyURL(u)
	default:
		proxy = http.ProxyFromEnvironment
	}

	return awshttp.NewBuildableClient().
		WithDialerOptions(func(d *net.Dialer) { d.Timeout = 10 * time.Second }).
		WithTransportOptions(func(tr *http.Transport) {
			tr.Proxy = proxy
			if tlsCfg != nil {
				tr.TLSClientConfig = tlsCfg
			}
			tr.MaxIdleConnsPerHost = 64
		}), nil
}

// Cache는 프로필 ID별로 만든 클라이언트를 재사용한다.
type Cache struct {
	mu      sync.Mutex
	clients map[string]*s3.Client
}

func NewCache() *Cache { return &Cache{clients: map[string]*s3.Client{}} }

// Get은 캐시된 클라이언트를 반환하고, 없으면 build로 만들어 저장한다.
func (c *Cache) Get(id string, build func() (*s3.Client, error)) (*s3.Client, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if cl, ok := c.clients[id]; ok {
		return cl, nil
	}
	cl, err := build()
	if err != nil {
		return nil, err
	}
	c.clients[id] = cl
	return cl, nil
}

// Invalidate는 프로필이 바뀌거나 삭제됐을 때 캐시를 비운다.
func (c *Cache) Invalidate(id string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.clients, id)
}
