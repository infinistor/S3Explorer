import { locale } from '../i18n';

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

// 1024 단위로 사람이 읽기 쉬운 크기 문자열을 만든다.
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  let v = n;
  let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 2 : v < 100 ? 1 : 0)} ${UNITS[i]}`;
}

// 언어마다 한 번만 만든다
const dateFmts = new Map<string, Intl.DateTimeFormat>();
function dateFmt(): Intl.DateTimeFormat {
  const loc = locale();
  let f = dateFmts.get(loc);
  if (!f) {
    f = new Intl.DateTimeFormat(loc, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    dateFmts.set(loc, f);
  }
  return f;
}

// RFC3339 문자열을 로컬 시간으로 표시한다. 빈 값이면 빈 문자열.
export function formatDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dateFmt().format(d);
}

export function formatCount(n: number): string {
  return n.toLocaleString(locale());
}
