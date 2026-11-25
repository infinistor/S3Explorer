import { useEffect, useState, type ReactNode } from 'react';
import {
  ActionIcon,
  Alert,
  Badge,
  Code,
  CopyButton,
  Divider,
  Drawer,
  Group,
  Loader,
  ScrollArea,
  Stack,
  Table,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { IconCheck, IconCopy, IconRefresh } from '@tabler/icons-react';

import { ObjectService, type BucketInfo, type SectionStatus } from '../api';
import { errorMessage, isCancelError } from '../lib/errors';
import { formatDate } from '../lib/format';

export interface BucketRef {
  profileId: string;
  bucket: string;
}

interface Props {
  target: BucketRef | null;
  onClose: () => void;
}

/** 항목 상태가 ok가 아닐 때 보여 줄 표시. ok면 null. */
function StatusNote({ status }: { status?: SectionStatus | null }) {
  if (!status || status.state === 'ok') return null;
  if (status.state === 'none')
    return (
      <Text size="sm" c="dimmed">
        설정 안 됨
      </Text>
    );
  if (status.state === 'unsupported')
    return (
      <Tooltip label={status.message} multiline w={300} disabled={!status.message}>
        <Text size="sm" c="dimmed" style={{ cursor: 'help' }}>
          지원하지 않음
        </Text>
      </Tooltip>
    );
  return (
    <Text size="sm" c="red" style={{ wordBreak: 'break-all' }}>
      조회 실패: {status.message}
    </Text>
  );
}

function Section({ title, status, children }: { title: string; status?: SectionStatus | null; children?: ReactNode }) {
  const ok = status?.state === 'ok';
  return (
    <div>
      <Text size="sm" fw={600} mb={4}>
        {title}
      </Text>
      {ok ? children : <StatusNote status={status} />}
    </div>
  );
}

function KV({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <Table withRowBorders={false} verticalSpacing={2} layout="fixed">
      <Table.Tbody>
        {rows.map(([k, v]) => (
          <Table.Tr key={k}>
            <Table.Td w={150} c="dimmed" style={{ verticalAlign: 'top' }}>
              {k}
            </Table.Td>
            <Table.Td style={{ wordBreak: 'break-all' }}>{v}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function OnOff({ on }: { on: boolean }) {
  return (
    <Badge size="sm" variant="light" color={on ? 'teal' : 'gray'}>
      {on ? '켜짐' : '꺼짐'}
    </Badge>
  );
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

function retentionLabel(info: BucketInfo): string {
  if (!info.objectLockMode) return '기본 보존 없음';
  const period = info.objectLockYears ? `${info.objectLockYears}년` : info.objectLockDays ? `${info.objectLockDays}일` : '';
  return `${info.objectLockMode}${period ? ` · ${period}` : ''}`;
}

/** 버킷의 기본 설정 정보를 보여 주는 드로어 */
export function BucketInfoDrawer({ target, onClose }: Props) {
  const [info, setInfo] = useState<BucketInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    setInfo(null);
    setError(null);
    if (!target) return;
    const call = ObjectService.GetBucketInfo(target.profileId, target.bucket);
    call.then(setInfo).catch((err) => {
      if (!isCancelError(err)) setError(errorMessage(err));
    });
    return () => {
      void call.cancel();
    };
  }, [target, version]);

  const sec = (name: string) => info?.sections?.[name] ?? null;
  const s3uri = target ? `s3://${target.bucket}` : '';
  const loading = !!target && !info && !error;

  return (
    <Drawer
      opened={!!target}
      onClose={onClose}
      position="right"
      size="lg"
      scrollAreaComponent={ScrollArea.Autosize}
      title={
        <Group gap="xs">
          <Title order={5}>버킷 정보</Title>
          <Tooltip label="새로고침">
            <ActionIcon variant="subtle" color="gray" size="sm" onClick={() => setVersion((v) => v + 1)} disabled={loading}>
              <IconRefresh size={14} />
            </ActionIcon>
          </Tooltip>
        </Group>
      }
    >
      {target && (
        <Stack gap="md">
          <div>
            <Text size="xs" c="dimmed">
              버킷
            </Text>
            <Group gap={4} wrap="nowrap">
              <Code style={{ wordBreak: 'break-all' }}>{s3uri}</Code>
              <CopyButton value={target.bucket} timeout={1500}>
                {({ copied, copy }) => (
                  <Tooltip label={copied ? '복사됨' : '이름 복사'}>
                    <ActionIcon variant="subtle" color={copied ? 'teal' : 'gray'} size="sm" onClick={copy}>
                      {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                    </ActionIcon>
                  </Tooltip>
                )}
              </CopyButton>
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
            <>
              <Section title="일반" status={{ state: 'ok', message: '' }}>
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

              <Divider />

              <Section title="버전 관리" status={sec('versioning')}>
                <KV
                  rows={[
                    ['상태', versioningLabel(info.versioning)],
                    ...(info.mfaDelete ? ([['MFA Delete', info.mfaDelete]] as [string, ReactNode][]) : []),
                  ]}
                />
              </Section>

              <Section title="기본 암호화" status={sec('encryption')}>
                <Stack gap={4}>
                  {(info.encryption ?? []).map((r, i) => (
                    <KV
                      key={i}
                      rows={[
                        ['알고리즘', r.algorithm || '-'],
                        ...(r.kmsKeyId ? ([['KMS 키', r.kmsKeyId]] as [string, ReactNode][]) : []),
                        ['버킷 키', <OnOff key="bk" on={r.bucketKeyEnabled} />],
                      ]}
                    />
                  ))}
                </Stack>
              </Section>

              <Section title="객체 잠금" status={sec('objectLock')}>
                <KV
                  rows={[
                    ['상태', <OnOff key="ol" on={info.objectLock === 'Enabled'} />],
                    ['기본 보존', retentionLabel(info)],
                  ]}
                />
              </Section>

              <Section title="퍼블릭 액세스 차단" status={sec('publicAccess')}>
                <KV
                  rows={[
                    ['BlockPublicAcls', <OnOff key="1" on={info.publicAccess.blockPublicAcls} />],
                    ['IgnorePublicAcls', <OnOff key="2" on={info.publicAccess.ignorePublicAcls} />],
                    ['BlockPublicPolicy', <OnOff key="3" on={info.publicAccess.blockPublicPolicy} />],
                    ['RestrictPublicBuckets', <OnOff key="4" on={info.publicAccess.restrictPublicBuckets} />],
                  ]}
                />
              </Section>

              <Divider />

              <Section title={`태그${info.tags?.length ? ` (${info.tags.length})` : ''}`} status={sec('tags')}>
                <Table withTableBorder verticalSpacing={4} layout="fixed">
                  <Table.Tbody>
                    {(info.tags ?? []).map((t) => (
                      <Table.Tr key={t.key}>
                        <Table.Td w={150} style={{ wordBreak: 'break-all' }}>
                          {t.key}
                        </Table.Td>
                        <Table.Td style={{ wordBreak: 'break-all' }}>{t.value}</Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Section>

              <Section title={`수명 주기 규칙${info.lifecycle?.length ? ` (${info.lifecycle.length})` : ''}`} status={sec('lifecycle')}>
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

              <Section title={`CORS 규칙${info.cors?.length ? ` (${info.cors.length})` : ''}`} status={sec('cors')}>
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

              <Section title="버킷 정책" status={sec('policy')}>
                <Code block style={{ maxHeight: 320, overflow: 'auto', whiteSpace: 'pre' }}>
                  {info.policy}
                </Code>
              </Section>
            </>
          )}
        </Stack>
      )}
    </Drawer>
  );
}
