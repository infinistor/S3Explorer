#!/usr/bin/env node
// 배포 파일에 들어가는 오픈 소스의 라이선스 고지(THIRD_PARTY_NOTICES.md)를 만든다.
//
//   node build/third-party-notices.mjs        (또는 wails3 task notices)
//
// - Go: Windows·Linux 릴리스 빌드에 링크되는 모듈(go list -deps)과 Go 표준 라이브러리
// - 화면: frontend의 운영 의존성(npm ls --omit=dev)
// 같은 라이선스 본문은 한 번만 싣고 그 본문을 쓰는 패키지를 함께 적는다. NOTICE 파일은 패키지마다 싣는다.
// 의존성을 바꾸면 다시 실행해 결과를 커밋한다.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'THIRD_PARTY_NOTICES.md');

const LICENSE_RE = /^(licen[cs]e|copying|unlicense)([.\-_].*)?$/i;
const NOTICE_RE = /^notice([.\-_].*)?$/i;

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20, ...opts });
}

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n').trim();
}

function filesIn(dir, re) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && re.test(e.name))
    .map((e) => path.join(dir, e.name))
    .sort();
}

// 본문으로 라이선스 종류를 짐작한다 (요약 표용).
function guessLicense(text) {
  const t = text.replace(/\s+/g, ' ');
  if (/Apache License,? Version 2\.0/i.test(t)) return 'Apache-2.0';
  if (/Mozilla Public License,? (version|v\.?) ?2\.0/i.test(t)) return 'MPL-2.0';
  if (/Permission is hereby granted, free of charge/i.test(t)) return 'MIT';
  if (/CC0 1\.0 Universal/i.test(t)) return 'CC0-1.0';
  if (/Permission to use, copy, modify, and\/?or distribute this software for any purpose/i.test(t)) {
    return /provided that the above copyright notice/i.test(t) ? 'ISC' : '0BSD';
  }
  if (/Redistribution and use in source and binary forms/i.test(t)) {
    return /endorse or promote products/i.test(t) ? 'BSD-3-Clause' : 'BSD-2-Clause';
  }
  return 'Other';
}

/** @type {{eco:string,name:string,version:string,license:string,texts:string[],notices:string[]}[]} */
const pkgs = [];

// ---- Go ----
function goModules(goos) {
  const env = { ...process.env, GOOS: goos, GOARCH: 'amd64', CGO_ENABLED: '1' };
  const out = run(
    'go',
    ['list', '-tags', 'production', '-deps', '-f', '{{if .Module}}{{.Module.Path}}\t{{.Module.Version}}\t{{.Module.Dir}}{{end}}', '.'],
    { cwd: ROOT, env },
  );
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t'))
    .filter(([, version]) => version); // 버전이 없는 것은 이 저장소 자체
}

const goMods = new Map();
for (const goos of ['windows', 'linux']) {
  for (const [p, v, dir] of goModules(goos)) goMods.set(`${p}@${v}`, { path: p, version: v, dir });
}
for (const m of [...goMods.values()].sort((a, b) => a.path.localeCompare(b.path))) {
  let dir = m.dir;
  if (!dir || !fs.existsSync(dir)) {
    dir = JSON.parse(run('go', ['mod', 'download', '-json', `${m.path}@${m.version}`], { cwd: ROOT })).Dir;
  }
  const lic = filesIn(dir, LICENSE_RE).map(readText);
  if (lic.length === 0) throw new Error(`라이선스 파일을 찾지 못함: ${m.path}@${m.version} (${dir})`);
  pkgs.push({
    eco: 'Go',
    name: m.path,
    version: m.version,
    license: guessLicense(lic[0]),
    texts: lic,
    notices: filesIn(dir, NOTICE_RE).map(readText),
  });
}

// Go 표준 라이브러리와 런타임
{
  const goroot = run('go', ['env', 'GOROOT']).trim();
  const version = run('go', ['env', 'GOVERSION']).trim();
  const lic = [readText(path.join(goroot, 'LICENSE'))];
  pkgs.push({ eco: 'Go', name: 'Go standard library', version, license: guessLicense(lic[0]), texts: lic, notices: [] });
}

// ---- npm ----
// npm 패키지에 라이선스 파일이 빠진 경우, 같은 프로젝트의 Go 모듈에 든 라이선스 파일을 쓴다.
const NPM_LICENSE_FROM_GO = {
  '@wailsio/runtime': 'github.com/wailsapp/wails/v3', // Wails 저장소(MIT)의 프런트엔드 런타임
};
function mitText(pj) {
  const author = typeof pj.author === 'string' ? pj.author : pj.author?.name;
  const holder = (author ?? `${pj.name} authors`).replace(/\s*<[^>]*>/, '');
  return `MIT License

Copyright (c) ${holder}

(The ${pj.name} package does not include a license file; its package.json declares the MIT License.)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;
}
function goLicenseTexts(modPath) {
  const m = [...goMods.values()].find((x) => x.path === modPath);
  return m ? filesIn(m.dir, LICENSE_RE).map(readText) : [];
}
{
  const fe = path.join(ROOT, 'frontend');
  let out;
  try {
    out = run('npm', ['ls', '--omit=dev', '--all', '--parseable'], { cwd: fe, shell: process.platform === 'win32' });
  } catch (e) {
    out = e.stdout; // 선택 의존성 경고로 종료 코드가 0이 아니어도 목록은 쓴다
  }
  const seen = new Set();
  for (const dir of out.split('\n').map((s) => s.trim()).filter(Boolean)) {
    if (path.resolve(dir) === path.resolve(fe)) continue;
    const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const key = `${pj.name}@${pj.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let lic = filesIn(dir, LICENSE_RE).map(readText);
    if (lic.length === 0 && NPM_LICENSE_FROM_GO[pj.name]) lic = goLicenseTexts(NPM_LICENSE_FROM_GO[pj.name]);
    const declared = typeof pj.license === 'string' ? pj.license : pj.license?.type;
    // 라이선스 파일 없이 package.json에 MIT라고만 적힌 패키지는 MIT 본문에 작성자를 넣어 싣는다.
    if (lic.length === 0 && declared === 'MIT') lic = [mitText(pj)];
    if (lic.length === 0) throw new Error(`라이선스 파일을 찾지 못함: ${key} (${declared ?? '라이선스 표기 없음'})`);
    pkgs.push({
      eco: 'npm',
      name: pj.name,
      version: pj.version,
      license: declared || guessLicense(lic[0]),
      texts: lic,
      notices: filesIn(dir, NOTICE_RE).map(readText),
    });
  }
}

// ---- 출력 ----
const byText = new Map();
for (const p of pkgs) {
  for (const t of p.texts) {
    const h = createHash('sha256').update(t).digest('hex');
    if (!byText.has(h)) byText.set(h, { text: t, users: [] });
    byText.get(h).users.push(p);
  }
}

const fence = (t) => {
  const ticks = '`'.repeat(Math.max(3, ...[...t.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${ticks}text\n${t}\n${ticks}`;
};

const lines = [];
lines.push('# Third-Party Notices');
lines.push('');
lines.push('S3 Explorer includes the open source software listed below. Each is distributed under its own license, reproduced in full in this file.');
lines.push('');
lines.push('S3 Explorer에는 아래 오픈 소스가 들어 있습니다. 각 소프트웨어는 자기 라이선스를 따르며, 라이선스 전문은 이 파일 아래에 있습니다.');
lines.push('');
lines.push('This file is generated by `build/third-party-notices.mjs`.');
lines.push('');
lines.push('## Components');
lines.push('');
lines.push('| Component | Version | License | Source |');
lines.push('|---|---|---|---|');
for (const p of pkgs) {
  const src = p.eco === 'npm' ? `https://www.npmjs.com/package/${p.name}` : p.name === 'Go standard library' ? 'https://go.dev' : `https://pkg.go.dev/${p.name}`;
  lines.push(`| ${p.name} | ${p.version} | ${p.license} | ${src} |`);
}
lines.push('');
lines.push('## Licenses');
for (const { text, users } of [...byText.values()].sort((a, b) => b.users.length - a.users.length)) {
  lines.push('');
  lines.push(`### ${guessLicense(text)}`);
  lines.push('');
  lines.push(`Used by: ${users.map((u) => `${u.name} ${u.version}`).join(', ')}`);
  lines.push('');
  lines.push(fence(text));
}
const withNotice = pkgs.filter((p) => p.notices.length);
if (withNotice.length) {
  lines.push('');
  lines.push('## Notices');
  for (const p of withNotice) {
    for (const n of p.notices) {
      lines.push('');
      lines.push(`### ${p.name} ${p.version}`);
      lines.push('');
      lines.push(fence(n));
    }
  }
}
fs.writeFileSync(OUT, lines.join('\n') + '\n', { encoding: 'utf8' });
console.log(`${path.relative(ROOT, OUT)}: 패키지 ${pkgs.length}개, 라이선스 본문 ${byText.size}개, NOTICE ${withNotice.length}개`);
