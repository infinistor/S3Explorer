import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Checkbox, Group, Loader, Modal, ScrollArea, Stack, Table, Text } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconRefresh, IconTrash } from '@tabler/icons-react';

import { BrowserService, type MultipartUpload } from '../api';
import { errorMessage, isCancelError } from '../lib/errors';
import { formatCount, formatDate } from '../lib/format';
import { t } from '../i18n';

interface Props {
  opened: boolean;
  onClose: () => void;
  profileId: string;
  bucket: string;
}

const id = (u: MultipartUpload) => `${u.key}\u0000${u.uploadId}`;

// 완료되지 않은 멀티파트 업로드 목록과 정리(abort)
export function MultipartModal({ opened, onClose, profileId, bucket }: Props) {
  const [uploads, setUploads] = useState<MultipartUpload[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [aborting, setAborting] = useState(false);

  const load = useCallback(() => {
    setUploads(null);
    setError(null);
    setSelected(new Set());
    const call = BrowserService.ListMultipartUploads(profileId, bucket);
    call
      .then((r) => {
        setUploads(r.uploads ?? []);
        setTruncated(r.truncated);
      })
      .catch((err) => {
        if (!isCancelError(err)) setError(errorMessage(err));
      });
    return () => {
      void call.cancel();
    };
  }, [profileId, bucket]);

  useEffect(() => {
    if (opened) return load();
  }, [opened, load]);

  const abort = (targets: MultipartUpload[]) =>
    modals.openConfirmModal({
      title: t('미완료 업로드 정리'),
      children: (
        <Text size="sm">
          {t('{count}건의 미완료 업로드를 취소하고 이미 올라간 파트를 삭제합니다. 진행 중인 다른 프로그램의 업로드라면 그 업로드는 실패합니다. 되돌릴 수 없습니다.', {
            count: formatCount(targets.length),
          })}
        </Text>
      ),
      labels: { confirm: t('정리'), cancel: t('취소') },
      confirmProps: { color: 'red' },
      onConfirm: async () => {
        setAborting(true);
        let failed = 0;
        let lastErr = '';
        for (const u of targets) {
          try {
            await BrowserService.AbortMultipartUpload(profileId, bucket, u.key, u.uploadId);
          } catch (err) {
            failed++;
            lastErr = errorMessage(err);
          }
        }
        setAborting(false);
        if (failed > 0) {
          notifications.show({ color: 'red', title: t('{count}건 정리 실패', { count: formatCount(failed) }), message: lastErr });
        } else {
          notifications.show({ color: 'green', message: t('{count}건을 정리했습니다', { count: formatCount(targets.length) }) });
        }
        load();
      },
    });

  const list = uploads ?? [];
  const allChecked = list.length > 0 && selected.size === list.length;

  return (
    <Modal opened={opened} onClose={onClose} size="xl" title={<Text fw={600}>{t('미완료 멀티파트 업로드 · {bucket}', { bucket })}</Text>}>
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          {t('중단된 대용량 업로드는 서버에 파트가 남아 저장 공간을 차지할 수 있습니다. 필요 없는 항목을 정리하세요.')}
        </Text>
        {error && <Alert color="red">{error}</Alert>}
        {uploads === null && !error && <Loader size="sm" />}
        {uploads !== null && list.length === 0 && (
          <Text size="sm" c="dimmed">
            {t('미완료 업로드가 없습니다.')}
          </Text>
        )}
        {list.length > 0 && (
          <ScrollArea.Autosize mah={360}>
            <Table striped highlightOnHover stickyHeader verticalSpacing={4} fz="sm">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th w={36}>
                    <Checkbox
                      checked={allChecked}
                      indeterminate={selected.size > 0 && !allChecked}
                      onChange={() => setSelected(allChecked ? new Set() : new Set(list.map(id)))}
                      aria-label={t('모두 선택')}
                    />
                  </Table.Th>
                  <Table.Th>{t('키')}</Table.Th>
                  <Table.Th w={180}>{t('시작 시각')}</Table.Th>
                  <Table.Th w={140}>Upload ID</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {list.map((u) => (
                  <Table.Tr key={id(u)}>
                    <Table.Td>
                      <Checkbox
                        checked={selected.has(id(u))}
                        onChange={() => {
                          const next = new Set(selected);
                          if (next.has(id(u))) next.delete(id(u));
                          else next.add(id(u));
                          setSelected(next);
                        }}
                        aria-label={u.key}
                      />
                    </Table.Td>
                    <Table.Td style={{ wordBreak: 'break-all' }}>{u.key}</Table.Td>
                    <Table.Td>{formatDate(u.initiated)}</Table.Td>
                    <Table.Td title={u.uploadId} c="dimmed">
                      {u.uploadId.length > 14 ? u.uploadId.slice(0, 14) + '…' : u.uploadId}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </ScrollArea.Autosize>
        )}
        {truncated && (
          <Text size="xs" c="orange">
            {t('항목이 많아 앞의 {count}건만 표시합니다. 정리한 뒤 새로고침하면 나머지가 보입니다.', {
              count: formatCount(list.length),
            })}
          </Text>
        )}
        <Group justify="space-between">
          <Button variant="default" leftSection={<IconRefresh size={14} />} onClick={load} size="xs">
            {t('새로고침')}
          </Button>
          <Group gap="xs">
            <Button
              color="red"
              variant="light"
              size="xs"
              leftSection={<IconTrash size={14} />}
              disabled={selected.size === 0}
              loading={aborting}
              onClick={() => abort(list.filter((u) => selected.has(id(u))))}
            >
              {t('선택 항목 정리 ({count})', { count: formatCount(selected.size) })}
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}
