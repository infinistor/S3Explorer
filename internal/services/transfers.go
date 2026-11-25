package services

import (
	"context"

	"github.com/aws/aws-sdk-go-v2/service/s3"

	"s3-explorer/internal/browser"
	"s3-explorer/internal/settings"
	"s3-explorer/internal/transfer"
)

// TransferUpdateEvent는 전송 상태가 바뀔 때(최대 초당 4회) 발행되는 이벤트 이름이다.
const TransferUpdateEvent = "transfer:update"

// FilesDroppedEvent는 OS에서 파일을 창에 끌어다 놓았을 때 발행되는 이벤트 이름이다.
const FilesDroppedEvent = "files:dropped"

// NewTransferManager는 Backend의 클라이언트를 쓰는 전송 큐를 만든다.
func NewTransferManager(b *Backend, cfg *settings.Store, onUpdate func(transfer.Snapshot)) *transfer.Manager {
	resolve := func(ctx context.Context, profileID, bucket string) (*s3.Client, func(*s3.Options), error) {
		br, err := b.browserFor(ctx, profileID)
		if err != nil {
			return nil, nil, err
		}
		opt, err := br.RegionOption(ctx, bucket)
		if err != nil {
			return nil, nil, err
		}
		return br.Client(), opt, nil
	}
	return transfer.NewManager(resolve, cfg.Get, onUpdate)
}

// TransferService는 업로드·다운로드 큐 조작 기능을 제공한다.
type TransferService struct {
	m   *transfer.Manager
	cfg *settings.Store
}

func NewTransferService(m *transfer.Manager, cfg *settings.Store) *TransferService {
	return &TransferService{m: m, cfg: cfg}
}

// StartUpload는 로컬 파일·폴더 업로드를 시작하고 Batch ID를 반환한다.
func (s *TransferService) StartUpload(req transfer.UploadRequest) (string, error) {
	return s.m.StartUpload(req)
}

// StartDownload는 객체·폴더 다운로드를 시작하고 Batch ID를 반환한다. 저장 폴더는 다음 기본값으로 기억한다.
func (s *TransferService) StartDownload(req transfer.DownloadRequest) (string, error) {
	id, err := s.m.StartDownload(req)
	if err == nil {
		_, _ = s.cfg.Update(func(v *settings.Settings) { v.LastDownloadDir = req.DestDir })
	}
	return id, err
}

// Snapshot은 현재 전송 상태를 반환한다.
func (s *TransferService) Snapshot() transfer.Snapshot { return s.m.Snapshot() }

// Cancel은 Batch를 취소한다.
func (s *TransferService) Cancel(id string) error { return s.m.Cancel(id) }

// RetryFailed는 실패·취소된 항목을 다시 시도한다.
func (s *TransferService) RetryFailed(id string) error { return s.m.RetryFailed(id) }

// Remove는 끝난 Batch를 목록에서 지운다.
func (s *TransferService) Remove(id string) error { return s.m.Remove(id) }

// ClearFinished는 끝난 Batch를 모두 지운다.
func (s *TransferService) ClearFinished() { s.m.ClearFinished() }

// Failures는 Batch의 실패 항목을 반환한다.
func (s *TransferService) Failures(id string) ([]transfer.Failure, error) { return s.m.Failures(id) }

// SettingsService는 앱 설정을 읽고 쓴다.
type SettingsService struct {
	cfg *settings.Store
}

func NewSettingsService(cfg *settings.Store) *SettingsService { return &SettingsService{cfg: cfg} }

// Get은 현재 설정을 반환한다.
func (s *SettingsService) Get() settings.Settings { return s.cfg.Get() }

// Save는 설정을 저장하고 범위를 보정한 값을 반환한다.
func (s *SettingsService) Save(v settings.Settings) (settings.Settings, error) { return s.cfg.Save(v) }

// MultipartList는 미완료 멀티파트 업로드 목록이다.
type MultipartList struct {
	Uploads   []browser.MultipartUpload `json:"uploads"`
	Truncated bool                      `json:"truncated"`
}

// ListMultipartUploads는 버킷의 미완료 멀티파트 업로드 목록을 반환한다.
func (s *BrowserService) ListMultipartUploads(ctx context.Context, profileID, bucket string) (MultipartList, error) {
	br, err := s.b.browserFor(ctx, profileID)
	if err != nil {
		return MultipartList{}, err
	}
	ups, truncated, err := br.ListMultipartUploads(ctx, bucket)
	if err != nil {
		return MultipartList{}, browser.Describe(err)
	}
	return MultipartList{Uploads: ups, Truncated: truncated}, nil
}

// AbortMultipartUpload는 미완료 멀티파트 업로드를 취소한다.
func (s *BrowserService) AbortMultipartUpload(ctx context.Context, profileID, bucket, key, uploadID string) error {
	br, err := s.b.browserFor(ctx, profileID)
	if err != nil {
		return err
	}
	return browser.Describe(br.AbortMultipartUpload(ctx, bucket, key, uploadID))
}
