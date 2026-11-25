// Package reqlog는 S3 요청·응답을 최근 몇 천 건까지 메모리에 기록한다 (요청 로그 뷰어용).
//
// 모든 S3 클라이언트에 Middleware를 붙이면, 재시도를 포함한 HTTP 시도마다 한 건씩 기록된다.
// 본문은 기록하지 않고, 서명·토큰·SSE-C 키 같은 민감한 값은 가린다.
package reqlog

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	awsmiddleware "github.com/aws/aws-sdk-go-v2/aws/middleware"
	"github.com/aws/smithy-go"
	"github.com/aws/smithy-go/middleware"
	smithyhttp "github.com/aws/smithy-go/transport/http"
)

// Capacity는 보관하는 최대 기록 수다. 넘으면 오래된 것부터 버린다.
const Capacity = 2000

// Entry는 HTTP 시도 하나의 기록이다.
type Entry struct {
	Seq        int64             `json:"seq"`
	Time       time.Time         `json:"time"`
	Profile    string            `json:"profile"`
	Operation  string            `json:"operation"` // 예: ListObjectsV2, PutObject
	Method     string            `json:"method"`
	URL        string            `json:"url"`
	Status     int               `json:"status"` // 응답이 없으면(네트워크 오류 등) 0
	DurationMs float64           `json:"durationMs"`
	ReqBytes   int64             `json:"reqBytes"`  // 요청 본문 크기 (모르면 -1)
	RespBytes  int64             `json:"respBytes"` // 응답 Content-Length (모르면 -1)
	RequestID  string            `json:"requestId"`
	ErrorCode  string            `json:"errorCode"`
	Error      string            `json:"error"`
	ReqHeader  map[string]string `json:"reqHeader"`
	RespHeader map[string]string `json:"respHeader"`
}

// Log는 기록 저장소다. 여러 고루틴에서 동시에 써도 된다.
type Log struct {
	mu      sync.Mutex
	entries []Entry // 원형 버퍼
	next    int
	full    bool
	seq     int64
}

// Default는 앱 전체가 쓰는 기록 저장소다.
var Default = New()

func New() *Log { return &Log{entries: make([]Entry, Capacity)} }

func (l *Log) add(e Entry) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.seq++
	e.Seq = l.seq
	l.entries[l.next] = e
	l.next = (l.next + 1) % len(l.entries)
	if l.next == 0 {
		l.full = true
	}
}

// Since는 seq보다 뒤의 기록을 오래된 순서로 반환한다. 0이면 보관 중인 전체다.
func (l *Log) Since(seq int64) []Entry {
	l.mu.Lock()
	defer l.mu.Unlock()
	var out []Entry
	n := l.next
	if l.full {
		n = len(l.entries)
	}
	start := 0
	if l.full {
		start = l.next
	}
	for i := 0; i < n; i++ {
		e := l.entries[(start+i)%len(l.entries)]
		if e.Seq > seq {
			out = append(out, e)
		}
	}
	return out
}

// Clear는 모든 기록을 지운다. 번호(Seq)는 이어서 매긴다.
func (l *Log) Clear() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.entries = make([]Entry, len(l.entries))
	l.next, l.full = 0, false
}

// Middleware는 S3 클라이언트 옵션(APIOptions)에 넣어 요청을 기록하는 함수를 만든다.
func Middleware(log *Log, profile string) func(*middleware.Stack) error {
	return func(stack *middleware.Stack) error {
		// 역직렬화 단계의 맨 앞: 서명이 끝난 실제 요청을 보고, 오류 해석까지 끝난 결과를 받는다. 재시도마다 다시 호출된다.
		return stack.Deserialize.Add(middleware.DeserializeMiddlewareFunc("S3ExplorerRequestLog",
			func(ctx context.Context, in middleware.DeserializeInput, next middleware.DeserializeHandler) (middleware.DeserializeOutput, middleware.Metadata, error) {
				start := time.Now()
				out, md, err := next.HandleDeserialize(ctx, in)
				e := Entry{
					Time:       start,
					Profile:    profile,
					Operation:  awsmiddleware.GetOperationName(ctx),
					DurationMs: float64(time.Since(start).Microseconds()) / 1000,
					ReqBytes:   -1,
					RespBytes:  -1,
				}
				if req, ok := in.Request.(*smithyhttp.Request); ok {
					e.Method = req.Method
					e.URL = maskURL(req.URL)
					e.ReqHeader = maskHeader(req.Header)
					if n, ok, _ := req.StreamLength(); ok {
						e.ReqBytes = n
					}
				}
				if resp, ok := out.RawResponse.(*smithyhttp.Response); ok && resp != nil {
					fillResponse(&e, resp.Response)
				}
				if err != nil {
					var re *smithyhttp.ResponseError
					if e.Status == 0 && errors.As(err, &re) && re.Response != nil {
						fillResponse(&e, re.Response.Response)
					}
					var apiErr smithy.APIError
					if errors.As(err, &apiErr) {
						e.ErrorCode = apiErr.ErrorCode()
						e.Error = apiErr.ErrorMessage()
					} else {
						e.Error = err.Error()
					}
				}
				log.add(e)
				return out, md, err
			}), middleware.Before)
	}
}

func fillResponse(e *Entry, r *http.Response) {
	if r == nil {
		return
	}
	e.Status = r.StatusCode
	e.RespHeader = maskHeader(r.Header)
	e.RespBytes = r.ContentLength
	e.RequestID = r.Header.Get("X-Amz-Request-Id")
}

var signatureRe = regexp.MustCompile(`Signature=[0-9a-fA-F]+`)

// 값 전체를 가릴 헤더 (소문자)
var secretHeaders = map[string]bool{
	"x-amz-security-token":                                  true,
	"x-amz-server-side-encryption-customer-key":             true,
	"x-amz-copy-source-server-side-encryption-customer-key": true,
	"cookie":              true,
	"proxy-authorization": true,
}

func maskHeader(h http.Header) map[string]string {
	if len(h) == 0 {
		return nil
	}
	out := make(map[string]string, len(h))
	keys := make([]string, 0, len(h))
	for k := range h {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		v := strings.Join(h.Values(k), ", ")
		lk := strings.ToLower(k)
		switch {
		case lk == "authorization":
			v = signatureRe.ReplaceAllString(v, "Signature=***")
		case secretHeaders[lk]:
			v = "***"
		}
		out[k] = v
	}
	return out
}

// maskURL은 미리 서명된 URL의 서명·토큰 값을 가린다.
func maskURL(u *url.URL) string {
	if u == nil {
		return ""
	}
	c := *u
	q := c.Query()
	changed := false
	for _, k := range []string{"X-Amz-Signature", "X-Amz-Security-Token", "Signature", "x-amz-security-token"} {
		if q.Has(k) {
			q.Set(k, "***")
			changed = true
		}
	}
	if changed {
		c.RawQuery = q.Encode()
	}
	return c.String()
}
