// 미리보기: 형식 판정, 받은 내용 해석, 최근 결과 캐시
import type { Preview } from '../../api';

export type PreviewKind = 'image' | 'text' | 'pdf' | 'none';

export interface PreviewTarget {
  profileId: string;
  bucket: string;
  key: string;
}

/** 텍스트는 처음에 앞부분 1MiB만 받는다 */
export const TEXT_LIMIT = 1 << 20;
/** [그래도 보기]로 받을 수 있는 최대 크기 (Go의 MaxPreviewBytes와 같음) */
export const MAX_LIMIT = 200 << 20;

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  avif: 'image/avif',
};

const TEXT_EXTS = new Set(
  (
    'txt log md markdown csv tsv json jsonl ndjson xml yaml yml toml ini conf cfg properties env ' +
    'html htm css scss less js mjs cjs ts tsx jsx vue go py rb java kt kts scala c h cpp hpp cc cs rs swift php pl lua r ' +
    'sh bash zsh ps1 psm1 bat cmd sql graphql proto gradle tf hcl dockerfile makefile mk cmake ' +
    'srt vtt rst tex bib diff patch gitignore gitattributes editorconfig lock out err trace'
  ).split(' '),
);

/** 확장자 없이 이름만으로 텍스트인 파일 */
const TEXT_NAMES = new Set(['dockerfile', 'makefile', 'readme', 'license', 'changelog', 'authors', 'notice', 'version']);

export function baseName(key: string): string {
  return key.slice(key.lastIndexOf('/') + 1);
}

function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
}

export function previewKind(key: string): PreviewKind {
  const name = baseName(key);
  const ext = extOf(name);
  if (IMAGE_TYPES[ext]) return 'image';
  if (ext === 'pdf') return 'pdf';
  if (TEXT_EXTS.has(ext) || TEXT_NAMES.has(name.toLowerCase())) return 'text';
  return 'none';
}

/** 이미지·PDF는 확장자로 형식을 정한다. 서버의 Content-Type이 application/octet-stream이면 브라우저가 못 그리기 때문 */
export function mimeFor(key: string, kind: PreviewKind, contentType: string): string {
  if (kind === 'pdf') return 'application/pdf';
  if (kind === 'image') return IMAGE_TYPES[extOf(baseName(key))] ?? contentType;
  return contentType;
}

export function base64ToBytes(s: string | null): Uint8Array {
  if (!s) return new Uint8Array(0);
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface DecodedText {
  text: string;
  encoding: string;
  binary: boolean;
}

/**
 * 텍스트를 해석한다. BOM이 있으면 그 인코딩, 없으면 UTF-8로 읽고 맞지 않으면 EUC-KR(CP949)로 읽는다.
 * 앞부분만 받은 경우 끝의 잘린 글자는 버린다(stream 모드).
 */
export function decodeText(bytes: Uint8Array): DecodedText {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2), { stream: true }), encoding: 'UTF-16 LE', binary: false };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2), { stream: true }), encoding: 'UTF-16 BE', binary: false };
  // NUL 문자가 있으면 텍스트가 아닌 파일로 본다
  const head = bytes.subarray(0, 8192);
  if (head.includes(0)) return { text: '', encoding: '', binary: true };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes, { stream: true }), encoding: 'UTF-8', binary: false };
  } catch {
    return { text: new TextDecoder('euc-kr').decode(bytes, { stream: true }), encoding: 'EUC-KR', binary: false };
  }
}

// ---- 최근 결과 캐시: 패널에서 본 것을 큰 창에서 다시 받지 않도록 ----

export interface Loaded {
  preview: Preview;
  bytes: Uint8Array;
  at: number;
}

/** 이 시간이 지난 결과는 다시 받는다(그사이 파일이 바뀌었을 수 있음) */
const CACHE_TTL_MS = 60_000;

const CACHE_MAX_ITEMS = 4;
const CACHE_MAX_BYTES = 64 << 20;
const cache = new Map<string, Loaded>();

export function cacheKey(t: PreviewTarget, limit: number, whole: boolean): string {
  return [t.profileId, t.bucket, t.key, limit, whole ? 1 : 0].join('\n');
}

export function cacheGet(key: string): Loaded | undefined {
  const v = cache.get(key);
  if (v && Date.now() - v.at > CACHE_TTL_MS) {
    cache.delete(key);
    return undefined;
  }
  if (v) {
    cache.delete(key); // 최근 사용으로 옮김
    cache.set(key, v);
  }
  return v;
}

export function cachePut(key: string, v: Loaded) {
  cache.set(key, v);
  let total = 0;
  for (const x of cache.values()) total += x.bytes.length;
  for (const [k, x] of cache) {
    if (cache.size <= CACHE_MAX_ITEMS && total <= CACHE_MAX_BYTES) break;
    if (k === key) continue;
    cache.delete(k);
    total -= x.bytes.length;
  }
}
