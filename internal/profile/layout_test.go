package profile

import (
	"os"
	"path/filepath"
	"testing"
)

func names(list []Profile) []string {
	out := make([]string, len(list))
	for i, p := range list {
		out[i] = p.Name
	}
	return out
}

func equal(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func saveNamed(t *testing.T, s *Store, name, folder string) Profile {
	t.Helper()
	p := validProfile()
	p.Name, p.Folder = name, folder
	saved, err := s.Save(p, ptr("sk"))
	if err != nil {
		t.Fatal(err)
	}
	return saved
}

func TestListKeepsSavedOrder(t *testing.T) {
	s, path := newTestStore(t)
	saveNamed(t, s, "zeta", "")
	saveNamed(t, s, "alpha", "")
	if got := names(s.List()); !equal(got, []string{"zeta", "alpha"}) {
		t.Fatalf("이름순이 아니라 저장 순서여야 함: %v", got)
	}
	reopened, err := Open(path, s.Secrets())
	if err != nil {
		t.Fatal(err)
	}
	if got := names(reopened.List()); !equal(got, []string{"zeta", "alpha"}) {
		t.Fatalf("다시 열어도 순서 유지: %v", got)
	}
}

func TestOldFileSortedByNameOnce(t *testing.T) {
	path := filepath.Join(t.TempDir(), "profiles.json")
	old := `{"version":1,"profiles":[{"id":"1","name":"b"},{"id":"2","name":"A"},{"id":"3","name":"c"}]}`
	if err := os.WriteFile(path, []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := Open(path, NewMemoryStore())
	if err != nil {
		t.Fatal(err)
	}
	if got := names(s.List()); !equal(got, []string{"A", "b", "c"}) {
		t.Fatalf("예전 파일은 이름순으로 시작: %v", got)
	}
}

func TestFoldersGroupAndOrder(t *testing.T) {
	s, path := newTestStore(t)
	a := saveNamed(t, s, "a", "")
	b := saveNamed(t, s, "b", "운영")
	c := saveNamed(t, s, "c", "")
	d := saveNamed(t, s, "d", "개발")
	if got := names(s.List()); !equal(got, []string{"b", "d", "a", "c"}) {
		t.Fatalf("폴더(만든 순서) 먼저, 폴더 밖 연결은 뒤: %v", got)
	}
	if f := s.Folders(); len(f) != 2 || f[0].Name != "운영" || f[1].Name != "개발" {
		t.Fatalf("저장할 때 없던 폴더가 생겨야 함: %+v", f)
	}

	// 폴더 순서를 바꾸고, a를 개발 폴더 맨 앞으로, c를 맨 앞으로, 운영 폴더는 접기
	err := s.SetLayout(
		[]Folder{{Name: "개발"}, {Name: "운영", Collapsed: true}, {Name: "빈 폴더"}},
		[]Placement{{ID: c.ID}, {ID: a.ID, Folder: "개발"}, {ID: d.ID, Folder: "개발"}, {ID: b.ID, Folder: "운영"}},
	)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"a", "d", "b", "c"}
	if got := names(s.List()); !equal(got, want) {
		t.Fatalf("SetLayout 후 순서: %v", got)
	}
	reopened, err := Open(path, s.Secrets())
	if err != nil {
		t.Fatal(err)
	}
	if got := names(reopened.List()); !equal(got, want) {
		t.Fatalf("다시 연 순서: %v", got)
	}
	f := reopened.Folders()
	if len(f) != 3 || f[0].Name != "개발" || !f[1].Collapsed || f[2].Name != "빈 폴더" {
		t.Fatalf("폴더(빈 폴더 포함)·접힘 상태 유지: %+v", f)
	}

	// 편집으로 다른 폴더에 넣으면 그 폴더의 맨 뒤로 간다
	c.Folder = "개발"
	if _, err := s.Save(c, nil); err != nil {
		t.Fatal(err)
	}
	if got := names(s.List()); !equal(got, []string{"a", "d", "c", "b"}) {
		t.Fatalf("폴더 옮긴 뒤 순서: %v", got)
	}
	// 같은 폴더에서 편집만 하면 자리 유지
	a.Folder, a.Endpoint = "개발", "http://other:9000"
	if _, err := s.Save(a, nil); err != nil {
		t.Fatal(err)
	}
	if got := names(s.List()); !equal(got, []string{"a", "d", "c", "b"}) {
		t.Fatalf("편집 후 자리 유지: %v", got)
	}

	// 삭제해도 폴더는 남는다
	if err := s.Delete(b.ID); err != nil {
		t.Fatal(err)
	}
	if f := s.Folders(); len(f) != 3 {
		t.Fatalf("연결을 지워도 폴더 유지: %+v", f)
	}
}

func TestSetLayoutRejectsBadInput(t *testing.T) {
	s, _ := newTestStore(t)
	a := saveNamed(t, s, "a", "")
	b := saveNamed(t, s, "b", "")
	cases := map[string]struct {
		folders []Folder
		items   []Placement
	}{
		"연결 빠짐":   {nil, []Placement{{ID: a.ID}}},
		"중복 연결":   {nil, []Placement{{ID: a.ID}, {ID: a.ID}}},
		"없는 연결":   {nil, []Placement{{ID: a.ID}, {ID: "x"}}},
		"없는 폴더":   {nil, []Placement{{ID: a.ID, Folder: "f"}, {ID: b.ID}}},
		"빈 폴더 이름": {[]Folder{{Name: " "}}, []Placement{{ID: a.ID}, {ID: b.ID}}},
		"중복 폴더":   {[]Folder{{Name: "f"}, {Name: "f "}}, []Placement{{ID: a.ID}, {ID: b.ID}}},
	}
	for name, c := range cases {
		if err := s.SetLayout(c.folders, c.items); err == nil {
			t.Errorf("%s: 실패해야 함", name)
		}
	}
	if got := names(s.List()); !equal(got, []string{"a", "b"}) {
		t.Fatalf("실패하면 바뀌지 않아야 함: %v", got)
	}
}

func TestMissingFolderRepaired(t *testing.T) {
	path := filepath.Join(t.TempDir(), "profiles.json")
	data := `{"version":2,"folders":[{"name":"x"},{"name":"x"},{"name":""}],"profiles":[{"id":"1","name":"a","folder":"y"},{"id":"2","name":"b","folder":"x"}]}`
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := Open(path, NewMemoryStore())
	if err != nil {
		t.Fatal(err)
	}
	if f := s.Folders(); len(f) != 2 || f[0].Name != "x" || f[1].Name != "y" {
		t.Fatalf("중복·빈 폴더는 버리고 없는 폴더는 추가: %+v", f)
	}
	if got := names(s.List()); !equal(got, []string{"b", "a"}) {
		t.Fatalf("모든 연결이 보여야 함: %v", got)
	}
}
