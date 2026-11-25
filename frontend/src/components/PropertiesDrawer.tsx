import { useEffect, useState } from 'react';
import {
  ActionIcon,
  Alert,
  Button,
  Code,
  CopyButton,
  Drawer,
  Group,
  Loader,
  Stack,
  Table,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { IconCheck, IconCopy, IconEdit, IconLink, IconTag } from '@tabler/icons-react';

import { BrowserService, type ObjectDetail } from '../api';
import { errorMessage, isCancelError } from '../lib/errors';
import { formatBytes, formatDate } from '../lib/format';

export type PropertyAction = 'meta' | 'tags' | 'presign';

interface Props {
  target: { profileId: string; bucket: string; key: string } | null;
  onClose: () => void;
  onAction?: (action: PropertyAction, key: string) => void;
}

function Copyable({ value }: { value: string }) {
  return (
    <CopyButton value={value} timeout={1500}>
      {({ copied, copy }) => (
        <Tooltip label={copied ? '복사됨' : '복사'}>
          <ActionIcon variant="subtle" color={copied ? 'teal' : 'gray'} size="sm" onClick={copy}>
            {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
          </ActionIcon>
        </Tooltip>
      )}
    </CopyButton>
  );
}

export function PropertiesDrawer({ target, onClose, onAction }: Props) {
  const [detail, setDetail] = useState<ObjectDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDetail(null);
    setError(null);
    if (!target) return;
    const call = BrowserService.HeadObject(target.profileId, target.bucket, target.key);
    call.then(setDetail).catch((err) => {
      if (!isCancelError(err)) setError(errorMessage(err));
    });
    return () => {
      void call.cancel();
    };
  }, [target]);

  const s3uri = target ? `s3://${target.bucket}/${target.key}` : '';
  const rows: [string, string][] = detail
    ? [
        ['크기', `${formatBytes(detail.size)} (${detail.size.toLocaleString('ko-KR')} bytes)`],
        ['수정일', formatDate(detail.lastModified)],
        ['Content-Type', detail.contentType],
        ['Content-Encoding', detail.contentEncoding],
        ['Content-Disposition', detail.contentDisposition],
        ['Cache-Control', detail.cacheControl],
        ['ETag', detail.etag],
        ['스토리지 클래스', detail.storageClass || 'STANDARD'],
        ['버전 ID', detail.versionId],
      ]
    : [];
  const metadata = Object.entries(detail?.metadata ?? {});

  return (
    <Drawer
      opened={!!target}
      onClose={onClose}
      position="right"
      size="md"
      title={<Title order={5}>속성</Title>}
    >
      {target && (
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
                태그
              </Button>
            </Group>
          )}

          {error && <Alert color="red">{error}</Alert>}
          {!detail && !error && <Loader size="sm" />}

          {detail && (
            <Table withRowBorders={false} verticalSpacing={4} layout="fixed">
              <Table.Tbody>
                {rows
                  .filter(([, v]) => v)
                  .map(([k, v]) => (
                    <Table.Tr key={k}>
                      <Table.Td w={150} c="dimmed" style={{ verticalAlign: 'top' }}>
                        {k}
                      </Table.Td>
                      <Table.Td style={{ wordBreak: 'break-all' }}>{v}</Table.Td>
                    </Table.Tr>
                  ))}
              </Table.Tbody>
            </Table>
          )}

          {detail && (
            <div>
              <Text size="sm" fw={600} mb={4}>
                사용자 메타데이터
              </Text>
              {metadata.length === 0 ? (
                <Text size="sm" c="dimmed">
                  없음
                </Text>
              ) : (
                <Table withTableBorder verticalSpacing={4} layout="fixed">
                  <Table.Tbody>
                    {metadata.map(([k, v]) => (
                      <Table.Tr key={k}>
                        <Table.Td w={150} style={{ wordBreak: 'break-all' }}>
                          x-amz-meta-{k}
                        </Table.Td>
                        <Table.Td style={{ wordBreak: 'break-all' }}>{v}</Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              )}
            </div>
          )}
        </Stack>
      )}
    </Drawer>
  );
}
