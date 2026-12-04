// 복제 규칙: AWS CLI 형식 JSON(get-bucket-replication의 Rules 항목) ↔ 편집용 값
// 저장은 Go의 PutBucketConfig(replication)가 검사·전송한다. 모르는 항목은 원본(raw)에서 유지한다.

import { t } from '../../i18n';

export interface RpTag {
  key: string;
  value: string;
}

export interface RpRule {
  raw: Record<string, unknown>;
  id: string;
  enabled: boolean;
  priority: number | '';
  prefix: string;
  tags: RpTag[];
  targetBucket: string; // 버킷 이름 또는 ARN 전체
  targetRegion: string;
  storageClass: string; // 비우면 원본과 같음
  deleteMarker: boolean;
}

/** 역할을 쓰지 않는 S3 호환 스토리지용 기본 Role (SDK가 Role을 필수로 검사하므로 형식만 맞춘 값) */
export const PLACEHOLDER_ROLE = 'arn:aws:iam::000000000000:role/replication';

export const DEST_CLASSES = ['STANDARD', 'STANDARD_IA', 'ONEZONE_IA', 'INTELLIGENT_TIERING', 'GLACIER_IR', 'GLACIER', 'DEEP_ARCHIVE'];

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined);
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v.filter((x) => obj(x)) as Obj[]) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function emptyRule(priority: number): RpRule {
  return {
    raw: {},
    id: '',
    enabled: true,
    priority,
    prefix: '',
    tags: [],
    targetBucket: '',
    targetRegion: '',
    storageClass: '',
    deleteMarker: false,
  };
}

/** 대상 ARN(arn:aws:s3:<리전>:<계정>:<버킷>)을 버킷 이름과 리전으로 나눈다. ARN이 아니면 그대로 버킷 이름. */
export function splitArn(arn: string): { bucket: string; region: string } {
  if (!arn.startsWith('arn:')) return { bucket: arn, region: '' };
  const parts = arn.split(':');
  if (parts.length < 6 || parts[2] !== 's3') return { bucket: arn, region: '' };
  // 계정 칸이 있으면 ARN을 그대로 보여 줘야 정보가 사라지지 않는다
  if (parts[4]) return { bucket: arn, region: '' };
  return { bucket: parts.slice(5).join(':'), region: parts[3] };
}

export function joinArn(bucket: string, region: string): string {
  const b = bucket.trim();
  if (b.startsWith('arn:')) return b;
  return `arn:aws:s3:${region.trim()}::${b}`;
}

export function parseRule(raw: Obj): RpRule {
  const r = emptyRule(typeof raw.Priority === 'number' ? raw.Priority : 1);
  r.raw = raw;
  r.id = str(raw.ID);
  r.enabled = raw.Status !== 'Disabled';
  const filter = obj(raw.Filter);
  const and = obj(filter?.And);
  r.prefix = str(and?.Prefix ?? filter?.Prefix ?? raw.Prefix);
  const tag = obj(filter?.Tag);
  r.tags = (tag ? [tag] : arr(and?.Tags)).map((it) => ({ key: str(it.Key), value: str(it.Value) }));
  const dest = obj(raw.Destination);
  const { bucket, region } = splitArn(str(dest?.Bucket));
  r.targetBucket = bucket;
  r.targetRegion = region;
  r.storageClass = str(dest?.StorageClass);
  r.deleteMarker = str(obj(raw.DeleteMarkerReplication)?.Status) === 'Enabled';
  return r;
}

const MANAGED = ['ID', 'Status', 'Priority', 'Filter', 'Prefix', 'DeleteMarkerReplication'];

export function toRaw(r: RpRule): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(r.raw)) if (!MANAGED.includes(k)) out[k] = v;
  out.ID = r.id.trim();
  out.Status = r.enabled ? 'Enabled' : 'Disabled';
  out.Priority = r.priority;

  const tags = r.tags.filter((it) => it.key.trim()).map((it) => ({ Key: it.key.trim(), Value: it.value }));
  if (r.prefix && tags.length) out.Filter = { And: { Prefix: r.prefix, Tags: tags } };
  else if (tags.length > 1) out.Filter = { And: { Tags: tags } };
  else if (tags.length === 1) out.Filter = { Tag: tags[0] };
  else out.Filter = { Prefix: r.prefix };

  // 대상: 기존 Destination의 다른 항목(계정·암호화 등)은 유지
  const dest: Obj = { ...(obj(r.raw.Destination) ?? {}) };
  dest.Bucket = joinArn(r.targetBucket, r.targetRegion);
  if (r.storageClass.trim()) dest.StorageClass = r.storageClass.trim();
  else delete dest.StorageClass;
  out.Destination = dest;
  out.DeleteMarkerReplication = { Status: r.deleteMarker ? 'Enabled' : 'Disabled' };
  return out;
}

export function validateRule(r: RpRule, others: RpRule[]): string[] {
  const errs: string[] = [];
  const id = r.id.trim();
  if (!id) errs.push(t('규칙 이름(ID)을 입력하세요.'));
  else if (id.length > 255) errs.push(t('규칙 이름은 255자 이하여야 합니다.'));
  else if (others.some((o) => o.id === id)) errs.push(t('같은 이름의 규칙이 이미 있습니다: {id}', { id }));
  if (r.priority === '' || !Number.isInteger(r.priority) || r.priority < 0) errs.push(t('우선순위를 0 이상 정수로 입력하세요.'));
  else if (others.some((o) => o.priority === r.priority))
    errs.push(t('우선순위 {priority}을(를) 다른 규칙이 이미 쓰고 있습니다. 규칙마다 달라야 합니다.', { priority: r.priority }));
  const keys = r.tags.map((it) => it.key.trim());
  if (keys.some((k) => !k)) errs.push(t('태그 키가 비어 있습니다.'));
  if (new Set(keys).size !== keys.length) errs.push(t('태그 키가 중복됩니다.'));
  if (!r.targetBucket.trim()) errs.push(t('대상 버킷을 입력하세요.'));
  return errs;
}

export function scopeText(r: RpRule): string {
  return r.prefix || r.tags.length ? t('필터링됨') : t('전체 버킷');
}
