package profile

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func ptr(s string) *string { return &s }

func newTestStore(t *testing.T) (*Store, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "sub", "profiles.json")
	s, err := Open(path, NewMemoryStore())
	if err != nil {
		t.Fatal(err)
	}
	return s, path
}

func validProfile() Profile {
	return Profile{
		Name:        "local",
		Kind:        KindCompatible,
		Endpoint:    "http://localhost:8333/",
		PathStyle:   true,
		AccessKeyID: "ak",
	}
}

func TestSaveNewRequiresSecret(t *testing.T) {
	s, _ := newTestStore(t)
	if _, err := s.Save(validProfile(), nil); err == nil {
		t.Fatal("Secret 없이 새 프로필 저장이 성공하면 안 됨")
	}
}

func TestSaveAndReload(t *testing.T) {
	s, path := newTestStore(t)
	saved, err := s.Save(validProfile(), ptr("sk"))
	if err != nil {
		t.Fatal(err)
	}
	if saved.ID == "" {
		t.Fatal("ID가 생성되어야 함")
	}
	if saved.Endpoint != "http://localhost:8333" {
		t.Errorf("끝의 / 가 제거되어야 함: %q", saved.Endpoint)
	}
	if saved.Region != DefaultRegion || saved.ChecksumMode != ChecksumWhenRequired || saved.ProxyMode != ProxySystem {
		t.Errorf("기본값이 채워져야 함: %+v", saved)
	}
	if got, _ := s.Secrets().Get(saved.ID); got != "sk" {
		t.Errorf("secret = %q", got)
	}

	reopened, err := Open(path, s.Secrets())
	if err != nil {
		t.Fatal(err)
	}
	list := reopened.List()
	if len(list) != 1 || list[0] != saved {
		t.Fatalf("다시 연 목록이 다름: %+v", list)
	}

	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), `"sk"`) {
		t.Error("파일에 Secret Key가 저장되면 안 됨")
	}
}

func TestUpdateKeepsSecretWhenNil(t *testing.T) {
	s, _ := newTestStore(t)
	p, _ := s.Save(validProfile(), ptr("sk"))
	p.Name = "renamed"
	if _, err := s.Save(p, nil); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Secrets().Get(p.ID); got != "sk" {
		t.Errorf("기존 secret이 유지되어야 함: %q", got)
	}
	if got, _ := s.Get(p.ID); got.Name != "renamed" {
		t.Errorf("이름이 갱신되어야 함: %q", got.Name)
	}
}

func TestSwitchToAWSProfileDeletesSecret(t *testing.T) {
	s, _ := newTestStore(t)
	p, _ := s.Save(validProfile(), ptr("sk"))
	p.AuthMode = AuthAWSProfile
	p.AWSProfile = "default"
	if _, err := s.Save(p, nil); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Secrets().Get(p.ID); got != "" {
		t.Errorf("AWS 프로필 방식으로 바꾸면 secret이 지워져야 함: %q", got)
	}
}

func TestDelete(t *testing.T) {
	s, _ := newTestStore(t)
	p, _ := s.Save(validProfile(), ptr("sk"))
	if err := s.Delete(p.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Get(p.ID); err != ErrNotFound {
		t.Errorf("err = %v", err)
	}
	if got, _ := s.Secrets().Get(p.ID); got != "" {
		t.Error("secret도 삭제되어야 함")
	}
	if err := s.Delete(p.ID); err != ErrNotFound {
		t.Errorf("없는 ID 삭제 err = %v", err)
	}
}

func TestValidate(t *testing.T) {
	cases := map[string]func(p *Profile){
		"이름 없음":            func(p *Profile) { p.Name = " " },
		"호환인데 endpoint 없음": func(p *Profile) { p.Endpoint = "" },
		"잘못된 scheme":       func(p *Profile) { p.Endpoint = "ftp://host" },
		"access key 없음":    func(p *Profile) { p.AccessKeyID = "" },
		"잘못된 프록시":          func(p *Profile) { p.ProxyMode = ProxyCustom; p.ProxyURL = "nope" },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			p := validProfile()
			mutate(&p)
			p.Normalize()
			if err := p.Validate(); err == nil {
				t.Error("검증 오류가 나야 함")
			}
		})
	}

	ok := Profile{Name: "aws", Kind: KindAWS, AuthMode: AuthAWSProfile, AWSProfile: "default"}
	ok.Normalize()
	if err := ok.Validate(); err != nil {
		t.Errorf("AWS 프로필 방식은 endpoint 없이 유효해야 함: %v", err)
	}
}

func TestNormalizeAddsScheme(t *testing.T) {
	cases := []struct {
		kind     Kind
		in, want string
	}{
		{KindCompatible, "storage.example.com:8080", "http://storage.example.com:8080"},
		{KindCompatible, " 10.0.0.5:9000/ ", "http://10.0.0.5:9000"},
		{KindCompatible, "storage.example.com:443", "https://storage.example.com:443"},
		{KindAWS, "s3.ap-northeast-2.amazonaws.com", "https://s3.ap-northeast-2.amazonaws.com"},
		{KindCompatible, "https://host:8080", "https://host:8080"},
		{KindCompatible, "HTTP://host", "HTTP://host"},
		{KindAWS, "", ""},
	}
	for _, c := range cases {
		p := validProfile()
		p.Kind, p.Endpoint = c.kind, c.in
		p.Normalize()
		if p.Endpoint != c.want {
			t.Errorf("%q (%s) → %q, want %q", c.in, c.kind, p.Endpoint, c.want)
		}
	}
}

func TestListAWSProfiles(t *testing.T) {
	dir := t.TempDir()
	cred := filepath.Join(dir, "credentials")
	cfg := filepath.Join(dir, "config")
	os.WriteFile(cred, []byte("[default]\naws_access_key_id=x\n\n[work]\nx=y\n"), 0o600)
	os.WriteFile(cfg, []byte("[default]\nregion=x\n[profile dev]\n[sso-session corp]\n[profile work]\n"), 0o600)
	t.Setenv("AWS_SHARED_CREDENTIALS_FILE", cred)
	t.Setenv("AWS_CONFIG_FILE", cfg)

	got, err := ListAWSProfiles()
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"default", "dev", "work"}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("got %v, want %v", got, want)
		}
	}
}
