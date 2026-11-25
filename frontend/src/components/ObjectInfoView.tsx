import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Code, Group, Loader, Stack, Table, Text } from '@mantine/core';
import { IconEdit, IconHistory, IconLink, IconTag } from '@tabler/icons-react';
import { ObjectService, type ObjectInfo } from '../api';
import { errorMessage, isCancelError } from '../lib/errors';
import { formatBytes, formatDate } from '../lib/format';
import { Copyable, InfoGrid, KV, OnOff, PairTable, Section, type Row } from './InfoParts';

export type PropertyAction = 'meta' | 'tags' | 'presign' | 'versions';

export interface ObjectTarget {
  profileId: string;
  bucket: string;
  key: string;
}

interface Props {
  target: ObjectTarget;
  onAction?: (action: PropertyAction, key: string) => void;
  /** 바뀌면 다시 조회한다 (새로고침, 메타데이터·태그 저장 후) */
  refreshKey: number;
}

function encryptionLabel(info: ObjectInfo): string {
  if (info.sseCustomerAlgorithm) return `SSE-C (${info.sseCustomerAlgorithm})`;
  switch (info.serverSideEncryption) {
    case '':
      return '';
    case 'AES256':
      return 'SSE-S3 (AES256)';
    case 'aws:kms':
      return 'SSE-KMS';
    case 'aws:kms:dsse':
      return 'DSSE-KMS';
    default:
      return info.serverSideEncryption;
  }
}

/** 객체의 기본 정보와 설정 (상세 정보 패널 내용) */
export function ObjectInfoView({ target, onAction, refreshKey }: Props) {
  const [info, setInfo] = useState<ObjectInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setInfo(null);
    setError(null);
    const call = ObjectService.GetObjectInfo(target.profileId, target.bucket, target.key);
    call.then(setInfo).catch((err) => {
      if (!isCancelError(err)) setError(errorMessage(err));
    });
    return () => {
      void call.cancel();
    };
  }, [target.profileId, target.bucket, target.key, refreshKey]);

  const s3uri = `s3://${target.bucket}/${target.key}`;
  const loading = !info && !error;
  const metadata = Object.entries(info?.metadata ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const encryption = info ? encryptionLabel(info) : '';
  const hasLock = !!info && (!!info.objectLockMode || !!info.objectLockLegalHold);

  return (
    <Stack gap="md">
      <div>
        <Text size="xs" c="dimmed">
          S3 URI
        </Text>
        <Group gap={4} wrap="nowrap">
          <Code style={{ wordBreak: 'break-all' }}>{s3uri}</Code>
          <Copyable value={s3uri} />
        </Group>
      </div>

      {onAction && (
        <Group gap="xs">
          <Button size="xs" variant="light" leftSection={<IconLink size={14} />} onClick={() => onAction('presign', target.key)}>
            공유 URL
          </Button>
          <Button size="xs" variant="default" leftSection={<IconEdit size={14} />} onClick={() => onAction('meta', target.key)}>
            메타데이터 편집
          </Button>
          <Button size="xs" variant="default" leftSection={<IconTag size={14} />} onClick={() => onAction('tags', target.key)}>
            태그 편집
          </Button>
          <Button size="xs" variant="default" leftSection={<IconHistory size={14} />} onClick={() => onAction('versions', target.key)}>
            버전 기록
          </Button>
        </Group>
      )}

      {error && <Alert color="red">{error}</Alert>}
      {loading && (
        <Group gap="xs">
          <Loader size="sm" />
          <Text size="sm" c="dimmed">
            정보를 조회하는 중…
          </Text>
        </Group>
      )}

      {info && (
        <InfoGrid>
          <Section title="일반">
            <KV
              rows={[
                ['크기', `${formatBytes(info.size)} (${info.size.toLocaleString('ko-KR')} bytes)`],
                ['수정일', formatDate(info.lastModified)],
                ['ETag', info.etag],
                ['스토리지 클래스', info.storageClass || 'STANDARD'],
                ['버전 ID', info.versionId],
                ['파트 수', info.partsCount ? info.partsCount.toLocaleString('ko-KR') : ''],
                ['만료 예정', info.expiration],
                ['복원 상태', info.restore],
                ['복제 상태', info.replicationStatus],
              ]}
            />
          </Section>

          <Section title="콘텐츠 헤더">
            <KV
              rows={[
                ['Content-Type', info.contentType],
                ['Content-Encoding', info.contentEncoding],
                ['Content-Disposition', info.contentDisposition],
                ['Content-Language', info.contentLanguage],
                ['Cache-Control', info.cacheControl],
                ['Expires', info.expires],
                ['Website Redirect', info.websiteRedirect],
              ]}
            />
          </Section>

          <Section title="암호화">
            {encryption ? (
              <KV
                rows={[
                  ['방식', encryption],
                  ['KMS 키', info.kmsKeyId],
                  ...(info.serverSideEncryption.startsWith('aws:kms')
                    ? ([['버킷 키', <OnOff key="bk" on={info.bucketKeyEnabled} />]] as Row[])
                    : []),
                ]}
              />
            ) : (
              <Text size="sm" c="dimmed">
                없음
              </Text>
            )}
          </Section>

          <Section title="객체 잠금">
            {hasLock ? (
              <KV
                rows={[
                  ['보존 모드', info.objectLockMode],
                  ['보존 기한', formatDate(info.objectLockRetainUntil)],
                  ['법적 보존', info.objectLockLegalHold ? <OnOff key="lh" on={info.objectLockLegalHold === 'ON'} /> : ''],
                ]}
              />
            ) : (
              <Text size="sm" c="dimmed">
                없음
              </Text>
            )}
          </Section>

          <Section title="체크섬">
            {(info.checksums ?? []).length > 0 ? (
              <KV
                rows={[
                  ...(info.checksumType ? ([['유형', info.checksumType]] as Row[]) : []),
                  ...(info.checksums ?? []).map((c) => [c.algorithm, c.value] as Row),
                ]}
              />
            ) : (
              <Text size="sm" c="dimmed">
                없음
              </Text>
            )}
          </Section>

          <Section title={`사용자 메타데이터${metadata.length ? ` (${metadata.length})` : ''}`}>
            {metadata.length === 0 ? (
              <Text size="sm" c="dimmed">
                없음
              </Text>
            ) : (
              <PairTable rows={metadata.map(([k, v]) => [`x-amz-meta-${k}`, v ?? ''])} />
            )}
          </Section>

          <Section title={`태그${info.tags?.length ? ` (${info.tags.length})` : ''}`} status={info.sections?.tags}>
            <PairTable rows={(info.tags ?? []).map((t) => [t.key, t.value])} />
          </Section>

          <Section title="소유자·권한 (ACL)" status={info.sections?.acl}>
            <Stack gap={4}>
              <KV rows={[['소유자', info.owner || '-']]} />
              {(info.grants ?? []).length > 0 && (
                <Table withTableBorder verticalSpacing={4} layout="fixed">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>대상</Table.Th>
                      <Table.Th w={140}>권한</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {(info.grants ?? []).map((g, i) => (
                      <Table.Tr key={i}>
                        <Table.Td style={{ wordBreak: 'break-all' }}>{g.grantee || '-'}</Table.Td>
                        <Table.Td>
                          <Badge size="sm" variant="light" color="gray">
                            {g.permission}
                          </Badge>
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              )}
            </Stack>
          </Section>
        </InfoGrid>
      )}
    </Stack>
  );
}
