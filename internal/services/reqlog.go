package services

import "s3-explorer/internal/reqlog"

// LogService는 S3 요청 로그(최근 기록)를 제공한다.
type LogService struct{}

// Entries는 seq 번호보다 뒤의 기록을 오래된 순서로 반환한다. 0이면 보관 중인 전체(최대 reqlog.Capacity건)다.
func (LogService) Entries(seq int64) []reqlog.Entry {
	return reqlog.Default.Since(seq)
}

// Clear는 기록을 모두 지운다.
func (LogService) Clear() {
	reqlog.Default.Clear()
}
