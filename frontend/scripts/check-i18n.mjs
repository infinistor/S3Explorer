// 화면 문구 번역 검사: npm run i18n:check [-- 파일이나 폴더 ...]
//
//  1. t('…')·tk('…')로 감싼 한국어 문구가 영어 사전(src/i18n/en/*.json)에 모두 있는지
//  2. 감싸지 않은 한국어가 남아 있지 않은지 (주석 제외. 사용자에게 보이지 않는 줄은 끝에 // i18n-ignore)
//  3. 사전에 쓰이지 않는 항목, 파일끼리 번역이 다른 항목, {이름} 자리가 원문과 다른 번역이 없는지
// tc(문맥, 한국어)는 사전의 "한국어@문맥"이 있으면 그것을, 없으면 "한국어"를 쓴다.
// 인자로 경로를 주면 1·2는 그 경로만 검사하고 3은 건너뛴다.
// --json: 사전에 없는 문구를 {"한국어": ""} JSON으로만 출력한다(번역 채울 뼈대).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'src');
const dictDir = path.join(src, 'i18n', 'en');
const hangul = /[가-힣ㄱ-ㆎ]/;
const ctxCall = /(?<![\w.$])tc\(\s*'([^'\\\n]*)',\s*('(?:[^'\\\n]|\\.)*')/g;
const call = /(?<![\w.$])tk?\(\s*('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\$]|\\.)*`)/g;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (p !== path.join(src, 'i18n')) walk(p, out);
    } else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const unquote = (lit) => new Function(`return ${lit}`)();

// 주석과 감싼 문자열을 지운 줄 (감싸지 않은 한국어 찾기용)
function stripLine(line) {
  let s = line.replace(ctxCall, 't(""').replace(call, 't(""');
  s = s.replace(/\{\/\*.*?\*\/\}/g, '').replace(/\/\*.*?\*\//g, '');
  // 문자열 밖의 // 주석 제거
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '\\') i++;
      else if (c === q) q = null;
    } else if (c === "'" || c === '"' || c === '`') q = c;
    else if (c === '/' && s[i + 1] === '/' && s[i - 1] !== ':') return s.slice(0, i);
  }
  return s;
}

const dict = {};
const conflicts = [];
const badParams = [];
for (const f of fs.readdirSync(dictDir).filter((f) => f.endsWith('.json')).sort()) {
  const m = JSON.parse(fs.readFileSync(path.join(dictDir, f), 'utf8'));
  for (const [k, v] of Object.entries(m)) {
    if (k in dict && dict[k].value !== v) conflicts.push(`${k}\n    ${dict[k].file}: ${dict[k].value}\n    ${f}: ${v}`);
    dict[k] = { value: v, file: f };
    const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort().join(',');
    if (ph(k.replace(/@[^@]*$/, '')) !== ph(v)) badParams.push(`${f}: ${k} → ${v}`);
  }
}

const jsonOut = process.argv.includes('--json');
const args = process.argv.slice(2).filter((a) => a !== '--json').map((a) => path.resolve(process.cwd(), a));
const partial = args.length > 0;
const all = walk(src);
const targets = partial ? all.filter((f) => args.some((a) => f === a || f.startsWith(a + path.sep))) : all;

const used = new Set();
const missing = [];
const unwrapped = [];
for (const f of all) {
  const rel = path.relative(root, f).split(path.sep).join('/');
  const check = targets.includes(f);
  let inBlock = false;
  fs.readFileSync(f, 'utf8')
    .split('\n')
    .forEach((line, i) => {
      for (const m of line.matchAll(ctxCall)) {
        const key = unquote(m[2]);
        const ck = `${key}@${m[1]}`;
        if (ck in dict) used.add(ck);
        else {
          used.add(key);
          if (check && !(key in dict)) missing.push(jsonOut ? key : `${rel}:${i + 1}  ${key}`);
        }
      }
      for (const m of line.matchAll(call)) {
        let key;
        try {
          key = unquote(m[1]);
        } catch {
          continue;
        }
        used.add(key);
        if (check && hangul.test(key) && !(key in dict)) missing.push(jsonOut ? key : `${rel}:${i + 1}  ${key}`);
      }
      if (!check) return;
      const trim = line.trim();
      if (inBlock) {
        if (trim.includes('*/')) inBlock = false;
        return;
      }
      if (trim.startsWith('/*') || trim.startsWith('{/*')) {
        inBlock = !trim.includes('*/');
        return;
      }
      if (trim.startsWith('//') || trim.startsWith('*') || line.includes('i18n-ignore')) return;
      if (hangul.test(stripLine(line))) unwrapped.push(`${rel}:${i + 1}  ${trim}`);
    });
}

if (jsonOut) {
  console.log(JSON.stringify(Object.fromEntries([...new Set(missing)].map((k) => [k, ''])), null, 2));
  process.exit(0);
}

const unused = partial ? [] : Object.keys(dict).filter((k) => !used.has(k));
const report = (title, list) => {
  if (list.length) console.log(`\n${title} ${list.length}개:\n  ${list.join('\n  ')}`);
};
report('영어 사전에 없는 문구', missing);
report('t()로 감싸지 않은 한국어', unwrapped);
report('파일마다 번역이 다른 항목', conflicts);
report('{이름} 자리가 원문과 다른 번역', badParams);
report('코드에서 쓰지 않는 사전 항목', unused);
const bad = missing.length + unwrapped.length + conflicts.length + badParams.length + unused.length;
console.log(bad ? `\n문제 ${bad}개` : `통과: 문구 ${used.size}개, 사전 ${Object.keys(dict).length}개`);
process.exit(bad ? 1 : 0);
