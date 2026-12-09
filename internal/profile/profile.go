// Package profile은 S3 연결 프로필을 저장·조회한다.
//
// 프로필 본문은 사용자 설정 디렉터리의 JSON 파일에 저장하고,
// Secret Access Key는 SecretStore(기본: OS 키체인)에만 저장한다.
package profile

import (
	"net/url"
	"strings"

	"s3-explorer/internal/i18n"
)

// Kind는 연결 대상 종류다.
type Kind string

const (
	KindAWS        Kind = "aws"        // AWS S3
	KindCompatible Kind = "compatible" // S3 호환 스토리지
)

// AuthMode는 자격 증명을 얻는 방식이다.
type AuthMode string

const (
	AuthKeys       AuthMode = "keys"       // Access Key + Secret Key 직접 입력
	AuthAWSProfile AuthMode = "awsProfile" // ~/.aws 의 프로필 참조
)

// ChecksumMode는 요청 체크섬 계산 정책이다.
type ChecksumMode string

const (
	// ChecksumWhenRequired는 API가 요구할 때만 체크섬을 계산한다. 호환 스토리지 기본값.
	ChecksumWhenRequired ChecksumMode = "whenRequired"
	// ChecksumWhenSupported는 지원되는 모든 요청에 체크섬을 계산한다. 2025년 이후 SDK 기본값.
	ChecksumWhenSupported ChecksumMode = "whenSupported"
)

// ProxyMode는 HTTP 프록시 사용 방식이다.
type ProxyMode string

const (
	ProxySystem ProxyMode = "system" // 환경 변수(HTTPS_PROXY 등) 사용
	ProxyNone   ProxyMode = "none"   // 프록시 사용 안 함
	ProxyCustom ProxyMode = "custom" // ProxyURL 사용
)

// DefaultRegion은 Region이 비어 있을 때 쓰는 값이다.
const DefaultRegion = "us-east-1"

// Profile은 하나의 S3 연결 설정이다. Secret Key는 포함하지 않는다.
type Profile struct {
	ID                 string       `json:"id"`
	Name               string       `json:"name"`
	Kind               Kind         `json:"kind"`
	Endpoint           string       `json:"endpoint"`
	Region             string       `json:"region"`
	PathStyle          bool         `json:"pathStyle"`
	AuthMode           AuthMode     `json:"authMode"`
	AccessKeyID        string       `json:"accessKeyId"`
	AWSProfile         string       `json:"awsProfile"`
	InsecureSkipVerify bool         `json:"insecureSkipVerify"`
	CACertPath         string       `json:"caCertPath"`
	ChecksumMode       ChecksumMode `json:"checksumMode"`
	ProxyMode          ProxyMode    `json:"proxyMode"`
	ProxyURL           string       `json:"proxyUrl"`
	// Folder는 사이드바에서 이 연결을 묶는 폴더 이름이다. 비어 있으면 폴더 밖에 둔다.
	Folder string `json:"folder"`
}

// ErrNotFound는 해당 ID의 프로필이 없을 때 반환된다.
var ErrNotFound = i18n.Lazy("연결 프로필을 찾을 수 없습니다")

// Normalize는 공백 제거와 기본값 채우기를 한다.
func (p *Profile) Normalize() {
	p.Name = strings.TrimSpace(p.Name)
	p.Endpoint = strings.TrimRight(strings.TrimSpace(p.Endpoint), "/")
	p.Region = strings.TrimSpace(p.Region)
	p.AccessKeyID = strings.TrimSpace(p.AccessKeyID)
	p.AWSProfile = strings.TrimSpace(p.AWSProfile)
	p.CACertPath = strings.TrimSpace(p.CACertPath)
	p.ProxyURL = strings.TrimSpace(p.ProxyURL)
	p.Folder = strings.TrimSpace(p.Folder)

	if p.Kind == "" {
		p.Kind = KindCompatible
	}
	p.Endpoint = WithScheme(p.Endpoint, p.Kind)
	if p.AuthMode == "" {
		p.AuthMode = AuthKeys
	}
	if p.ChecksumMode == "" {
		p.ChecksumMode = ChecksumWhenRequired
	}
	if p.ProxyMode == "" {
		p.ProxyMode = ProxySystem
	}
	if p.Region == "" && p.AuthMode == AuthKeys {
		p.Region = DefaultRegion
	}
}

// WithScheme은 스킴 없이 입력한 endpoint 앞에 http:// 또는 https://를 붙인다.
// 포트가 443이거나 AWS S3면 https, 그 밖에는 http를 쓴다. 이미 스킴이 있으면 그대로 둔다.
func WithScheme(endpoint string, kind Kind) string {
	if endpoint == "" || strings.Contains(endpoint, "://") {
		return endpoint
	}
	scheme := "http"
	if kind == KindAWS {
		scheme = "https"
	}
	if u, err := url.Parse("//" + endpoint); err == nil && u.Port() == "443" {
		scheme = "https"
	}
	return scheme + "://" + endpoint
}

// Validate는 저장 전에 필수 값과 형식을 검사한다. Normalize 이후에 호출한다.
func (p *Profile) Validate() error {
	if p.Name == "" {
		return i18n.New("이름을 입력하세요")
	}
	switch p.Kind {
	case KindAWS, KindCompatible:
	default:
		return i18n.Errorf("알 수 없는 연결 유형: %q", p.Kind)
	}
	if p.Kind == KindCompatible && p.Endpoint == "" {
		return i18n.New("S3 호환 스토리지는 Endpoint URL이 필요합니다")
	}
	if p.Endpoint != "" {
		u, err := url.Parse(p.Endpoint)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return i18n.New("Endpoint URL은 http:// 또는 https:// 로 시작해야 합니다")
		}
	}
	switch p.AuthMode {
	case AuthKeys:
		if p.AccessKeyID == "" {
			return i18n.New("Access Key를 입력하세요")
		}
	case AuthAWSProfile:
		if p.AWSProfile == "" {
			return i18n.New("AWS 프로필 이름을 선택하세요")
		}
	default:
		return i18n.Errorf("알 수 없는 인증 방식: %q", p.AuthMode)
	}
	switch p.ChecksumMode {
	case ChecksumWhenRequired, ChecksumWhenSupported:
	default:
		return i18n.Errorf("알 수 없는 체크섬 모드: %q", p.ChecksumMode)
	}
	switch p.ProxyMode {
	case ProxySystem, ProxyNone:
	case ProxyCustom:
		u, err := url.Parse(p.ProxyURL)
		if err != nil || u.Scheme == "" || u.Host == "" {
			return i18n.New("프록시 URL 형식이 올바르지 않습니다 (예: http://proxy:3128)")
		}
	default:
		return i18n.Errorf("알 수 없는 프록시 모드: %q", p.ProxyMode)
	}
	return nil
}
