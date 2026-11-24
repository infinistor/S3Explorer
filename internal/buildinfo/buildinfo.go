// Package buildinfo는 빌드 시점에 결정되는 앱 메타데이터를 담는다.
package buildinfo

// AppName은 화면과 설정 경로에 쓰이는 앱 이름이다.
const AppName = "S3 Explorer"

// Version은 릴리스 빌드에서 -ldflags로 덮어쓴다.
//
//	go build -ldflags "-X s3-explorer/internal/buildinfo.Version=1.2.3"
var Version = "0.1.0-dev"
