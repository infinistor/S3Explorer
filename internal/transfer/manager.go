package transfer

import (
	"context"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"

	"s3-explorer/internal/i18n"
	"s3-explorer/internal/settings"
)

const (
	tickInterval   = 250 * time.Millisecond
	maxBatches     = 100  // 보관할 Batch 수 (끝난 것부터 정리)
	maxFailureList = 1000 // Failures()로 돌려줄 최대 개수
)

// item은 파일 하나의 전송 작업이다.
type item struct {
	b     *batch
	key   string // S3 키 (복사·이동이면 대상 키)
	src   string // 복사·이동의 원본 키
	ver   string // 다운로드: 내려받을 버전 ID (비어 있으면 현재 버전), 버전 영구 삭제: 지울 버전 ID
	local string // 로컬 경로
	size  int64
	mtime time.Time // 다운로드 시 로컬 파일 수정 시각으로 설정 (0이면 생략)
	dir   bool      // 업로드: 빈 폴더 표시 객체("dir/"), 다운로드: 빈 폴더 생성

	done  atomic.Int64
	state State
	err   string
}

func (it *item) name() string {
	switch it.b.kind {
	case KindUpload:
		return filepath.Base(it.local)
	case KindCopy, KindMove:
		return path.Base(strings.TrimSuffix(it.src, "/"))
	}
	return path.Base(strings.TrimSuffix(it.key, "/"))
}

type batch struct {
	Batch // 요약 필드 (mu 보호)

	kind     Kind
	conflict settings.Conflict

	dstBucket    string   // 복사·이동 대상 버킷
	dstProfile   string   // 복사·이동 대상 연결 (같은 연결이면 ProfileID와 같음)
	storageClass string   // 스토리지 클래스 변경 대상 클래스
	folders      []string // 요청에 포함된 폴더 prefix (삭제·이동 후 빈 폴더 정리용)
	ctx          context.Context
	cancel       context.CancelFunc
	items        []*item

	running map[*item]struct{}

	// 속도 계산
	lastBytes int64
	lastFiles int
	lastTime  time.Time
}

// Manager는 전송 큐다.
type Manager struct {
	resolve  ClientResolver
	settings func() settings.Settings
	mem      *memBudget // 연결 사이 복사 버퍼 메모리 한도
	onUpdate func(Snapshot)

	mu      sync.Mutex
	batches []*batch // 생성 순
	pending []*item
	running int
	dirty   bool
	wake    chan struct{}

	stop chan struct{}
	once sync.Once
}

// NewManager는 Manager를 만들고 디스패처·상태 알림 고루틴을 시작한다.
// onUpdate는 상태가 바뀌었을 때 최대 초당 4회 호출된다(nil 가능).
func NewManager(resolve ClientResolver, cfg func() settings.Settings, onUpdate func(Snapshot)) *Manager {
	m := &Manager{
		resolve:  resolve,
		settings: cfg,
		mem:      newMemBudget(streamBudgetMiB),
		onUpdate: onUpdate,
		wake:     make(chan struct{}, 1),
		stop:     make(chan struct{}),
	}
	go m.dispatch()
	go m.ticker()
	return m
}

// Close는 모든 전송을 취소하고 고루틴을 멈춘다.
func (m *Manager) Close() {
	m.once.Do(func() {
		m.mu.Lock()
		for _, b := range m.batches {
			b.cancel()
		}
		m.mu.Unlock()
		close(m.stop)
	})
}

func (m *Manager) signal() {
	select {
	case m.wake <- struct{}{}:
	default:
	}
}

// newBatch는 Batch를 등록한다. 호출자는 이후 items를 채우고 enqueue한다.
func (m *Manager) newBatch(kind Kind, profileID, bucket, prefix, title, target string) *batch {
	ctx, cancel := context.WithCancel(context.Background())
	b := &batch{
		Batch: Batch{
			ID: uuid.NewString(), Kind: kind, ProfileID: profileID, Bucket: bucket, Prefix: prefix,
			Title: title, Target: target, State: StatePreparing, CreatedAt: now(),
		},
		kind: kind, ctx: ctx, cancel: cancel, running: map[*item]struct{}{},
	}
	m.mu.Lock()
	m.batches = append(m.batches, b)
	m.trimLocked()
	m.dirty = true
	m.mu.Unlock()
	return b
}

// enqueue는 펼치기가 끝난 Batch의 item을 큐에 넣는다.
// 삭제 Batch는 워커 풀 대신 일괄 삭제 고루틴에서 처리한다.
func (m *Manager) enqueue(b *batch, items []*item, prepErr error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b.items = items
	b.Total = len(items)
	for _, it := range items {
		it.state = StateQueued
		b.TotalBytes += it.size
	}
	if prepErr != nil {
		b.Error = prepErr.Error()
	}
	switch {
	case b.ctx.Err() != nil:
		for _, it := range items {
			it.state = StateCanceled
		}
		b.Canceled = len(items)
		m.finishLocked(b)
	case isDeleteKind(b.kind):
		// 항목이 0개여도 빈 폴더 정리를 위해 실행한다
		b.State = StateRunning
		b.lastTime = time.Now()
		go m.runDelete(b, items)
	case len(items) == 0:
		m.finishLocked(b)
	default:
		b.State = StateQueued
		b.lastTime = time.Now()
		m.pending = append(m.pending, items...)
	}
	m.dirty = true
	m.signal()
}

func (m *Manager) dispatch() {
	for {
		select {
		case <-m.stop:
			return
		case <-m.wake:
		}
		for {
			m.mu.Lock()
			limit := m.settings().FileConcurrency
			if m.running >= limit || len(m.pending) == 0 {
				m.mu.Unlock()
				break
			}
			it := m.pending[0]
			m.pending = m.pending[1:]
			b := it.b
			if b.ctx.Err() != nil {
				it.state = StateCanceled
				b.Canceled++
				m.maybeFinishLocked(b)
				m.dirty = true
				m.mu.Unlock()
				continue
			}
			m.running++
			it.state = StateRunning
			b.running[it] = struct{}{}
			if b.State == StateQueued {
				b.State = StateRunning
			}
			m.dirty = true
			m.mu.Unlock()

			go m.run(it)
		}
	}
}

func (m *Manager) run(it *item) {
	b := it.b
	cfg := m.settings()
	var skipped bool
	var err error
	switch b.kind {
	case KindUpload:
		skipped, err = m.upload(b.ctx, it, cfg)
	case KindDownload:
		skipped, err = m.download(b.ctx, it, cfg)
	case KindCopy, KindMove:
		skipped, err = m.copyItem(b.ctx, it, cfg)
	case KindStorageClass:
		skipped, err = m.changeClass(b.ctx, it, cfg)
	}

	m.mu.Lock()
	m.running--
	delete(b.running, it)
	switch {
	case err == nil && skipped:
		it.state = StateSkipped
		b.Skipped++
	case err == nil:
		it.state = StateCompleted
		it.done.Store(it.size)
		b.Completed++
	case b.ctx.Err() != nil:
		it.state = StateCanceled
		b.Canceled++
	default:
		it.state = StateFailed
		it.err = describe(err)
		b.Failed++
	}
	// 폴더 이동의 마지막 item이면, 끝났다고 알리기 전에 원본 위치의 빈 폴더를 정리한다
	if b.kind == KindMove && len(b.folders) > 0 && b.Completed+b.Failed+b.Skipped+b.Canceled >= b.Total && b.Failed == 0 && b.ctx.Err() == nil {
		keys := b.completedKeysLocked(true)
		m.mu.Unlock()
		m.cleanupFolders(b, keys)
		m.mu.Lock()
	}
	m.maybeFinishLocked(b)
	m.dirty = true
	m.mu.Unlock()
	m.signal()
}

// completedKeysLocked는 완료된 item의 키(src=true면 원본 키)를 반환한다.
func (b *batch) completedKeysLocked(src bool) []string {
	var out []string
	for _, it := range b.items {
		if it.state == StateCompleted {
			if src {
				out = append(out, it.src)
			} else {
				out = append(out, it.key)
			}
		}
	}
	return out
}

func (m *Manager) maybeFinishLocked(b *batch) {
	if b.Completed+b.Failed+b.Skipped+b.Canceled >= b.Total {
		m.finishLocked(b)
	}
}

func (m *Manager) finishLocked(b *batch) {
	switch {
	case b.Canceled > 0 && b.ctx.Err() != nil:
		b.State = StateCanceled
	case b.Failed > 0 || b.Error != "":
		b.State = StateFailed
	default:
		b.State = StateCompleted
	}
	b.FinishedAt = now()
	b.BytesPerSec, b.FilesPerSec = 0, 0
}

func isActive(s State) bool {
	return s == StatePreparing || s == StateQueued || s == StateRunning
}

// Cancel은 Batch의 대기·진행 중인 전송을 취소한다.
func (m *Manager) Cancel(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	b := m.findLocked(id)
	if b == nil {
		return errNoBatch
	}
	b.cancel()
	m.dirty = true
	m.signal() // 대기 중 item을 디스패처가 정리하도록
	return nil
}

// RetryFailed는 실패·취소된 item을 다시 큐에 넣는다.
func (m *Manager) RetryFailed(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	b := m.findLocked(id)
	if b == nil {
		return errNoBatch
	}
	if isActive(b.State) {
		return i18n.New("진행 중인 전송은 다시 시도할 수 없습니다")
	}
	var retry []*item
	for _, it := range b.items {
		if it.state == StateFailed || it.state == StateCanceled {
			it.state = StateQueued
			it.err = ""
			it.done.Store(0)
			retry = append(retry, it)
		}
	}
	if len(retry) == 0 {
		return i18n.New("다시 시도할 항목이 없습니다")
	}
	b.ctx, b.cancel = context.WithCancel(context.Background())
	b.Failed, b.Canceled = 0, 0
	b.Error = ""
	b.State = StateQueued
	b.FinishedAt = ""
	b.lastTime = time.Now()
	b.lastBytes = m.doneBytesLocked(b)
	b.lastFiles = b.Completed + b.Skipped
	if isDeleteKind(b.kind) {
		b.State = StateRunning
		go m.runDelete(b, retry)
	} else {
		m.pending = append(m.pending, retry...)
	}
	m.dirty = true
	m.signal()
	return nil
}

// Remove는 끝난 Batch를 목록에서 지운다.
func (m *Manager) Remove(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i, b := range m.batches {
		if b.ID == id {
			if isActive(b.State) {
				return i18n.New("진행 중인 전송은 목록에서 지울 수 없습니다")
			}
			m.batches = append(m.batches[:i], m.batches[i+1:]...)
			m.dirty = true
			return nil
		}
	}
	return errNoBatch
}

// ClearFinished는 끝난 Batch를 모두 지운다.
func (m *Manager) ClearFinished() {
	m.mu.Lock()
	defer m.mu.Unlock()
	keep := m.batches[:0]
	for _, b := range m.batches {
		if isActive(b.State) {
			keep = append(keep, b)
		}
	}
	m.batches = keep
	m.dirty = true
}

// Failures는 실패한 item 목록을 반환한다.
func (m *Manager) Failures(id string) ([]Failure, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b := m.findLocked(id)
	if b == nil {
		return nil, errNoBatch
	}
	out := []Failure{}
	for _, it := range b.items {
		if it.state == StateFailed {
			key := it.key
			if b.kind == KindPurgeVersions && it.ver != "" {
				key += " (" + it.ver + ")"
			}
			out = append(out, Failure{Key: key, Local: it.local, Error: it.err})
			if len(out) >= maxFailureList {
				break
			}
		}
	}
	return out, nil
}

// ActiveCount는 진행 중인 Batch 수다.
func (m *Manager) ActiveCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := 0
	for _, b := range m.batches {
		if isActive(b.State) {
			n++
		}
	}
	return n
}

// Snapshot은 현재 상태를 반환한다.
func (m *Manager) Snapshot() Snapshot {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.snapshotLocked()
}

func (m *Manager) snapshotLocked() Snapshot {
	s := Snapshot{Batches: make([]Batch, 0, len(m.batches))}
	for i := len(m.batches) - 1; i >= 0; i-- {
		b := m.batches[i]
		v := b.Batch
		v.DoneBytes = m.doneBytesLocked(b)
		v.Current = make([]FileProgress, 0, len(b.running))
		for it := range b.running {
			v.Current = append(v.Current, FileProgress{Name: it.name(), Size: it.size, Done: min(it.done.Load(), it.size)})
		}
		sort.Slice(v.Current, func(i, j int) bool { return v.Current[i].Name < v.Current[j].Name })
		if isActive(v.State) {
			s.Active++
		}
		s.Batches = append(s.Batches, v)
	}
	return s
}

func (m *Manager) doneBytesLocked(b *batch) int64 {
	var n int64
	for _, it := range b.items {
		switch it.state {
		case StateCompleted, StateSkipped:
			n += it.size
		case StateRunning:
			n += min(it.done.Load(), it.size)
		}
	}
	return n
}

func (m *Manager) ticker() {
	t := time.NewTicker(tickInterval)
	defer t.Stop()
	for {
		select {
		case <-m.stop:
			return
		case <-t.C:
		}
		m.mu.Lock()
		hasRunning := false
		nowT := time.Now()
		for _, b := range m.batches {
			if b.State != StateRunning {
				continue
			}
			hasRunning = true
			done := m.doneBytesLocked(b)
			files := b.Completed + b.Skipped
			if dt := nowT.Sub(b.lastTime).Seconds(); dt > 0 {
				b.BytesPerSec = ema(b.BytesPerSec, float64(done-b.lastBytes)/dt)
				b.FilesPerSec = ema(b.FilesPerSec, float64(files-b.lastFiles)/dt)
			}
			b.lastBytes, b.lastFiles, b.lastTime = done, files, nowT
		}
		if !m.dirty && !hasRunning {
			m.mu.Unlock()
			continue
		}
		m.dirty = false
		snap := m.snapshotLocked()
		m.mu.Unlock()
		if m.onUpdate != nil {
			m.onUpdate(snap)
		}
	}
}

func (m *Manager) findLocked(id string) *batch {
	for _, b := range m.batches {
		if b.ID == id {
			return b
		}
	}
	return nil
}

// trimLocked는 오래된 끝난 Batch부터 지워 maxBatches 이하로 유지한다.
func (m *Manager) trimLocked() {
	for len(m.batches) > maxBatches {
		removed := false
		for i, b := range m.batches {
			if !isActive(b.State) {
				m.batches = append(m.batches[:i], m.batches[i+1:]...)
				removed = true
				break
			}
		}
		if !removed {
			return
		}
	}
}

var errNoBatch = i18n.Lazy("전송 항목을 찾을 수 없습니다")

func now() string { return time.Now().UTC().Format(time.RFC3339) }

// ema는 속도 표시가 출렁이지 않도록 지수 이동 평균을 낸다.
func ema(prev, inst float64) float64 {
	if prev == 0 {
		return inst
	}
	return 0.7*prev + 0.3*inst
}

// titleFor는 "이름" 또는 "이름 외 N개" 형식의 제목을 만든다.
func titleFor(names []string) string {
	switch len(names) {
	case 0:
		return ""
	case 1:
		return names[0]
	default:
		return i18n.Sprintf("%s 외 %d개", names[0], len(names)-1)
	}
}
