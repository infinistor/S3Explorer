// Package transfer는 업로드·다운로드 작업 큐를 관리한다. Wails에 의존하지 않는다.
//
// 사용자의 한 번의 요청(파일·폴더 여러 개)을 Batch 하나로 묶고, 폴더는 파일 단위 item으로 펼친다.
// item은 전역 워커 풀(동시 파일 수)에서 처리되고, 큰 파일은 파트 단위로 병렬 전송한다.
package transfer

import (
	"context"

	"github.com/aws/aws-sdk-go-v2/service/s3"

	"s3-explorer/internal/settings"
)

// Kind는 전송 방향이다.
type Kind string

const (
	KindUpload   Kind = "upload"
	KindDownload Kind = "download"
	KindCopy     Kind = "copy"   // 서버 측 복사
	KindMove     Kind = "move"   // 복사 후 원본 삭제 (이름 바꾸기 포함)
	KindDelete   Kind = "delete" // 객체·폴더 삭제
	// 폴더(prefix) 아래 모든 버전·삭제 표시 영구 삭제
	KindPurgeVersions Kind = "purgeVersions"
	// 스토리지 클래스 변경 (같은 키에 서버 측 복사)
	KindStorageClass Kind = "storageClass"
)

// State는 Batch·item의 상태다.
type State string

const (
	StatePreparing State = "preparing" // 폴더를 펼치는 중
	StateQueued    State = "queued"
	StateRunning   State = "running"
	StateCompleted State = "completed" // 모든 item이 성공 또는 건너뜀
	StateFailed    State = "failed"    // 하나 이상 실패
	StateCanceled  State = "canceled"
	StateSkipped   State = "skipped" // item 전용: 충돌 정책으로 건너뜀
)

// UploadRequest는 로컬 파일·폴더를 Bucket/Prefix 아래로 올리는 요청이다.
type UploadRequest struct {
	ProfileID string            `json:"profileId"`
	Bucket    string            `json:"bucket"`
	Prefix    string            `json:"prefix"` // "" 또는 "/"로 끝남
	Paths     []string          `json:"paths"`  // 로컬 파일 또는 폴더 경로
	Conflict  settings.Conflict `json:"conflict"`
}

// DownloadRequest는 객체·폴더(prefix)를 로컬 폴더로 내려받는 요청이다.
type DownloadRequest struct {
	ProfileID  string            `json:"profileId"`
	Bucket     string            `json:"bucket"`
	BasePrefix string            `json:"basePrefix"` // 현재 위치. 로컬 상대 경로 계산 기준
	Keys       []string          `json:"keys"`       // 객체 키 또는 "/"로 끝나는 폴더 prefix
	DestDir    string            `json:"destDir"`
	Conflict   settings.Conflict `json:"conflict"`
	// VersionID를 지정하면 객체의 해당 버전을 내려받는다. 이때 Keys는 객체 키 하나여야 한다.
	VersionID string `json:"versionId,omitempty"`
}

// CopyRequest는 복사·이동 요청이다. 같은 연결 안에서는 서버 측 복사를 하고,
// DstProfileID가 다른 연결이면 원본에서 받아 대상에 올린다(데이터가 이 PC를 거쳐 감).
// 대상 키 = DstPrefix + (원본 키에서 SrcBase를 뺀 나머지).
//
//   - 폴더 "a/photos/"를 "backup/"으로 복사: Keys=["a/photos/"], SrcBase="a/", DstPrefix="backup/" → "backup/photos/..."
//   - 이름 바꾸기 "a/x.txt" → "a/y.txt": Keys=["a/x.txt"], SrcBase="a/x.txt", DstPrefix="a/y.txt"
type CopyRequest struct {
	ProfileID string            `json:"profileId"`
	SrcBucket string            `json:"srcBucket"`
	SrcBase   string            `json:"srcBase"`
	Keys      []string          `json:"keys"` // 객체 키 또는 "/"로 끝나는 폴더 prefix
	DstBucket string            `json:"dstBucket"`
	DstPrefix string            `json:"dstPrefix"`
	Move      bool              `json:"move"`
	Conflict  settings.Conflict `json:"conflict"`
	// DstProfileID는 대상 연결이다. 비어 있으면 원본과 같은 연결.
	DstProfileID string `json:"dstProfileId,omitempty"`
}

// StorageClassRequest는 객체·폴더(prefix 재귀)의 스토리지 클래스를 바꾸는 요청이다.
type StorageClassRequest struct {
	ProfileID    string   `json:"profileId"`
	Bucket       string   `json:"bucket"`
	Keys         []string `json:"keys"`
	StorageClass string   `json:"storageClass"` // 예: STANDARD, STANDARD_IA, GLACIER_IR
}

// DeleteRequest는 객체·폴더(prefix 재귀) 삭제 요청이다.
type DeleteRequest struct {
	ProfileID string   `json:"profileId"`
	Bucket    string   `json:"bucket"`
	Keys      []string `json:"keys"`
}

// PurgeVersionsRequest는 폴더(prefix) 아래(하위 폴더 포함)의 모든 버전과 삭제 표시를 영구 삭제하는 요청이다.
// 되돌릴 수 없다. 버킷 전체(빈 prefix)는 받지 않는다.
type PurgeVersionsRequest struct {
	ProfileID string `json:"profileId"`
	Bucket    string `json:"bucket"`
	Prefix    string `json:"prefix"` // "/"로 끝나는 폴더
}

// FileProgress는 진행 중인 파일 하나의 상태다.
type FileProgress struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
	Done int64  `json:"done"`
}

// Batch는 화면에 보여 줄 전송 묶음 요약이다.
type Batch struct {
	ID        string `json:"id"`
	Kind      Kind   `json:"kind"`
	ProfileID string `json:"profileId"`
	Bucket    string `json:"bucket"`    // 업로드·다운로드·삭제 대상 또는 복사·이동 원본 버킷
	DstBucket string `json:"dstBucket"` // 복사·이동 대상 버킷
	// DstProfileID는 다른 연결로 복사·이동할 때의 대상 연결이다(같은 연결이면 비어 있음).
	DstProfileID string         `json:"dstProfileId"`
	Prefix       string         `json:"prefix"` // 업로드 대상 prefix 또는 다운로드 기준 prefix
	Title        string         `json:"title"`  // 예: "photos 외 2개"
	Target       string         `json:"target"` // 예: "dev-bucket/photos/" 또는 "C:\Downloads"
	State        State          `json:"state"`
	Total        int            `json:"total"`
	Completed    int            `json:"completed"`
	Failed       int            `json:"failed"`
	Skipped      int            `json:"skipped"`
	Canceled     int            `json:"canceled"`
	TotalBytes   int64          `json:"totalBytes"`
	DoneBytes    int64          `json:"doneBytes"`
	BytesPerSec  float64        `json:"bytesPerSec"`
	FilesPerSec  float64        `json:"filesPerSec"`
	CreatedAt    string         `json:"createdAt"`
	FinishedAt   string         `json:"finishedAt"`
	Error        string         `json:"error"` // 펼치기 단계 오류 등
	Current      []FileProgress `json:"current"`
}

// Snapshot은 전체 전송 상태다. 최근 Batch가 앞에 온다.
type Snapshot struct {
	Batches []Batch `json:"batches"`
	Active  int     `json:"active"` // 진행 중(준비·대기·실행) Batch 수
}

// Failure는 실패한 item 하나다.
type Failure struct {
	Key   string `json:"key"`
	Local string `json:"local"`
	Error string `json:"error"`
}

// ClientResolver는 프로필과 버킷에 맞는 S3 클라이언트와 요청 옵션(리전 등)을 반환한다.
type ClientResolver func(ctx context.Context, profileID, bucket string) (*s3.Client, func(*s3.Options), error)
