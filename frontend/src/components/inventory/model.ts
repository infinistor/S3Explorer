// 인벤토리 설정: AWS CLI 형식 JSON(get-bucket-inventory-configuration의 InventoryConfiguration) ↔ 편집용 값
// 저장은 Go의 PutBucketConfig(inventory)가 목록 전체를 받아, 바뀐 설정은 저장하고 빠진 Id는 삭제한다.

import { joinArn, splitArn } from '../replication/model';
import { t, tk } from '../../i18n';

export interface InvRule {
  raw: Record<string, unknown>;
  id: string;
  enabled: boolean;
  prefix: string;
  currentOnly: boolean; // IncludedObjectVersions: Current(현재 버전만) / All
  targetBucket: string; // 버킷 이름 또는 ARN
  targetRegion: string;
  targetPrefix: string;
  format: string; // CSV / ORC / Parquet
  frequency: string; // Daily / Weekly
  fields: string[]; // OptionalFields
}

export const FORMATS = ['CSV', 'ORC', 'Parquet'];

/** 추가 필드 (OptionalFields). 라벨은 포털 화면과 같게 */
export const OPTIONAL_FIELDS: { value: string; label: string }[] = [
  { value: 'Size', label: tk('크기') },
  { value: 'LastModifiedDate', label: tk('마지막 수정') },
  { value: 'IsMultipartUploaded', label: tk('멀티파트 업로드') },
  { value: 'ReplicationStatus', label: tk('복제 상태') },
  { value: 'EncryptionStatus', label: tk('암호화') },
  { value: 'BucketKeyStatus', label: tk('버킷 키 상태') },
  { value: 'StorageClass', label: tk('스토리지 클래스') },
  { value: 'IntelligentTieringAccessTier', label: tk('Intelligent-Tiering 액세스 계층') },
  { value: 'ETag', label: 'ETag' },
  { value: 'ChecksumAlgorithm', label: tk('체크섬 함수') },
  { value: 'ObjectLockMode', label: tk('보존 모드') },
  { value: 'ObjectLockRetainUntilDate', label: tk('다음 날짜까지 보존') },
  { value: 'ObjectLockLegalHoldStatus', label: tk('법적 보존 상태') },
  { value: 'ObjectAccessControlList', label: tk('객체 ACL') },
  { value: 'ObjectOwner', label: tk('객체 소유자') },
];

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function emptyRule(): InvRule {
  return {
    raw: {},
    id: '',
    enabled: true,
    prefix: '',
    currentOnly: true,
    targetBucket: '',
    targetRegion: '',
    targetPrefix: '',
    format: 'CSV',
    frequency: 'Daily',
    fields: ['Size', 'LastModifiedDate', 'StorageClass', 'ETag'],
  };
}

export function parseRule(raw: Obj): InvRule {
  const r = emptyRule();
  r.raw = raw;
  r.id = str(raw.Id);
  r.enabled = raw.IsEnabled !== false;
  r.prefix = str(obj(raw.Filter)?.Prefix);
  r.currentOnly = raw.IncludedObjectVersions !== 'All';
  const dest = obj(obj(raw.Destination)?.S3BucketDestination);
  const { bucket, region } = splitArn(str(dest?.Bucket));
  r.targetBucket = bucket;
  r.targetRegion = region;
  r.targetPrefix = str(dest?.Prefix);
  r.format = str(dest?.Format) || 'CSV';
  r.frequency = str(obj(raw.Schedule)?.Frequency) || 'Daily';
  r.fields = Array.isArray(raw.OptionalFields) ? raw.OptionalFields.filter((f): f is string => typeof f === 'string') : [];
  return r;
}

const MANAGED = ['Id', 'IsEnabled', 'Filter', 'IncludedObjectVersions', 'Schedule', 'OptionalFields'];

export function toRaw(r: InvRule): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(r.raw)) if (!MANAGED.includes(k)) out[k] = v;
  out.Id = r.id.trim();
  out.IsEnabled = r.enabled;
  if (r.prefix) out.Filter = { Prefix: r.prefix };
  out.IncludedObjectVersions = r.currentOnly ? 'Current' : 'All';
  out.Schedule = { Frequency: r.frequency };
  if (r.fields.length) out.OptionalFields = r.fields;
  // 대상: 기존 S3BucketDestination의 다른 항목(계정·암호화)은 유지
  const prevDest = obj(obj(r.raw.Destination)?.S3BucketDestination) ?? {};
  const dest: Obj = { ...prevDest, Bucket: joinArn(r.targetBucket, r.targetRegion), Format: r.format };
  if (r.targetPrefix) dest.Prefix = r.targetPrefix;
  else delete dest.Prefix;
  out.Destination = { ...(obj(r.raw.Destination) ?? {}), S3BucketDestination: dest };
  return out;
}

export function validateRule(r: InvRule, otherIds: string[]): string[] {
  const errs: string[] = [];
  const id = r.id.trim();
  if (!id) errs.push(t('이름(Id)을 입력하세요.'));
  else if (!/^[A-Za-z0-9._-]+$/.test(id)) errs.push(t('이름은 영문·숫자와 . _ - 만 쓸 수 있습니다.'));
  else if (id.length > 64) errs.push(t('이름은 64자 이하여야 합니다.'));
  else if (otherIds.includes(id)) errs.push(t('같은 이름의 설정이 이미 있습니다: {id}', { id }));
  if (!r.targetBucket.trim()) errs.push(t('대상 버킷을 입력하세요.'));
  return errs;
}

export function scopeText(r: InvRule): string {
  return r.prefix ? t('필터링됨') : t('전체 버킷');
}

/** 대상 표시: S3://버킷/접두어 */
export function targetText(r: InvRule): string {
  return `S3://${r.targetBucket}/${r.targetPrefix}`;
}

/** 인벤토리 결과가 쌓이는 폴더: <대상 접두어>/<원본 버킷>/<설정 ID>/ */
export function resultPrefix(r: InvRule, sourceBucket: string): string {
  const p = r.targetPrefix ? (r.targetPrefix.endsWith('/') ? r.targetPrefix : `${r.targetPrefix}/`) : '';
  return `${p}${sourceBucket}/${r.id}/`;
}
