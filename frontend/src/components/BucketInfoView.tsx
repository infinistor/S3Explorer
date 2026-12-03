import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Badge, Button, Code, Group, Loader, Stack, Table, Text } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconEdit } from '@tabler/icons-react';
import { ConfigKind, Kind, ObjectService, type BucketInfo } from '../api';
import { useAppStore } from '../stores/app';
import { errorMessage, isCancelError } from '../lib/errors';
import { formatDate } from '../lib/format';
import { BucketConfigModal, type BucketConfigTarget } from './dialogs/BucketConfigModal';
import { LifecycleManager } from './lifecycle/LifecycleManager';
import { ReplicationManager } from './replication/ReplicationManager';
import { InventoryManager } from './inventory/InventoryManager';
import { CorsManager } from './cors/CorsManager';
import { NotificationManager } from './notification/NotificationManager';
import { KIND_LABELS, eventsText } from './notification/model';
import { WebsiteModal } from './website/WebsiteModal';
import { AclModal, OWNERSHIP_LABELS } from './dialogs/AclModal';
import {
  BucketEncryptionModal,
  BucketLoggingModal,
  BucketObjectLockModal,
  BucketTagsModal,
  PublicAccessModal,
} from './dialogs/SettingsDialogs';
import { Copyable, InfoGrid, KV, OnOff, PairTable, Section, StatusNote, type Row } from './InfoParts';

export interface BucketRef {
  profileId: string;
  bucket: string;
}

interface Props {
  target: BucketRef;
  /** 바뀌면 다시 조회한다 */
  refreshKey: number;
}

function versioningLabel(v: string): ReactNode {
  if (v === 'Enabled')
    return (
      <Badge size="sm" variant="light" color="teal">
        사용 중
      </Badge>
    );
  if (v === 'Suspended')
    return (
      <Badge size="sm" variant="light" color="orange">
        일시 중지
      </Badge>
    );
  return (
    <Badge size="sm" variant="light" color="gray">
      사용 안 함
    </Badge>
  );
}

/** AWS 웹 사이트 엔드포인트. 예전 리전은 s3-website-리전, 그 밖은 s3-website.리전 형식이다. */
const DASH_REGIONS = ['us-east-1', 'us-west-1', 'us-west-2', 'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1', 'eu-west-1', 'sa-east-1', 'us-gov-west-1'];
function websiteEndpoint(bucket: string, region: string): string {
  const r = region || 'us-east-1';
  return `http://${bucket}.s3-website${DASH_REGIONS.includes(r) ? '-' : '.'}${r}.amazonaws.com`;
}

function GrantTable({ grants }: { grants: BucketInfo['grants'] }) {
  if (!grants?.length)
    return (
      <Text size="sm" c="dimmed">
        권한 없음
      </Text>
    );
  return (
    <Table withTableBorder verticalSpacing={4} layout="fixed">
      <Table.Thead>
        <Table.Tr>
          <Table.Th>대상</Table.Th>
          <Table.Th w={130}>권한</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {grants.map((g, i) => (
          <Table.Tr key={i}>
            <Table.Td style={{ wordBreak: 'break-all' }}>{g.grantee || '-'}</Table.Td>
            <Table.Td>
              <Badge size="sm" variant="light" color={/AllUsers/.test(g.grantee) ? 'orange' : 'gray'}>
                {g.permission}
              </Badge>
            </Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function retentionLabel(info: BucketInfo): string {
  if (!info.objectLockMode) return '기본 보존 없음';
  const period = info.objectLockYears ? `${info.objectLockYears}년` : info.objectLockDays ? `${info.objectLockDays}일` : '';
  return `${info.objectLockMode}${period ? ` · ${period}` : ''}`;
}

/** 버킷의 기본 설정 정보 (상세 정보 패널 내용) */
export function BucketInfoView({ target, refreshKey }: Props) {
  const [info, setInfo] = useState<BucketInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);
  const [changing, setChanging] = useState(false);
  const [editing, setEditing] = useState<BucketConfigTarget | null>(null);
  // 입력 창으로 편집하는 항목
  const [form, setForm] = useState<
    | 'encryption'
    | 'objectLock'
    | 'publicAccess'
    | 'tags'
    | 'logging'
    | 'lifecycle'
    | 'replication'
    | 'inventory'
    | 'cors'
    | 'acl'
    | 'website'
    | 'notification'
    | null
  >(null);
  const profileKind = useAppStore((s) => s.profiles.find((p) => p.id === target.profileId)?.kind);

  useEffect(() => {
    setInfo(null);
    setError(null);
    const call = ObjectService.GetBucketInfo(target.profileId, target.bucket);
    call.then(setInfo).catch((err) => {
      if (!isCancelError(err)) setError(errorMessage(err));
    });
    return () => {
      void call.cancel();
    };
  }, [target.profileId, target.bucket, refreshKey, localRefresh]);

  // 버전 관리 켜기 / 일시 중지. 한 번 켜면 끌 수 없고 일시 중지만 된다.
  const changeVersioning = (enable: boolean) =>
    modals.openConfirmModal({
      title: enable ? '버전 관리 켜기' : '버전 관리 일시 중지',
      children: (
        <Text size="sm">
          {enable
            ? '이제부터 객체를 덮어쓰거나 삭제해도 이전 버전이 남습니다. 남은 버전도 저장 용량을 차지합니다. 한 번 켜면 끌 수 없고 일시 중지만 할 수 있습니다.'
            : '이제부터 덮어쓰거나 삭제하면 이전 버전이 남지 않습니다. 이미 남아 있는 버전은 그대로 유지됩니다.'}
        </Text>
      ),
      labels: { confirm: enable ? '켜기' : '일시 중지', cancel: '취소' },
      confirmProps: { color: enable ? undefined : 'orange' },
      onConfirm: async () => {
        setChanging(true);
        try {
          await ObjectService.SetVersioning(target.profileId, target.bucket, enable);
          notifications.show({ color: 'green', message: enable ? '버전 관리를 켰습니다' : '버전 관리를 일시 중지했습니다' });
          setLocalRefresh((v) => v + 1);
        } catch (err) {
          notifications.show({ color: 'red', title: '버전 관리 설정 실패', message: errorMessage(err), autoClose: 8000 });
        } finally {
          setChanging(false);
        }
      },
    });

  const sec = (name: string) => info?.sections?.[name] ?? null;
  const refreshInfo = () => setLocalRefresh((v) => v + 1);
  // 지원하지 않는 스토리지가 아니면 편집 버튼을 둔다 (설정이 없거나 조회에 실패해도 새로 저장할 수 있다)
  const formButton = (section: string, f: NonNullable<typeof form>) =>
    sec(section)?.state === 'unsupported' ? null : (
      <Button size="compact-xs" variant="subtle" leftSection={<IconEdit size={12} />} onClick={() => setForm(f)}>
        편집
      </Button>
    );
  const editButton = (section: string, kind: ConfigKind) =>
    sec(section)?.state === 'unsupported' ? null : (
      <Button
        size="compact-xs"
        variant="subtle"
        leftSection={<IconEdit size={12} />}
        onClick={() => setEditing({ profileId: target.profileId, bucket: target.bucket, kind })}
      >
        편집
      </Button>
    );
  const s3uri = `s3://${target.bucket}`;
  const loading = !info && !error;

  return (
    <Stack gap="md">
      <div>
        <Text size="xs" c="dimmed">
          버킷
        </Text>
        <Group gap={4} wrap="nowrap">
          <Code style={{ wordBreak: 'break-all' }}>{s3uri}</Code>
          <Copyable value={target.bucket} label="이름 복사" />
        </Group>
      </div>

      {error && <Alert color="red">{error}</Alert>}
      {loading && (
        <Group gap="xs">
          <Loader size="sm" />
          <Text size="sm" c="dimmed">
            설정을 조회하는 중…
          </Text>
        </Group>
      )}

      {info && (
        <InfoGrid>
          <Section title="일반">
            <KV
              rows={[
                ['이름', info.name],
                [
                  '생성일',
                  sec('general')?.state === 'ok' ? formatDate(info.creationDate) || '-' : <StatusNote status={sec('general')} />,
                ],
                [
                  '리전',
                  sec('region')?.state === 'ok' ? info.region || 'us-east-1 (기본)' : <StatusNote status={sec('region')} />,
                ],
                ['소유자', sec('owner')?.state === 'ok' ? info.owner : <StatusNote status={sec('owner')} />],
              ]}
            />
          </Section>

          <Section title="버전 관리" status={sec('versioning')}>
            <KV
              rows={[
                ['상태', versioningLabel(info.versioning)],
                ...(info.mfaDelete ? ([['MFA Delete', info.mfaDelete]] as Row[]) : []),
              ]}
            />
            {sec('versioning')?.state === 'ok' && (
              <Group mt={6}>
                {info.versioning === 'Enabled' ? (
                  <Button size="compact-xs" variant="default" loading={changing} onClick={() => changeVersioning(false)}>
                    일시 중지
                  </Button>
                ) : (
                  <Button size="compact-xs" variant="light" loading={changing} onClick={() => changeVersioning(true)}>
                    켜기
                  </Button>
                )}
              </Group>
            )}
          </Section>

          <Section title="기본 암호화" status={sec('encryption')} action={formButton('encryption', 'encryption')}>
            <Stack gap={4}>
              {(info.encryption ?? []).map((r, i) => (
                <KV
                  key={i}
                  rows={[
                    ['알고리즘', r.algorithm || '-'],
                    ...(r.kmsKeyId ? ([['KMS 키', r.kmsKeyId]] as Row[]) : []),
                    ['버킷 키', <OnOff key="bk" on={r.bucketKeyEnabled} />],
                  ]}
                />
              ))}
            </Stack>
          </Section>

          <Section title="객체 잠금" status={sec('objectLock')} action={formButton('objectLock', 'objectLock')}>
            <KV
              rows={[
                ['상태', <OnOff key="ol" on={info.objectLock === 'Enabled'} />],
                ['기본 보존', retentionLabel(info)],
              ]}
            />
          </Section>

          <Section title="퍼블릭 액세스 차단" status={sec('publicAccess')} action={formButton('publicAccess', 'publicAccess')}>
            <KV
              rows={[
                ['BlockPublicAcls', <OnOff key="1" on={info.publicAccess.blockPublicAcls} />],
                ['IgnorePublicAcls', <OnOff key="2" on={info.publicAccess.ignorePublicAcls} />],
                ['BlockPublicPolicy', <OnOff key="3" on={info.publicAccess.blockPublicPolicy} />],
                ['RestrictPublicBuckets', <OnOff key="4" on={info.publicAccess.restrictPublicBuckets} />],
              ]}
            />
          </Section>

          <Section title="권한 (ACL)" status={sec('acl')} action={formButton('acl', 'acl')}>
            <Stack gap={4}>
              <KV
                rows={[
                  [
                    '객체 소유권',
                    sec('ownership')?.state === 'ok' ? (
                      (OWNERSHIP_LABELS[info.ownership]?.label ?? info.ownership)
                    ) : (
                      <StatusNote status={sec('ownership')} />
                    ),
                  ],
                ]}
              />
              {info.ownership === 'BucketOwnerEnforced' ? (
                <Text size="xs" c="dimmed">
                  ACL을 쓰지 않으므로 권한은 버킷 정책으로 정해집니다.
                </Text>
              ) : (
                <GrantTable grants={info.grants} />
              )}
            </Stack>
          </Section>

          <Section
            title={`태그${info.tags?.length ? ` (${info.tags.length})` : ''}`}
            status={sec('tags')}
            action={formButton('tags', 'tags')}
          >
            <PairTable rows={(info.tags ?? []).map((t) => [t.key, t.value])} />
          </Section>

          <Section
            title={`수명 주기 규칙${info.lifecycle?.length ? ` (${info.lifecycle.length})` : ''}`}
            status={sec('lifecycle')}
            action={formButton('lifecycle', 'lifecycle')}
          >
            <Table withTableBorder verticalSpacing={4} layout="fixed">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>ID</Table.Th>
                  <Table.Th w={80}>상태</Table.Th>
                  <Table.Th>Prefix</Table.Th>
                  <Table.Th w={80}>만료</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {(info.lifecycle ?? []).map((r, i) => (
                  <Table.Tr key={`${r.id}-${i}`}>
                    <Table.Td style={{ wordBreak: 'break-all' }}>{r.id || '-'}</Table.Td>
                    <Table.Td>{r.status === 'Enabled' ? '사용' : '사용 안 함'}</Table.Td>
                    <Table.Td style={{ wordBreak: 'break-all' }}>{r.prefix || '(전체)'}</Table.Td>
                    <Table.Td>{r.expirationDays ? `${r.expirationDays}일` : '-'}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Section>

          <Section title="서버 액세스 로그" status={sec('logging')} action={formButton('logging', 'logging')}>
            <KV
              rows={[
                ['대상 버킷', info.logging.targetBucket],
                ['접두어', info.logging.targetPrefix || '(없음)'],
              ]}
            />
          </Section>

          <Section
            title={`복제 규칙${info.replication?.length ? ` (${info.replication.length})` : ''}`}
            status={sec('replication')}
            action={formButton('replication', 'replication')}
          >
            <Stack gap={4}>
              {info.replicationRole && <KV rows={[['역할', info.replicationRole]]} />}
              <Table withTableBorder verticalSpacing={4} layout="fixed">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>ID</Table.Th>
                    <Table.Th w={70}>상태</Table.Th>
                    <Table.Th>Prefix</Table.Th>
                    <Table.Th>대상</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {(info.replication ?? []).map((r, i) => (
                    <Table.Tr key={`${r.id}-${i}`}>
                      <Table.Td style={{ wordBreak: 'break-all' }}>{r.id || '-'}</Table.Td>
                      <Table.Td>{r.status === 'Enabled' ? '사용' : '사용 안 함'}</Table.Td>
                      <Table.Td style={{ wordBreak: 'break-all' }}>{r.prefix || '(전체)'}</Table.Td>
                      <Table.Td style={{ wordBreak: 'break-all' }}>
                        {r.destination.replace(/^arn:aws:s3:::/, '')}
                        {r.storageClass && ` (${r.storageClass})`}
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Stack>
          </Section>

          <Section
            title={`인벤토리${info.inventory?.length ? ` (${info.inventory.length})` : ''}`}
            status={sec('inventory')}
            action={formButton('inventory', 'inventory')}
          >
            <Table withTableBorder verticalSpacing={4} layout="fixed">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>ID</Table.Th>
                  <Table.Th w={70}>상태</Table.Th>
                  <Table.Th>대상</Table.Th>
                  <Table.Th w={110}>형식·주기</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {(info.inventory ?? []).map((r, i) => (
                  <Table.Tr key={`${r.id}-${i}`}>
                    <Table.Td style={{ wordBreak: 'break-all' }}>{r.id}</Table.Td>
                    <Table.Td>{r.enabled ? '사용' : '사용 안 함'}</Table.Td>
                    <Table.Td style={{ wordBreak: 'break-all' }}>{r.destination.replace(/^arn:aws:s3:::/, '')}</Table.Td>
                    <Table.Td>
                      {r.format} · {r.frequency === 'Weekly' ? '매주' : '매일'}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Section>

          <Section
            title={`CORS 규칙${info.cors?.length ? ` (${info.cors.length})` : ''}`}
            status={sec('cors')}
            action={formButton('cors', 'cors')}
          >
            <Table withTableBorder verticalSpacing={4} layout="fixed">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>허용 Origin</Table.Th>
                  <Table.Th>허용 메서드</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {(info.cors ?? []).map((r, i) => (
                  <Table.Tr key={i}>
                    <Table.Td style={{ wordBreak: 'break-all' }}>{(r.allowedOrigins ?? []).join(', ')}</Table.Td>
                    <Table.Td>{(r.allowedMethods ?? []).join(', ')}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Section>

          <Section
            title={`이벤트 알림${info.notifications?.length ? ` (${info.notifications.length})` : ''}`}
            status={sec('notification')}
            action={formButton('notification', 'notification')}
          >
            <Stack gap={4}>
              {info.eventBridge && <KV rows={[['EventBridge', <OnOff key="eb" on />]]} />}
              {(info.notifications ?? []).length > 0 && (
                <Table withTableBorder verticalSpacing={4} layout="fixed">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>대상</Table.Th>
                      <Table.Th>이벤트</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {(info.notifications ?? []).map((n, i) => (
                      <Table.Tr key={`${n.id}-${i}`}>
                        <Table.Td style={{ wordBreak: 'break-all' }}>
                          <Text size="xs" c="dimmed">
                            {KIND_LABELS[n.kind as keyof typeof KIND_LABELS] ?? n.kind}
                            {n.prefix || n.suffix ? ` · ${n.prefix}*${n.suffix}` : ''}
                          </Text>
                          {n.arn.replace(/^arn:aws:[a-z]+:/, '')}
                        </Table.Td>
                        <Table.Td style={{ wordBreak: 'break-all' }}>{eventsText(n.events ?? [])}</Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              )}
            </Stack>
          </Section>

          <Section title="정적 웹 사이트 호스팅" status={sec('website')} action={formButton('website', 'website')}>
            {info.website.redirectHost ? (
              <KV
                rows={[
                  ['상태', '모든 요청 리디렉션'],
                  ['대상', `${info.website.redirectProtocol ? `${info.website.redirectProtocol}://` : ''}${info.website.redirectHost}`],
                ]}
              />
            ) : (
              <KV
                rows={[
                  ['인덱스 문서', info.website.indexDocument],
                  ['오류 문서', info.website.errorDocument || '(없음)'],
                  ...(info.website.routingRules ? ([['리디렉션 규칙', `${info.website.routingRules}개`]] as Row[]) : []),
                ]}
              />
            )}
            {profileKind === Kind.KindAWS && (
              <Group gap={4} wrap="nowrap" mt={4}>
                <Code style={{ wordBreak: 'break-all' }}>{websiteEndpoint(info.name, info.region)}</Code>
                <Copyable value={websiteEndpoint(info.name, info.region)} label="주소 복사" />
              </Group>
            )}
          </Section>

          <Section title="버킷 정책" status={sec('policy')} action={editButton('policy', ConfigKind.ConfigPolicy)}>
            <Code block style={{ maxHeight: 320, overflow: 'auto', whiteSpace: 'pre' }}>
              {info.policy}
            </Code>
          </Section>
        </InfoGrid>
      )}
      <BucketConfigModal target={editing} onClose={() => setEditing(null)} onSaved={() => setLocalRefresh((v) => v + 1)} />
      {info && form === 'tags' && (
        <BucketTagsModal target={target} initial={info.tags ?? []} onClose={() => setForm(null)} onSaved={refreshInfo} />
      )}
      {info && form === 'publicAccess' && (
        <PublicAccessModal
          target={target}
          info={info}
          configured={sec('publicAccess')?.state === 'ok'}
          onClose={() => setForm(null)}
          onSaved={refreshInfo}
        />
      )}
      {info && form === 'encryption' && (
        <BucketEncryptionModal target={target} info={info} onClose={() => setForm(null)} onSaved={refreshInfo} />
      )}
      <LifecycleManager
        target={form === 'lifecycle' ? target : null}
        onClose={() => setForm(null)}
        onChanged={refreshInfo}
        onEditJson={() => setEditing({ profileId: target.profileId, bucket: target.bucket, kind: ConfigKind.ConfigLifecycle })}
      />
      <ReplicationManager
        target={form === 'replication' && info ? { ...target, versioning: info.versioning } : null}
        onClose={() => setForm(null)}
        onChanged={refreshInfo}
        onEditJson={() => setEditing({ profileId: target.profileId, bucket: target.bucket, kind: ConfigKind.ConfigReplication })}
      />
      <InventoryManager
        target={form === 'inventory' ? target : null}
        onClose={() => setForm(null)}
        onChanged={refreshInfo}
        onEditJson={() => setEditing({ profileId: target.profileId, bucket: target.bucket, kind: ConfigKind.ConfigInventory })}
      />
      <CorsManager
        target={form === 'cors' ? target : null}
        onClose={() => setForm(null)}
        onChanged={refreshInfo}
        onEditJson={() => setEditing({ profileId: target.profileId, bucket: target.bucket, kind: ConfigKind.ConfigCORS })}
      />
      {info && form === 'logging' && (
        <BucketLoggingModal target={target} info={info} onClose={() => setForm(null)} onSaved={refreshInfo} />
      )}
      {info && form === 'acl' && (
        <AclModal
          target={target}
          ownerId={info.ownerId}
          grants={info.grants ?? []}
          ownership={
            sec('ownership')?.state === 'ok' ? info.ownership : sec('ownership')?.state === 'none' ? '' : undefined
          }
          onClose={() => setForm(null)}
          onSaved={refreshInfo}
        />
      )}
      {form === 'website' && <WebsiteModal target={target} onClose={() => setForm(null)} onSaved={refreshInfo} />}
      <NotificationManager
        target={form === 'notification' ? target : null}
        onClose={() => setForm(null)}
        onChanged={refreshInfo}
        onEditJson={() => setEditing({ profileId: target.profileId, bucket: target.bucket, kind: ConfigKind.ConfigNotification })}
      />
      {info && form === 'objectLock' && (
        <BucketObjectLockModal target={target} info={info} onClose={() => setForm(null)} onSaved={refreshInfo} />
      )}
    </Stack>
  );
}
