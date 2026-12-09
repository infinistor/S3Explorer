# Rocky Linux 10용 빌드 이미지.
# Wails v3(GTK4 + WebKitGTK 6.0)는 cgo로 빌드해야 하고, webkitgtk6.0-devel은 EPEL에만 있다.
#
#   docker build -t s3-explorer-rocky10 build/rocky10
#
# 빌드 방법은 build/rocky10/build.sh와 docs/DEVELOPMENT.md의 "Linux(Rocky 10) 빌드"를 참고한다.
FROM golang:1.27.4 AS go

FROM rockylinux/rockylinux:10

RUN dnf -y install epel-release \
 && dnf -y install gcc pkgconf-pkg-config git tar rsync \
        gtk4-devel webkitgtk6.0-devel \
        nodejs npm \
 && dnf clean all

COPY --from=go /usr/local/go /usr/local/go
ENV PATH=/usr/local/go/bin:/root/go/bin:$PATH \
    GOTOOLCHAIN=local

RUN go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0

COPY build.sh /usr/local/bin/s3x-build
RUN chmod +x /usr/local/bin/s3x-build
ENTRYPOINT ["/usr/local/bin/s3x-build"]
