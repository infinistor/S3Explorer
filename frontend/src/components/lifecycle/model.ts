// 수명 주기 규칙: AWS CLI 형식 JSON(get-bucket-lifecycle-configuration의 Rules 항목) ↔ 편집용 값
//
// 저장은 Go의 PutBucketConfig(lifecycle)가 검사·전송한다. 여기서는 화면 입력을 규칙으로 바꾸고
// S3가 거부할 조합을 저장 전에 알려 준다. 모르는 항목은 원본(raw)에서 그대로 유지한다.

import { t } from '../../i18n';

export type Num = number | '';

export interface LcTag {
  key: string;
  value: string;
}

export interface LcTransition {
  days: Num;
  storageClass: string;
}

export interface LcNoncurrentTransition {
  days: Num;
  storageClass: string;
  newerVersions: Num;
}

export interface LcRule {
  raw: Record<string, unknown>;
  id: string;
  enabled: boolean;
  // 대상
  prefix: string;
  tags: LcTag[];
  sizeGreater: Num; // 바이트, 이 값보다 큰 객체
  sizeLess: Num; // 바이트, 이 값보다 작은 객체
  // 작업 (켜짐 여부 + 값)
  currentTransition: boolean;
  transitions: LcTransition[];
  currentExpiration: boolean;
  expirationMode: 'days' | 'date';
  expirationDays: Num;
  expirationDate: string; // YYYY-MM-DD
  noncurrentTransition: boolean;
  noncurrentTransitions: LcNoncurrentTransition[];
  noncurrentExpiration: boolean;
  noncurrentDays: Num;
  noncurrentNewer: Num;
  expiredDeleteMarker: boolean;
  abortMultipart: boolean;
  abortDays: Num;
}

export const TRANSITION_CLASSES = ['STANDARD_IA', 'ONEZONE_IA', 'INTELLIGENT_TIERING', 'GLACIER_IR', 'GLACIER', 'DEEP_ARCHIVE'];

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined);
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v.filter((x) => obj(x)) as Obj[]) : []);
const num = (v: unknown): Num => (typeof v === 'number' && Number.isFinite(v) ? v : '');
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const tagOf = (it: Obj): LcTag => ({ key: str(it.Key), value: str(it.Value) });

export function emptyRule(): LcRule {
  return {
    raw: {},
    id: '',
    enabled: true,
    prefix: '',
    tags: [],
    sizeGreater: '',
    sizeLess: '',
    currentTransition: false,
    transitions: [{ days: 30, storageClass: 'STANDARD_IA' }],
    currentExpiration: false,
    expirationMode: 'days',
    expirationDays: 365,
    expirationDate: '',
    noncurrentTransition: false,
    noncurrentTransitions: [{ days: 30, storageClass: 'STANDARD_IA', newerVersions: '' }],
    noncurrentExpiration: false,
    noncurrentDays: 30,
    noncurrentNewer: '',
    expiredDeleteMarker: false,
    abortMultipart: false,
    abortDays: 7,
  };
}

/** JSON 규칙 하나를 편집용 값으로 바꾼다 */
export function parseRule(raw: Obj): LcRule {
  const r = emptyRule();
  r.raw = raw;
  r.id = str(raw.ID);
  r.enabled = raw.Status !== 'Disabled';

  const filter = obj(raw.Filter);
  const and = obj(filter?.And);
  r.prefix = str(and?.Prefix ?? filter?.Prefix ?? raw.Prefix);
  const tag = obj(filter?.Tag);
  r.tags = tag ? [tagOf(tag)] : arr(and?.Tags).map(tagOf);
  r.sizeGreater = num(and?.ObjectSizeGreaterThan ?? filter?.ObjectSizeGreaterThan);
  r.sizeLess = num(and?.ObjectSizeLessThan ?? filter?.ObjectSizeLessThan);

  const transitions = arr(raw.Transitions);
  if (transitions.length) {
    r.currentTransition = true;
    r.transitions = transitions.map((it) => ({ days: num(it.Days), storageClass: str(it.StorageClass) }));
  }
  const exp = obj(raw.Expiration);
  if (exp) {
    if (exp.Date) {
      r.currentExpiration = true;
      r.expirationMode = 'date';
      r.expirationDate = str(exp.Date).slice(0, 10);
    } else if (num(exp.Days) !== '') {
      r.currentExpiration = true;
      r.expirationDays = num(exp.Days);
    }
    r.expiredDeleteMarker = exp.ExpiredObjectDeleteMarker === true || exp.ExpiredObjectDeleteMarker === 'true';
  }
  const nts = arr(raw.NoncurrentVersionTransitions);
  if (nts.length) {
    r.noncurrentTransition = true;
    r.noncurrentTransitions = nts.map((it) => ({
      days: num(it.NoncurrentDays),
      storageClass: str(it.StorageClass),
      newerVersions: num(it.NewerNoncurrentVersions),
    }));
  }
  const nexp = obj(raw.NoncurrentVersionExpiration);
  if (nexp) {
    r.noncurrentExpiration = true;
    r.noncurrentDays = num(nexp.NoncurrentDays);
    r.noncurrentNewer = num(nexp.NewerNoncurrentVersions);
  }
  const abort = obj(raw.AbortIncompleteMultipartUpload);
  if (abort) {
    r.abortMultipart = true;
    r.abortDays = num(abort.DaysAfterInitiation);
  }
  return r;
}

const MANAGED = [
  'ID',
  'Status',
  'Filter',
  'Prefix',
  'Expiration',
  'Transitions',
  'NoncurrentVersionTransitions',
  'NoncurrentVersionExpiration',
  'AbortIncompleteMultipartUpload',
];

/** 편집용 값을 JSON 규칙으로 바꾼다 (모르는 항목은 원본 유지) */
export function toRaw(r: LcRule): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(r.raw)) if (!MANAGED.includes(k)) out[k] = v;
  out.ID = r.id.trim();
  out.Status = r.enabled ? 'Enabled' : 'Disabled';

  // 필터: 조건이 하나면 단독, 여럿이면 And
  const tags = r.tags.filter((it) => it.key.trim()).map((it) => ({ Key: it.key.trim(), Value: it.value }));
  const conds: Obj = {};
  if (r.prefix) conds.Prefix = r.prefix;
  if (r.sizeGreater !== '') conds.ObjectSizeGreaterThan = r.sizeGreater;
  if (r.sizeLess !== '') conds.ObjectSizeLessThan = r.sizeLess;
  const count = Object.keys(conds).length + tags.length;
  if (count === 0) out.Filter = { Prefix: '' };
  else if (count === 1 && tags.length === 1) out.Filter = { Tag: tags[0] };
  else if (count === 1) out.Filter = conds;
  else out.Filter = { And: { ...conds, ...(tags.length ? { Tags: tags } : {}) } };

  if (r.currentTransition) out.Transitions = r.transitions.map((it) => ({ Days: it.days, StorageClass: it.storageClass.trim() }));
  const exp: Obj = {};
  if (r.currentExpiration) {
    if (r.expirationMode === 'date') exp.Date = `${r.expirationDate}T00:00:00Z`;
    else exp.Days = r.expirationDays;
  }
  if (r.expiredDeleteMarker) exp.ExpiredObjectDeleteMarker = true;
  if (Object.keys(exp).length) out.Expiration = exp;
  if (r.noncurrentTransition)
    out.NoncurrentVersionTransitions = r.noncurrentTransitions.map((it) => ({
      NoncurrentDays: it.days,
      StorageClass: it.storageClass.trim(),
      ...(it.newerVersions !== '' ? { NewerNoncurrentVersions: it.newerVersions } : {}),
    }));
  if (r.noncurrentExpiration)
    out.NoncurrentVersionExpiration = {
      NoncurrentDays: r.noncurrentDays,
      ...(r.noncurrentNewer !== '' ? { NewerNoncurrentVersions: r.noncurrentNewer } : {}),
    };
  if (r.abortMultipart) out.AbortIncompleteMultipartUpload = { DaysAfterInitiation: r.abortDays };
  return out;
}

/** 저장 전 검사. 문제가 없으면 빈 배열 */
export function validateRule(r: LcRule, otherIds: string[]): string[] {
  const errs: string[] = [];
  const id = r.id.trim();
  const posInt = (v: Num, min = 1): v is number => v !== '' && Number.isInteger(v) && v >= min;
  if (!id) errs.push(t('규칙 이름(ID)을 입력하세요.'));
  else if (id.length > 255) errs.push(t('규칙 이름은 255자 이하여야 합니다.'));
  else if (otherIds.includes(id)) errs.push(t('같은 이름의 규칙이 이미 있습니다: {id}', { id }));

  const tagKeys = r.tags.map((it) => it.key.trim());
  if (r.tags.some((it) => !it.key.trim())) errs.push(t('태그 키가 비어 있습니다.'));
  if (new Set(tagKeys).size !== tagKeys.length) errs.push(t('태그 키가 중복됩니다.'));
  if (r.sizeGreater !== '' && r.sizeLess !== '' && r.sizeLess <= r.sizeGreater) errs.push(t('최대 크기는 최소 크기보다 커야 합니다.'));

  const any =
    r.currentTransition || r.currentExpiration || r.noncurrentTransition || r.noncurrentExpiration || r.expiredDeleteMarker || r.abortMultipart;
  if (!any) errs.push(t('작업을 하나 이상 선택하세요.'));

  const ia = (c: string) => c === 'STANDARD_IA' || c === 'ONEZONE_IA';
  if (r.currentTransition) {
    r.transitions.forEach((it, i) => {
      if (!posInt(it.days, 0)) errs.push(t('현재 버전 전환 {n}: 일수를 0 이상 정수로 입력하세요.', { n: i + 1 }));
      else if (ia(it.storageClass) && it.days < 30) errs.push(t('현재 버전 전환 {n}: {cls}로는 생성 후 30일 이상부터 전환할 수 있습니다.', { n: i + 1, cls: it.storageClass }));
      if (!it.storageClass.trim()) errs.push(t('현재 버전 전환 {n}: 스토리지 클래스를 선택하세요.', { n: i + 1 }));
    });
    if (new Set(r.transitions.map((it) => it.storageClass)).size !== r.transitions.length) errs.push(t('현재 버전 전환에 같은 스토리지 클래스가 두 번 있습니다.'));
  }
  if (r.currentExpiration) {
    if (r.expirationMode === 'days' && !posInt(r.expirationDays)) errs.push(t('현재 버전 만료 일수를 1 이상 정수로 입력하세요.'));
    if (r.expirationMode === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(r.expirationDate)) errs.push(t('현재 버전 만료 날짜를 선택하세요.'));
    if (r.expirationMode === 'days' && r.currentTransition && posInt(r.expirationDays)) {
      const maxT = Math.max(...r.transitions.map((it) => (it.days === '' ? 0 : it.days)));
      if (r.expirationDays <= maxT) errs.push(t('현재 버전 만료 일수는 전환 일수보다 커야 합니다.'));
    }
  }
  if (r.noncurrentTransition) {
    r.noncurrentTransitions.forEach((it, i) => {
      if (!posInt(it.days)) errs.push(t('이전 버전 전환 {n}: 일수를 1 이상 정수로 입력하세요.', { n: i + 1 }));
      else if (ia(it.storageClass) && it.days < 30) errs.push(t('이전 버전 전환 {n}: {cls}로는 30일 이상부터 전환할 수 있습니다.', { n: i + 1, cls: it.storageClass }));
      if (!it.storageClass.trim()) errs.push(t('이전 버전 전환 {n}: 스토리지 클래스를 선택하세요.', { n: i + 1 }));
      if (it.newerVersions !== '' && !posInt(it.newerVersions)) errs.push(t('이전 버전 전환 {n}: 유지할 버전 수는 1 이상이어야 합니다.', { n: i + 1 }));
    });
  }
  if (r.noncurrentExpiration) {
    if (!posInt(r.noncurrentDays)) errs.push(t('이전 버전 삭제 일수를 1 이상 정수로 입력하세요.'));
    if (r.noncurrentNewer !== '' && !posInt(r.noncurrentNewer)) errs.push(t('유지할 이전 버전 수는 1 이상이어야 합니다.'));
  }
  if (r.expiredDeleteMarker && r.currentExpiration)
    errs.push(t('"만료된 삭제 마커 정리"는 "현재 버전 만료"와 한 규칙에 함께 쓸 수 없습니다. 규칙을 나누세요.'));
  if (r.tags.length && (r.expiredDeleteMarker || r.abortMultipart))
    errs.push(t('태그 필터가 있는 규칙에는 "만료된 삭제 마커 정리"와 "미완료 멀티파트 업로드 정리"를 쓸 수 없습니다.'));
  if (r.abortMultipart && !posInt(r.abortDays)) errs.push(t('미완료 멀티파트 업로드 정리 일수를 1 이상 정수로 입력하세요.'));
  return errs;
}

// ---- 목록 표시용 요약 ----

export function scopeText(r: LcRule): string {
  const parts: string[] = [];
  if (r.prefix) parts.push(t('접두어 {prefix}', { prefix: r.prefix }));
  if (r.tags.length) parts.push(t('태그 {count}개', { count: r.tags.length }));
  if (r.sizeGreater !== '' || r.sizeLess !== '') parts.push(t('크기'));
  return parts.length ? parts.join(', ') : t('버킷 전체');
}

export function currentText(r: LcRule): string {
  const parts: string[] = [];
  if (r.currentTransition) parts.push(...r.transitions.map((it) => t('{days}일 → {cls}', { days: it.days, cls: it.storageClass })));
  if (r.currentExpiration) parts.push(
      r.expirationMode === 'date'
        ? t('{date} 만료', { date: r.expirationDate })
        : t('{days}일 후 만료', { days: r.expirationDays }),
    );
  return parts.join(', ');
}

export function noncurrentText(r: LcRule): string {
  const parts: string[] = [];
  if (r.noncurrentTransition) parts.push(...r.noncurrentTransitions.map((it) => t('{days}일 → {cls}', { days: it.days, cls: it.storageClass })));
  if (r.noncurrentExpiration)
    parts.push(
      r.noncurrentNewer !== ''
        ? t('{days}일 후 삭제 (최근 {count}개 유지)', { days: r.noncurrentDays, count: r.noncurrentNewer })
        : t('{days}일 후 삭제', { days: r.noncurrentDays }),
    );
  return parts.join(', ');
}
