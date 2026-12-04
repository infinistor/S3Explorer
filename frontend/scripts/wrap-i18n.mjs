// 단순한 한국어 문구를 t()로 감싸는 보조 도구 (한 번 돌리고 결과를 꼭 눈으로 확인할 것)
//   node scripts/wrap-i18n.mjs <파일>...
// - JSX 속성  label="한국어"      → label={t('한국어')}
// - JSX 텍스트 줄 전체가 한국어     → {t('한국어')}
// - 함수 안의 '한국어' 문자열       → t('한국어')
// 모듈 수준 상수(표)는 렌더링 때 언어가 정해져야 하므로 자동으로 바꾸지 않는다(tk + t로 직접 처리).
// {변수}가 섞인 문구, 템플릿 문자열은 건드리지 않는다. 남은 것은 npm run i18n:check로 찾는다.
import fs from 'node:fs';
import path from 'node:path';

const hangul = /[가-힣]/;
const esc = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

for (const file of process.argv.slice(2)) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  let depth = 0; // 중괄호 깊이(대략): 0이면 모듈 수준
  let changed = 0;
  const out = lines.map((line) => {
    const trim = line.trim();
    const atModule = depth === 0 || (depth === 1 && /^(export\s+)?(const|let)\s+[A-Z_]+\b/.test(trim));
    let s = line;
    if (!trim.startsWith('//') && !trim.startsWith('*') && !trim.startsWith('/*') && !trim.startsWith('{/*') && !line.includes('i18n-ignore') && !atModule) {
      // JSX 속성
      s = s.replace(/(\s[a-zA-Z-]+)="([^"{}]*[가-힣][^"{}]*)"/g, (_, a, v) => `${a}={t('${esc(v)}')}`);
      // JSX 텍스트 줄
      if (
        hangul.test(trim) &&
        !/[<>{}'"`=;()]/.test(trim) &&
        !/^(case|return|if|const|let)\b/.test(trim)
      ) {
        s = s.replace(trim, `{t('${esc(trim)}')}`);
      } else {
        // 따옴표 문자열 (이미 t( 안이면 건너뜀)
        s = s.replace(/(?<![\w.$]tk?\(\s*)'((?:[^'\\\n{}]|\\.)*[가-힣](?:[^'\\\n{}]|\\.)*)'/g, (m, v, off, all) =>
          /(?:^|[^\w.$])tk?\($/.test(all.slice(Math.max(0, off - 3), off)) ? m : `t('${v}')`,
        );
      }
    }
    if (s !== line) changed++;
    for (const c of line.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|\/\/.*$/g, '')) {
      if (c === '{') depth++;
      else if (c === '}') depth = Math.max(0, depth - 1);
    }
    return s;
  });
  let text = out.join('\n');
  if (changed && !/import \{[^}]*\bt\b[^}]*\} from '[./]+i18n'/.test(text)) {
    const depthPath = path.resolve(file).replace(/\\/g, '/').split('/src/')[1].split('/').length - 1;
    const rel = depthPath === 0 ? './i18n' : '../'.repeat(depthPath) + 'i18n';
    // 마지막 import 뒤에 추가
    const idx = text.lastIndexOf('\nimport ');
    const end = text.indexOf(';\n', idx) + 2;
    text = text.slice(0, end) + `import { t } from '${rel}';\n` + text.slice(end);
  }
  fs.writeFileSync(file, text);
  console.log(`${file}: ${changed}줄`);
}
