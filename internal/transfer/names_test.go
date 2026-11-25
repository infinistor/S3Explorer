package transfer

import (
	"path/filepath"
	"runtime"
	"testing"
)

func TestRenamed(t *testing.T) {
	cases := map[string]string{
		"a/b/photo.jpg":    "a/b/photo (2).jpg",
		"noext":            "noext (2)",
		".hidden":          ".hidden (2)",
		"dir/":             "dir (2)/",
		`C:\x\file.tar.gz`: `C:\x\file.tar (2).gz`,
	}
	for in, want := range cases {
		if got := renamed(in, 2); got != want {
			t.Errorf("renamed(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestPartSizeFor(t *testing.T) {
	if got := partSizeFor(100<<20, 16<<20); got != 16<<20 {
		t.Errorf("작은 파일: %d", got)
	}
	if got := partSizeFor(100<<20, 1<<20); got != minPartSize {
		t.Errorf("최소 5MiB: %d", got)
	}
	size := int64(1) << 40 // 1TiB → 16MiB로는 65,536 파트라 키워야 함
	got := partSizeFor(size, 16<<20)
	if (size+got-1)/got > maxParts {
		t.Errorf("파트 수가 10,000을 넘음: partSize=%d", got)
	}
}

func TestLocalPath(t *testing.T) {
	dest := t.TempDir()
	p, err := localPath(dest, "a/", "a/b/c.txt")
	if err != nil || p != filepath.Join(dest, "b", "c.txt") {
		t.Errorf("기본: %q %v", p, err)
	}
	if _, err := localPath(dest, "", "a/../../evil.txt"); err == nil {
		t.Error("..로 저장 폴더 밖을 가리키면 오류여야 함")
	}
	if runtime.GOOS == "windows" {
		p, _ := localPath(dest, "", `q/what?.txt`)
		if filepath.Base(p) != "what_.txt" {
			t.Errorf("Windows 금지 문자 치환: %q", p)
		}
		p, _ = localPath(dest, "", "CON.txt")
		if filepath.Base(p) != "_CON.txt" {
			t.Errorf("예약 이름: %q", p)
		}
		p, _ = localPath(dest, "", "trail. ")
		if filepath.Base(p) != "trail" {
			t.Errorf("끝 공백·마침표: %q", p)
		}
	}
}
