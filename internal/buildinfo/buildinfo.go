// Package buildinfo는 빌드 시점에 결정되는 앱 메타데이터를 담는다.
package buildinfo

// AppName은 화면과 설정 경로에 쓰이는 앱 이름이다.
const AppName = "S3 Explorer"

// Version은 빌드할 때 Taskfile이 -ldflags로 넣는다.
// 형식은 v<기준 버전>-<커밋 수>-<커밋 해시 8자리>이다 (예: v1.0.0-4-141b59c5).
// go run·go test처럼 Taskfile을 거치지 않으면 기본값이 쓰인다.
//
//	go build -ldflags "-X s3-explorer/internal/buildinfo.Version=v1.0.0-4-141b59c5"
var Version = "v1.1.1-dev"
