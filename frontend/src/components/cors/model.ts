// CORS 규칙: AWS CLI 형식 JSON(get-bucket-cors의 CORSRules 항목) ↔ 편집용 값
// ID는 선택 항목이라 규칙은 목록 순서로 구분한다. 저장은 Go의 PutBucketConfig(cors)가 검사·전송한다.

import { t } from '../../i18n';

export interface CorsRule {
  raw: Record<string, unknown>;
  id: string;
  origins: string[];
  methods: string[];
  allowedHeaders: string[];
  exposeHeaders: string[];
  maxAge: number | '';
}

export const METHODS = ['GET', 'PUT', 'POST', 'DELETE', 'HEAD'];

type Obj = Record<string, unknown>;
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export function emptyRule(): CorsRule {
  return { raw: {}, id: '', origins: [], methods: ['GET'], allowedHeaders: [], exposeHeaders: [], maxAge: 3000 };
}

export function parseRule(raw: Obj): CorsRule {
  return {
    raw,
    id: typeof raw.ID === 'string' ? raw.ID : '',
    origins: strs(raw.AllowedOrigins),
    methods: strs(raw.AllowedMethods),
    allowedHeaders: strs(raw.AllowedHeaders),
    exposeHeaders: strs(raw.ExposeHeaders),
    maxAge: typeof raw.MaxAgeSeconds === 'number' ? raw.MaxAgeSeconds : '',
  };
}

const MANAGED = ['ID', 'AllowedOrigins', 'AllowedMethods', 'AllowedHeaders', 'ExposeHeaders', 'MaxAgeSeconds'];

export function toRaw(r: CorsRule): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(r.raw)) if (!MANAGED.includes(k)) out[k] = v;
  if (r.id.trim()) out.ID = r.id.trim();
  out.AllowedOrigins = r.origins;
  out.AllowedMethods = METHODS.filter((m) => r.methods.includes(m)); // 정해진 순서로
  if (r.allowedHeaders.length) out.AllowedHeaders = r.allowedHeaders;
  if (r.exposeHeaders.length) out.ExposeHeaders = r.exposeHeaders;
  if (r.maxAge !== '') out.MaxAgeSeconds = r.maxAge;
  return out;
}

export function validateRule(r: CorsRule): string[] {
  const errs: string[] = [];
  if (r.id.length > 255) errs.push(t('ID는 255자 이하여야 합니다.'));
  if (r.origins.length === 0) errs.push(t('허용 Origin을 하나 이상 입력하세요. 모든 곳을 허용하려면 * 를 넣으세요.'));
  for (const o of r.origins) {
    if ((o.match(/\*/g) ?? []).length > 1) errs.push(t('Origin에는 * 를 하나만 쓸 수 있습니다: {origin}', { origin: o }));
    else if (o !== '*' && !/^[a-z][a-z0-9+.-]*:\/\//i.test(o.replace('*', 'x')))
      errs.push(t('Origin은 * 또는 https://example.com 형식이어야 합니다: {origin}', { origin: o }));
  }
  if (r.methods.length === 0) errs.push(t('허용 메서드를 하나 이상 선택하세요.'));
  for (const h of r.allowedHeaders) if ((h.match(/\*/g) ?? []).length > 1) errs.push(t('허용 헤더에는 * 를 하나만 쓸 수 있습니다: {header}', { header: h }));
  if (r.maxAge !== '' && (!Number.isInteger(r.maxAge) || r.maxAge < 0)) errs.push(t('캐시 시간은 0 이상 정수(초)여야 합니다.'));
  return errs;
}

/** 목록 표시용: 값 목록을 줄여서 보여 준다 */
export function listText(values: string[], max = 3): string {
  if (values.length === 0) return '-';
  return values.length > max ? t('{list} 외 {count}개', { list: values.slice(0, max).join(', '), count: values.length - max }) : values.join(', ');
}
