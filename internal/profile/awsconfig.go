package profile

import (
	"bufio"
	"errors"
	"os"
	"sort"
	"strings"

	"github.com/aws/aws-sdk-go-v2/config"
)

// ListAWSProfiles는 ~/.aws/credentials 와 ~/.aws/config 에 정의된 프로필 이름을 반환한다.
// AWS_SHARED_CREDENTIALS_FILE, AWS_CONFIG_FILE 환경 변수도 따른다.
func ListAWSProfiles() ([]string, error) {
	credPath := os.Getenv("AWS_SHARED_CREDENTIALS_FILE")
	if credPath == "" {
		credPath = config.DefaultSharedCredentialsFilename()
	}
	cfgPath := os.Getenv("AWS_CONFIG_FILE")
	if cfgPath == "" {
		cfgPath = config.DefaultSharedConfigFilename()
	}

	seen := map[string]bool{}
	for _, src := range []struct {
		path     string
		isConfig bool
	}{{credPath, false}, {cfgPath, true}} {
		names, err := readProfileNames(src.path, src.isConfig)
		if err != nil {
			return nil, err
		}
		for _, n := range names {
			seen[n] = true
		}
	}

	out := make([]string, 0, len(seen))
	for n := range seen {
		out = append(out, n)
	}
	sort.Strings(out)
	return out, nil
}

// readProfileNames는 INI 섹션 이름에서 프로필 이름을 뽑는다.
// config 파일은 "[profile 이름]" 과 "[default]" 형식이고, sso-session 등 다른 섹션은 무시한다.
func readProfileNames(path string, isConfig bool) ([]string, error) {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()

	var names []string
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "[") || !strings.HasSuffix(line, "]") {
			continue
		}
		section := strings.TrimSpace(line[1 : len(line)-1])
		if isConfig {
			switch {
			case section == "default":
			case strings.HasPrefix(section, "profile "):
				section = strings.TrimSpace(strings.TrimPrefix(section, "profile "))
			default:
				continue
			}
		}
		if section != "" {
			names = append(names, section)
		}
	}
	return names, sc.Err()
}
