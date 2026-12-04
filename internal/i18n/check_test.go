package i18n

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"
	"unicode"
)

// 저장소의 Go 코드(테스트 제외)를 훑어
//  1. i18n.T/K/Sprintf/Errorf/New/Lazy로 감싼 문구가 모두 영어 사전에 있는지
//  2. 감싸지 않은 한국어 문자열이 남아 있지 않은지(줄 끝에 `// i18n:ignore`를 붙이면 제외)
//  3. 사전에 쓰이지 않는 항목이 없는지
// 확인한다.

var wrapped = regexp.MustCompile(`i18n\.(?:T|K|Sprintf|Errorf|New|Lazy)\(\s*("(?:[^"\\]|\\.)*")`)

func hasHangul(s string) bool {
	for _, r := range s {
		if unicode.Is(unicode.Hangul, r) {
			return true
		}
	}
	return false
}

// stringLiterals는 한 줄에서 주석을 뺀 큰따옴표 문자열 리터럴(따옴표 포함)을 돌려준다.
func stringLiterals(line string) []string {
	var out []string
	inStr, inRaw := false, false
	start := 0
	for i := 0; i < len(line); i++ {
		c := line[i]
		switch {
		case inStr:
			if c == '\\' {
				i++
			} else if c == '"' {
				out = append(out, line[start:i+1])
				inStr = false
			}
		case inRaw:
			if c == '`' {
				out = append(out, line[start:i+1])
				inRaw = false
			}
		case c == '"':
			inStr, start = true, i
		case c == '`':
			inRaw, start = true, i
		case c == '/' && i+1 < len(line) && line[i+1] == '/':
			return out
		case c == '\'':
			// 룬 리터럴 건너뛰기
			if j := strings.IndexByte(line[i+1:], '\''); j >= 0 {
				i += j + 1
			}
		}
	}
	return out
}

func repoGoFiles(t *testing.T) []string {
	root, err := filepath.Abs(filepath.Join("..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	var files []string
	files = append(files, filepath.Join(root, "main.go"))
	err = filepath.WalkDir(filepath.Join(root, "internal"), func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || !strings.HasSuffix(p, ".go") || strings.HasSuffix(p, "_test.go") {
			return nil
		}
		files = append(files, p)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}

func TestMessagesTranslated(t *testing.T) {
	used := map[string]bool{}
	var missing, unwrapped []string
	for _, f := range repoGoFiles(t) {
		data, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		rel := filepath.ToSlash(f[strings.Index(filepath.ToSlash(f), "/internal/")+1:])
		if strings.HasSuffix(f, "main.go") && !strings.Contains(filepath.ToSlash(f), "/internal/") {
			rel = "main.go"
		}
		inBlockComment := false
		for n, line := range strings.Split(string(data), "\n") {
			trim := strings.TrimSpace(line)
			if inBlockComment {
				if strings.Contains(trim, "*/") {
					inBlockComment = false
				}
				continue
			}
			if strings.HasPrefix(trim, "/*") {
				inBlockComment = !strings.Contains(trim, "*/")
				continue
			}
			if strings.HasPrefix(trim, "//") {
				continue
			}
			keys := map[string]bool{}
			for _, m := range wrapped.FindAllStringSubmatch(line, -1) {
				k, err := strconv.Unquote(m[1])
				if err != nil {
					t.Errorf("%s:%d 문자열 해석 실패: %v", rel, n+1, err)
					continue
				}
				keys[m[1]] = true
				used[k] = true
				if _, ok := en[k]; !ok && hasHangul(k) {
					missing = append(missing, rel+":"+strconv.Itoa(n+1)+"  "+k)
				}
			}
			if strings.Contains(line, "i18n:ignore") {
				continue
			}
			for _, lit := range stringLiterals(line) {
				if hasHangul(lit) && !keys[lit] {
					unwrapped = append(unwrapped, rel+":"+strconv.Itoa(n+1)+"  "+lit)
				}
			}
		}
	}
	if len(missing) > 0 {
		t.Errorf("영어 사전(internal/i18n/en/*.json)에 없는 문구 %d개:\n%s", len(missing), strings.Join(missing, "\n"))
	}
	if len(unwrapped) > 0 {
		t.Errorf("i18n으로 감싸지 않은 한국어 문자열 %d개 (사용자에게 보이지 않는 문자열이면 줄 끝에 // i18n:ignore):\n%s", len(unwrapped), strings.Join(unwrapped, "\n"))
	}
	var unused []string
	for k := range en {
		if !used[k] {
			unused = append(unused, k)
		}
	}
	sort.Strings(unused)
	if len(unused) > 0 {
		t.Errorf("코드에서 쓰지 않는 사전 항목 %d개:\n%s", len(unused), strings.Join(unused, "\n"))
	}
}

func TestTranslate(t *testing.T) {
	en["__테스트__ %s 실패: %w"] = "__test__ %s failed: %w"
	defer delete(en, "__테스트__ %s 실패: %w")
	defer SetLang(Korean)

	SetLang(English)
	if got := Errorf("__테스트__ %s 실패: %w", "x", os.ErrNotExist).Error(); !strings.HasPrefix(got, "__test__ x failed:") {
		t.Errorf("영어 Errorf: %q", got)
	}
	if got := T("사전에 없는 문구"); got != "사전에 없는 문구" {
		t.Errorf("사전에 없으면 한국어 그대로: %q", got)
	}
	lazy := Lazy("__테스트__ %s 실패: %w")
	SetLang("fr")
	if Lang() != Korean || lazy.Error() != "__테스트__ %s 실패: %w" {
		t.Errorf("모르는 언어는 한국어: %s %q", Lang(), lazy.Error())
	}
}

// 번역문의 서식 지정자(%s, %d, %w …)가 원문과 같은 종류·개수인지 확인한다(%[2]d처럼 순서를 바꾼 것도 허용).
func TestFormatVerbs(t *testing.T) {
	verb := regexp.MustCompile(`%(?:\[\d+\])?[-+# 0]*\d*(?:\.\d+)?[a-zA-Z%]`)
	kinds := func(s string) []string {
		var out []string
		for _, v := range verb.FindAllString(s, -1) {
			if v == "%%" {
				continue
			}
			out = append(out, v[len(v)-1:])
		}
		sort.Strings(out)
		return out
	}
	for ko, v := range en {
		if a, b := strings.Join(kinds(ko), ","), strings.Join(kinds(v), ","); a != b {
			t.Errorf("서식 지정자가 다름: %q (%s) → %q (%s)", ko, a, v, b)
		}
	}
}
