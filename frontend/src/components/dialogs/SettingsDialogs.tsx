// 버킷·객체 정보 화면의 [편집] 입력 창 (태그·퍼블릭 액세스 차단·암호화·객체 잠금·ACL)
import { useEffect, useState, type ReactNode } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Group,
  Modal,
  NumberInput,
  Radio,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';

import { ObjectService, type BucketInfo, type ObjectInfo, type Tag } from '../../api';
import { errorMessage } from '../../lib/errors';
import { KVEditor, type KV } from './ObjectDialogs';

export interface BucketTarget {
  profileId: string;
  bucket: string;
}

export interface ObjectTarget extends BucketTarget {
  key: string;
}

// ---- 공용 틀 ----

function SettingModal({
  title,
  children,
  onClose,
  onSave,
  saveLabel = '저장',
  saveDisabled,
  extra,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  /** 성공하면 알림 문구를 돌려준다 */
  onSave: () => Promise<string>;
  saveLabel?: string;
  saveDisabled?: boolean;
  /** 왼쪽 아래 추가 버튼 (설정 삭제 등) */
  extra?: (run: (fn: () => Promise<string>) => void, busy: boolean) => ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    try {
      const msg = await fn();
      notifications.show({ color: 'green', message: msg });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} size="lg" title={<Text fw={600}>{title}</Text>}>
      <Stack gap="sm">
        {children}
        {error && (
          <Alert color="red" title="저장하지 못했습니다" style={{ whiteSpace: 'pre-wrap' }}>
            {error}
          </Alert>
        )}
        <Group justify="space-between">
          <Group gap="xs">{extra?.((fn) => void run(fn), busy)}</Group>
          <Group gap="xs">
            <Button variant="subtle" onClick={onClose}>
              취소
            </Button>
            <Button loading={busy} disabled={saveDisabled} onClick={() => void run(onSave)}>
              {saveLabel}
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}

// ---- 버킷 태그 ----

export function BucketTagsModal({
  target,
  initial,
  onClose,
  onSaved,
}: {
  target: BucketTarget;
  initial: Tag[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [rows, setRows] = useState<KV[]>(() => initial.map((t) => ({ key: t.key, value: t.value })));
  const dup = rows.find((r, i) => r.key && rows.findIndex((x) => x.key === r.key) !== i);
  return (
    <SettingModal
      title={`버킷 태그 편집 · ${target.bucket}`}
      onClose={onClose}
      saveDisabled={!!dup}
      onSave={async () => {
        const tags = rows.filter((r) => r.key.trim()).map((r) => ({ key: r.key.trim(), value: r.value }));
        await ObjectService.SetBucketTags(target.profileId, target.bucket, tags);
        onSaved();
        return tags.length ? '버킷 태그를 저장했습니다' : '버킷 태그를 모두 지웠습니다';
      }}
    >
      <KVEditor rows={rows} onChange={setRows} keyLabel="키" max={50} />
      {dup && (
        <Text size="xs" c="red">
          키 "{dup.key}"가 중복됩니다
        </Text>
      )}
      <Text size="xs" c="dimmed">
        최대 50개. 모두 지우고 저장하면 버킷 태그가 삭제됩니다.
      </Text>
    </SettingModal>
  );
}

// ---- 퍼블릭 액세스 차단 ----

const PAB_FIELDS: { key: 'blockPublicAcls' | 'ignorePublicAcls' | 'blockPublicPolicy' | 'restrictPublicBuckets'; label: string; note: string }[] = [
  { key: 'blockPublicAcls', label: '새 퍼블릭 ACL 차단', note: 'BlockPublicAcls: 퍼블릭 권한을 주는 ACL 설정 요청을 거부' },
  { key: 'ignorePublicAcls', label: '기존 퍼블릭 ACL 무시', note: 'IgnorePublicAcls: 이미 있는 퍼블릭 ACL을 무시' },
  { key: 'blockPublicPolicy', label: '새 퍼블릭 정책 차단', note: 'BlockPublicPolicy: 퍼블릭 접근을 허용하는 버킷 정책 저장을 거부' },
  { key: 'restrictPublicBuckets', label: '퍼블릭 정책 접근 제한', note: 'RestrictPublicBuckets: 퍼블릭 정책이 있어도 외부 접근을 제한' },
];

export function PublicAccessModal({
  target,
  info,
  configured,
  onClose,
  onSaved,
}: {
  target: BucketTarget;
  info: BucketInfo;
  configured: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [v, setV] = useState({ ...info.publicAccess });
  const all = PAB_FIELDS.every((f) => v[f.key]);
  return (
    <SettingModal
      title={`퍼블릭 액세스 차단 · ${target.bucket}`}
      onClose={onClose}
      onSave={async () => {
        await ObjectService.SetPublicAccessBlock(target.profileId, target.bucket, v, false);
        onSaved();
        return '퍼블릭 액세스 차단 설정을 저장했습니다';
      }}
      extra={(run, busy) =>
        configured && (
          <Button
            variant="subtle"
            color="red"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await ObjectService.SetPublicAccessBlock(target.profileId, target.bucket, v, true);
                onSaved();
                return '퍼블릭 액세스 차단 설정을 삭제했습니다';
              })
            }
          >
            설정 삭제
          </Button>
        )
      }
    >
      <Switch
        label="모두 차단 (권장)"
        checked={all}
        onChange={(e) => {
          const on = e.currentTarget.checked;
          setV({ blockPublicAcls: on, ignorePublicAcls: on, blockPublicPolicy: on, restrictPublicBuckets: on });
        }}
      />
      <Stack gap={8} pl="md">
        {PAB_FIELDS.map((f) => (
          <Checkbox
            key={f.key}
            label={f.label}
            description={f.note}
            checked={v[f.key]}
            onChange={(e) => {
              const on = e.currentTarget.checked;
              setV((prev) => ({ ...prev, [f.key]: on }));
            }}
          />
        ))}
      </Stack>
    </SettingModal>
  );
}

// ---- 암호화 (버킷 기본값 / 객체) ----

const SSE_LABELS: Record<string, string> = {
  AES256: 'SSE-S3 (AES256) — S3가 관리하는 키',
  'aws:kms': 'SSE-KMS — AWS KMS 키',
  'aws:kms:dsse': 'DSSE-KMS — KMS 키로 이중 암호화',
};

function EncryptionFields({
  algorithm,
  kmsKeyId,
  bucketKey,
  noneLabel,
  onChange,
}: {
  algorithm: string;
  kmsKeyId: string;
  bucketKey: boolean;
  noneLabel: string;
  onChange: (v: { algorithm?: string; kmsKeyId?: string; bucketKey?: boolean }) => void;
}) {
  const kms = algorithm.startsWith('aws:kms');
  return (
    <>
      <Radio.Group value={algorithm || 'none'} onChange={(a) => onChange({ algorithm: a === 'none' ? '' : a })}>
        <Stack gap={6}>
          <Radio value="none" label={noneLabel} />
          {Object.entries(SSE_LABELS).map(([value, label]) => (
            <Radio key={value} value={value} label={label} />
          ))}
        </Stack>
      </Radio.Group>
      {kms && (
        <>
          <TextInput
            label="KMS 키"
            description="키 ID 또는 ARN. 비우면 AWS 관리형 키(aws/s3)를 씁니다."
            placeholder="arn:aws:kms:ap-northeast-2:123456789012:key/…"
            value={kmsKeyId}
            onChange={(e) => onChange({ kmsKeyId: e.currentTarget.value })}
          />
          <Checkbox
            label="S3 버킷 키 사용"
            description="KMS 요청 수와 비용을 줄입니다."
            checked={bucketKey}
            onChange={(e) => onChange({ bucketKey: e.currentTarget.checked })}
          />
        </>
      )}
    </>
  );
}

export function BucketEncryptionModal({
  target,
  info,
  onClose,
  onSaved,
}: {
  target: BucketTarget;
  info: BucketInfo;
  onClose: () => void;
  onSaved: () => void;
}) {
  const cur = info.encryption?.[0];
  const [algorithm, setAlgorithm] = useState(cur?.algorithm ?? 'AES256');
  const [kmsKeyId, setKmsKeyId] = useState(cur?.kmsKeyId ?? '');
  const [bucketKey, setBucketKey] = useState(cur?.bucketKeyEnabled ?? true);
  return (
    <SettingModal
      title={`기본 암호화 · ${target.bucket}`}
      onClose={onClose}
      onSave={async () => {
        await ObjectService.SetBucketEncryption(target.profileId, target.bucket, {
          algorithm,
          kmsKeyId: algorithm.startsWith('aws:kms') ? kmsKeyId.trim() : '',
          bucketKeyEnabled: bucketKey,
        });
        onSaved();
        return algorithm ? '기본 암호화를 저장했습니다' : '기본 암호화 설정을 삭제했습니다';
      }}
    >
      <Text size="xs" c="dimmed">
        이제부터 암호화 방식을 지정하지 않고 올리는 객체에 적용됩니다. 이미 있는 객체는 바뀌지 않습니다(객체 정보에서 객체별로 바꿀 수
        있습니다).
      </Text>
      <EncryptionFields
        algorithm={algorithm}
        kmsKeyId={kmsKeyId}
        bucketKey={bucketKey}
        noneLabel="설정 안 함 (설정 삭제)"
        onChange={(v) => {
          if (v.algorithm !== undefined) setAlgorithm(v.algorithm);
          if (v.kmsKeyId !== undefined) setKmsKeyId(v.kmsKeyId);
          if (v.bucketKey !== undefined) setBucketKey(v.bucketKey);
        }}
      />
    </SettingModal>
  );
}

export function ObjectEncryptionModal({
  target,
  info,
  onClose,
  onSaved,
}: {
  target: ObjectTarget;
  info: ObjectInfo;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [algorithm, setAlgorithm] = useState(info.serverSideEncryption || 'AES256');
  const [kmsKeyId, setKmsKeyId] = useState(info.kmsKeyId ?? '');
  const [bucketKey, setBucketKey] = useState(info.bucketKeyEnabled ?? false);
  const sseC = !!info.sseCustomerAlgorithm;
  return (
    <SettingModal
      title={`객체 암호화 변경 · ${target.key.slice(target.key.lastIndexOf('/') + 1)}`}
      onClose={onClose}
      saveLabel="변경"
      saveDisabled={sseC}
      onSave={async () => {
        await ObjectService.SetObjectEncryption(target.profileId, target.bucket, target.key, {
          algorithm,
          kmsKeyId: algorithm.startsWith('aws:kms') ? kmsKeyId.trim() : '',
          bucketKeyEnabled: bucketKey,
        });
        onSaved();
        return '객체 암호화를 바꿨습니다';
      }}
    >
      {sseC && <Alert color="orange">고객 제공 키(SSE-C)로 암호화된 객체는 키 없이 바꿀 수 없습니다.</Alert>}
      <EncryptionFields
        algorithm={algorithm}
        kmsKeyId={kmsKeyId}
        bucketKey={bucketKey}
        noneLabel="지정 안 함 (버킷 기본 암호화를 따름)"
        onChange={(v) => {
          if (v.algorithm !== undefined) setAlgorithm(v.algorithm);
          if (v.kmsKeyId !== undefined) setKmsKeyId(v.kmsKeyId);
          if (v.bucketKey !== undefined) setBucketKey(v.bucketKey);
        }}
      />
      <Text size="xs" c="dimmed">
        객체를 같은 키에 다시 복사해 바꿉니다. 내용·메타데이터·태그·스토리지 클래스는 유지되고 수정 시각은 바뀝니다. 버전 관리가 켜진
        버킷에서는 새 버전이 생깁니다.
      </Text>
    </SettingModal>
  );
}

// ---- 객체 잠금 (버킷 기본 보존) ----

export function BucketObjectLockModal({
  target,
  info,
  onClose,
  onSaved,
}: {
  target: BucketTarget;
  info: BucketInfo;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [mode, setMode] = useState(info.objectLockMode || '');
  const [amount, setAmount] = useState<number>(info.objectLockYears || info.objectLockDays || 30);
  const [unit, setUnit] = useState(info.objectLockYears ? 'years' : 'days');
  const enabled = info.objectLock === 'Enabled';
  const versioningOn = info.versioning === 'Enabled';
  return (
    <SettingModal
      title={`객체 잠금 · ${target.bucket}`}
      onClose={onClose}
      saveLabel={enabled ? '저장' : '객체 잠금 켜기'}
      saveDisabled={!versioningOn || (!!mode && !(amount > 0))}
      onSave={async () => {
        await ObjectService.SetBucketObjectLock(target.profileId, target.bucket, {
          mode,
          days: mode && unit === 'days' ? amount : 0,
          years: mode && unit === 'years' ? amount : 0,
        });
        onSaved();
        return enabled ? '객체 잠금 설정을 저장했습니다' : '객체 잠금을 켰습니다';
      }}
    >
      {!enabled && (
        <Alert color="orange" title="한 번 켜면 끌 수 없습니다">
          객체 잠금을 켜면 버킷에서 다시 끌 수 없고, 버전 관리도 일시 중지할 수 없게 됩니다.
        </Alert>
      )}
      {!versioningOn && <Alert color="red">버전 관리가 켜져 있어야 합니다. 먼저 버전 관리를 켜세요.</Alert>}
      <Radio.Group label="기본 보존 (새로 올리는 객체에 자동 적용)" value={mode || 'none'} onChange={(m) => setMode(m === 'none' ? '' : m)}>
        <Stack gap={6} mt={6}>
          <Radio value="none" label="기본 보존 없음" />
          <Radio value="GOVERNANCE" label="GOVERNANCE" description="특별 권한(s3:BypassGovernanceRetention)이 있으면 기한 전에 지우거나 바꿀 수 있음" />
          <Radio value="COMPLIANCE" label="COMPLIANCE" description="기한까지 누구도(루트 계정 포함) 지우거나 줄일 수 없음" />
        </Stack>
      </Radio.Group>
      {mode && (
        <Group gap="xs" align="flex-end">
          <NumberInput label="보존 기간" min={1} max={unit === 'years' ? 100 : 36500} value={amount} onChange={(v) => setAmount(Number(v) || 0)} w={140} />
          <Select
            data={[
              { value: 'days', label: '일' },
              { value: 'years', label: '년' },
            ]}
            value={unit}
            onChange={(v) => v && setUnit(v)}
            allowDeselect={false}
            w={90}
          />
        </Group>
      )}
      {mode === 'COMPLIANCE' && (
        <Alert color="red">COMPLIANCE로 보존된 객체는 기한이 지날 때까지 아무도 삭제할 수 없습니다. 기간을 신중히 정하세요.</Alert>
      )}
    </SettingModal>
  );
}

// ---- 객체 잠금 (객체 하나) ----

// RFC3339 ↔ datetime-local 입력값 (로컬 시간)
function toLocalInput(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function ObjectLockModal({
  target,
  info,
  onClose,
  onSaved,
}: {
  target: ObjectTarget;
  info: ObjectInfo;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [mode, setMode] = useState(info.objectLockMode || '');
  const [until, setUntil] = useState(() => toLocalInput(info.objectLockRetainUntil) || toLocalInput(new Date(Date.now() + 30 * 86400e3).toISOString()));
  const [legalHold, setLegalHold] = useState(info.objectLockLegalHold === 'ON');
  const [bypass, setBypass] = useState(false);

  const retentionChanged = mode !== (info.objectLockMode || '') || (!!mode && until !== toLocalInput(info.objectLockRetainUntil));
  const legalHoldChanged = legalHold !== (info.objectLockLegalHold === 'ON');
  const weakening = info.objectLockMode === 'GOVERNANCE' && retentionChanged;

  return (
    <SettingModal
      title={`객체 잠금 · ${target.key.slice(target.key.lastIndexOf('/') + 1)}`}
      onClose={onClose}
      saveDisabled={!retentionChanged && !legalHoldChanged}
      onSave={async () => {
        await ObjectService.SetObjectLock(
          target.profileId,
          target.bucket,
          target.key,
          { mode, retainUntil: mode ? new Date(until).toISOString() : '', legalHold, bypassGovernance: bypass },
          retentionChanged,
          legalHoldChanged,
        );
        onSaved();
        return '객체 잠금 설정을 저장했습니다';
      }}
    >
      <Text size="xs" c="dimmed">
        객체 잠금이 켜진 버킷에서만 쓸 수 있습니다. 현재 버전에 적용됩니다.
      </Text>
      <Radio.Group label="보존 기간" value={mode || 'none'} onChange={(m) => setMode(m === 'none' ? '' : m)}>
        <Stack gap={6} mt={6}>
          <Radio value="none" label="없음" disabled={info.objectLockMode === 'COMPLIANCE'} />
          <Radio value="GOVERNANCE" label="GOVERNANCE" disabled={info.objectLockMode === 'COMPLIANCE'} />
          <Radio value="COMPLIANCE" label="COMPLIANCE" description="기한까지 누구도 지우거나 줄일 수 없음" />
        </Stack>
      </Radio.Group>
      {mode && (
        <TextInput type="datetime-local" label="보존 기한" value={until} onChange={(e) => setUntil(e.currentTarget.value)} w={260} />
      )}
      {weakening && (
        <Checkbox
          label="GOVERNANCE 보존 우회 (기한 단축·해제에 필요, s3:BypassGovernanceRetention 권한)"
          checked={bypass}
          onChange={(e) => setBypass(e.currentTarget.checked)}
        />
      )}
      <Switch
        label="법적 보존 (Legal Hold)"
        description="켜 두는 동안 기한과 관계없이 삭제할 수 없습니다."
        checked={legalHold}
        onChange={(e) => setLegalHold(e.currentTarget.checked)}
      />
    </SettingModal>
  );
}

// ---- 객체 ACL ----

const CANNED_ACLS: { value: string; note: string }[] = [
  { value: 'private', note: '소유자만 모든 권한 (기본)' },
  { value: 'public-read', note: '모든 사람이 읽기 가능' },
  { value: 'public-read-write', note: '모든 사람이 읽기·쓰기 가능 (권장하지 않음)' },
  { value: 'authenticated-read', note: '인증된 모든 AWS 사용자가 읽기 가능' },
  { value: 'aws-exec-read', note: 'EC2가 AMI 번들을 읽을 수 있음' },
  { value: 'bucket-owner-read', note: '버킷 소유자가 읽기 가능' },
  { value: 'bucket-owner-full-control', note: '버킷 소유자도 모든 권한' },
];

export function ObjectAclModal({ target, onClose, onSaved }: { target: ObjectTarget; onClose: () => void; onSaved: () => void }) {
  const [acl, setAcl] = useState('private');
  useEffect(() => setAcl('private'), [target]);
  return (
    <SettingModal
      title={`객체 권한 (ACL) · ${target.key.slice(target.key.lastIndexOf('/') + 1)}`}
      onClose={onClose}
      saveLabel="적용"
      onSave={async () => {
        await ObjectService.SetObjectACL(target.profileId, target.bucket, target.key, acl);
        onSaved();
        return `ACL을 ${acl}(으)로 바꿨습니다`;
      }}
    >
      <Text size="xs" c="dimmed">
        미리 정의된 ACL로 권한을 통째로 바꿉니다. 버킷의 객체 소유권 설정이 "버킷 소유자 적용"이면 ACL을 바꿀 수 없습니다.
      </Text>
      <Radio.Group value={acl} onChange={setAcl}>
        <Stack gap={6}>
          {CANNED_ACLS.map((a) => (
            <Radio key={a.value} value={a.value} label={a.value} description={a.note} />
          ))}
        </Stack>
      </Radio.Group>
    </SettingModal>
  );
}

// ---- 서버 액세스 로그 ----

export function BucketLoggingModal({
  target,
  info,
  onClose,
  onSaved,
}: {
  target: BucketTarget;
  info: BucketInfo;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [targetBucket, setTargetBucket] = useState(info.logging?.targetBucket ?? '');
  const [prefix, setPrefix] = useState(info.logging?.targetPrefix || `logs/${target.bucket}/`);
  const enabled = !!info.logging?.targetBucket;
  return (
    <SettingModal
      title={`서버 액세스 로그 · ${target.bucket}`}
      onClose={onClose}
      saveDisabled={!targetBucket.trim()}
      onSave={async () => {
        await ObjectService.SetBucketLogging(target.profileId, target.bucket, { targetBucket: targetBucket.trim(), targetPrefix: prefix });
        onSaved();
        return '서버 액세스 로그 설정을 저장했습니다';
      }}
      extra={(run, busy) =>
        enabled && (
          <Button
            variant="subtle"
            color="red"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await ObjectService.SetBucketLogging(target.profileId, target.bucket, { targetBucket: '', targetPrefix: '' });
                onSaved();
                return '서버 액세스 로그를 껐습니다';
              })
            }
          >
            로그 끄기
          </Button>
        )
      }
    >
      <Text size="xs" c="dimmed">
        이 버킷에 대한 요청 기록을 대상 버킷에 파일로 남깁니다. 대상 버킷은 같은 리전에 있어야 하고, 로그 전달 권한(버킷 정책)이 필요합니다.
      </Text>
      <TextInput label="대상 버킷" placeholder="access-log-bucket" value={targetBucket} onChange={(e) => setTargetBucket(e.currentTarget.value)} data-autofocus />
      <TextInput label="접두어" description="로그 파일 키 앞에 붙습니다." value={prefix} onChange={(e) => setPrefix(e.currentTarget.value)} />
    </SettingModal>
  );
}
