import { useEffect, useState } from 'react';
import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Group,
  Modal,
  Paper,
  Progress,
  ScrollArea,
  Stack,
  Table,
  Text,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
  IconAlertCircle,
  IconChevronDown,
  IconChevronUp,
  IconCopy,
  IconDownload,
  IconRotateClockwise,
  IconStack2,
  IconTransfer,
  IconTrash,
  IconTrashX,
  IconUpload,
  IconX,
} from '@tabler/icons-react';

import { TransferKind, TransferService, TransferState, type Batch, type Failure } from '../api';
import { errorMessage, isCancelError } from '../lib/errors';
import { formatBytes, formatCount } from '../lib/format';
import { useAppStore } from '../stores/app';
import { isActiveState, useTransfers } from '../stores/transfers';
import { t, tk } from '../i18n';

const KIND: Record<string, { icon: typeof IconUpload; verb: string }> = {
  [TransferKind.KindUpload]: { icon: IconUpload, verb: tk('업로드') },
  [TransferKind.KindDownload]: { icon: IconDownload, verb: tk('다운로드') },
  [TransferKind.KindCopy]: { icon: IconCopy, verb: tk('복사') },
  [TransferKind.KindMove]: { icon: IconTransfer, verb: tk('이동') },
  [TransferKind.KindDelete]: { icon: IconTrash, verb: tk('삭제') },
  [TransferKind.KindPurgeVersions]: { icon: IconTrashX, verb: tk('모든 버전 영구 삭제') },
  [TransferKind.KindStorageClass]: { icon: IconStack2, verb: tk('클래스 변경') },
};

const STATE_LABEL: Record<string, { label: string; color: string }> = {
  [TransferState.StatePreparing]: { label: tk('준비 중'), color: 'gray' },
  [TransferState.StateQueued]: { label: tk('대기'), color: 'gray' },
  [TransferState.StateRunning]: { label: tk('진행 중'), color: 'blue' },
  [TransferState.StateCompleted]: { label: tk('완료'), color: 'green' },
  [TransferState.StateFailed]: { label: tk('실패 있음'), color: 'red' },
  [TransferState.StateCanceled]: { label: tk('취소됨'), color: 'orange' },
};

function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return t('{s}초', { s: Math.ceil(seconds) });
  if (seconds < 3600) return t('{m}분 {s}초', { m: Math.floor(seconds / 60), s: Math.ceil(seconds % 60) });
  return t('{h}시간 {m}분', { h: Math.floor(seconds / 3600), m: Math.floor((seconds % 3600) / 60) });
}

/**
 * 남은 시간 추정. 남은 파일이 평균 1MiB 미만이면 요청당 지연이 시간을 좌우하므로 파일 처리 속도로,
 * 그 이상이면 바이트 속도로 계산한다.
 */
function estimateSeconds(b: Batch): number {
  const filesLeft = b.total - b.completed - b.skipped - b.failed - b.canceled;
  const bytesLeft = b.totalBytes - b.doneBytes;
  if (filesLeft <= 0) return 0;
  const byFiles = b.filesPerSec > 0 ? filesLeft / b.filesPerSec : Infinity;
  const byBytes = b.bytesPerSec > 0 ? bytesLeft / b.bytesPerSec : Infinity;
  const pick = bytesLeft / filesLeft < 1 << 20 ? byFiles : byBytes;
  return Number.isFinite(pick) ? pick : Math.min(byFiles, byBytes);
}

async function run(action: () => Promise<unknown>) {
  try {
    await action();
  } catch (err) {
    notifications.show({ color: 'red', message: errorMessage(err) });
  }
}

function BatchRow({ b, onShowFailures }: { b: Batch; onShowFailures: (b: Batch) => void }) {
  const active = isActiveState(b.state);
  const pct = b.totalBytes > 0 ? (b.doneBytes / b.totalBytes) * 100 : b.total > 0 ? ((b.completed + b.skipped) / b.total) * 100 : 0;
  const st = STATE_LABEL[b.state] ?? { label: b.state, color: 'gray' };
  const eta = formatEta(estimateSeconds(b));
  const { icon: Icon, verb } = KIND[b.kind] ?? KIND[TransferKind.KindUpload];
  const isDelete = b.kind === TransferKind.KindDelete || b.kind === TransferKind.KindPurgeVersions;
  // 다른 연결로 복사·이동이면 대상 앞에 연결 이름을 붙인다
  const dstProfile = useAppStore((s) => (b.dstProfileId ? s.profiles.find((p) => p.id === b.dstProfileId)?.name ?? t('다른 연결') : ''));
  const target = dstProfile ? `${dstProfile}: ${b.target}` : b.target;

  return (
    <Paper withBorder p="xs" radius="sm">
      <Group justify="space-between" wrap="nowrap" gap="xs">
        <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
          <Icon size={16} style={{ flexShrink: 0 }} />
          <Text size="sm" fw={500} truncate>
            {b.title}
          </Text>
          <Text size="xs" c="dimmed" truncate>
            {isDelete ? `${t(verb)} · ${target}` : `${t(verb)} → ${target}`}
          </Text>
        </Group>
        <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
          <Badge size="sm" variant="light" color={st.color}>
            {t(st.label)}
          </Badge>
          {active && (
            <Tooltip label={t('취소')}>
              <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => run(() => TransferService.Cancel(b.id))}>
                <IconX size={14} />
              </ActionIcon>
            </Tooltip>
          )}
          {!active && (b.failed > 0 || b.canceled > 0) && (
            <Tooltip label={t('실패·취소 항목 다시 시도')}>
              <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => run(() => TransferService.RetryFailed(b.id))}>
                <IconRotateClockwise size={14} />
              </ActionIcon>
            </Tooltip>
          )}
          {!active && (
            <Tooltip label={t('목록에서 지우기')}>
              <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => run(() => TransferService.Remove(b.id))}>
                <IconTrash size={14} />
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      </Group>

      <Progress
        mt={6}
        size="sm"
        value={pct}
        color={b.state === TransferState.StateFailed ? 'red' : b.state === TransferState.StateCanceled ? 'orange' : undefined}
        animated={b.state === TransferState.StateRunning}
      />

      <Group justify="space-between" mt={4} gap="xs">
        <Text size="xs" c="dimmed">
          {b.state === TransferState.StatePreparing
            ? t('파일 목록을 만드는 중…')
            : isDelete || b.totalBytes === 0
              ? t('{done} / {total}개', { done: formatCount(b.completed), total: formatCount(b.total) })
              : t('{done} / {total}개 · {doneBytes} / {totalBytes}', {
                  done: formatCount(b.completed),
                  total: formatCount(b.total),
                  doneBytes: formatBytes(b.doneBytes),
                  totalBytes: formatBytes(b.totalBytes),
                })}
          {b.skipped > 0 && t(' · 건너뜀 {count}', { count: formatCount(b.skipped) })}
          {b.canceled > 0 && t(' · 취소 {count}', { count: formatCount(b.canceled) })}
        </Text>
        <Group gap="xs">
          {b.failed > 0 && (
            <UnstyledButton onClick={() => onShowFailures(b)}>
              <Group gap={2}>
                <IconAlertCircle size={12} color="var(--mantine-color-red-6)" />
                <Text size="xs" c="red" td="underline">
                  {t('실패 {count}', { count: formatCount(b.failed) })}
                </Text>
              </Group>
            </UnstyledButton>
          )}
          {b.state === TransferState.StateRunning && (b.bytesPerSec > 0 || b.filesPerSec > 0) && (
            <Text size="xs" c="dimmed">
              {formatBytes(b.bytesPerSec)}/s
              {b.total > 1 &&
                b.filesPerSec > 0 &&
                t(' · {rate}개/s', { rate: b.filesPerSec.toFixed(b.filesPerSec < 10 ? 1 : 0) })}
              {eta && t(' · 남은 시간 약 {eta}', { eta })}
            </Text>
          )}
        </Group>
      </Group>

      {b.error && (
        <Text size="xs" c="red" mt={2}>
          {b.error}
        </Text>
      )}
      {(b.current ?? []).length > 0 && (
        <Stack gap={0} mt={4}>
          {(b.current ?? []).slice(0, 4).map((f, i) => (
            <Text key={i} size="xs" c="dimmed" truncate>
              {f.name} · {formatBytes(f.size)}
              {f.size >= 1 << 20 && ` · ${Math.floor((f.done / f.size) * 100)}%`}
            </Text>
          ))}
        </Stack>
      )}
    </Paper>
  );
}

function FailuresModal({ batch, onClose }: { batch: Batch | null; onClose: () => void }) {
  const [rows, setRows] = useState<Failure[] | null>(null);
  const batchId = batch?.id;

  useEffect(() => {
    setRows(null);
    if (!batchId) return;
    const call = TransferService.Failures(batchId);
    call
      .then((r) => setRows(r ?? []))
      .catch((err) => {
        if (!isCancelError(err)) notifications.show({ color: 'red', message: errorMessage(err) });
        setRows([]);
      });
    return () => {
      void call.cancel();
    };
  }, [batchId]);

  return (
    <Modal
      opened={!!batch}
      onClose={onClose}
      size="xl"
      title={<Text fw={600}>{t('실패 항목 · {title}', { title: batch?.title ?? '' })}</Text>}
    >
      <ScrollArea.Autosize mah={420}>
        <Table stickyHeader verticalSpacing={4} fz="sm" layout="fixed">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t('항목')}</Table.Th>
              <Table.Th>{t('오류')}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {(rows ?? []).map((f, i) => (
              <Table.Tr key={i}>
                <Table.Td style={{ wordBreak: 'break-all' }}>{batch?.kind === TransferKind.KindUpload ? f.local : f.key}</Table.Td>
                <Table.Td style={{ wordBreak: 'break-all' }} c="red">
                  {f.error}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </ScrollArea.Autosize>
    </Modal>
  );
}

// 화면 아래쪽의 전송 패널. 전송 기록이 있을 때만 보인다.
export function TransferPanel() {
  const batches = useTransfers((s) => s.batches);
  const active = useTransfers((s) => s.active);
  const open = useTransfers((s) => s.panelOpen);
  const setOpen = useTransfers((s) => s.setPanelOpen);
  const [failuresOf, setFailuresOf] = useState<Batch | null>(null);

  if (batches.length === 0) return null;

  const running = batches.filter((b) => b.state === TransferState.StateRunning);
  const speed = running.reduce((n, b) => n + b.bytesPerSec, 0);
  const failed = batches.filter((b) => b.state === TransferState.StateFailed).length;

  return (
    <Box style={{ borderTop: '1px solid var(--mantine-color-default-border)' }} pt={6}>
      <Group justify="space-between" gap="xs">
        <UnstyledButton onClick={() => setOpen(!open)} style={{ flex: 1 }}>
          <Group gap="xs">
            {open ? <IconChevronDown size={16} /> : <IconChevronUp size={16} />}
            <Text size="sm" fw={600}>
              {t('전송')}
            </Text>
            <Text size="xs" c="dimmed">
              {active > 0 ? t('진행 {count}건', { count: active }) : t('진행 중인 전송 없음')}
              {speed > 0 && ` · ${formatBytes(speed)}/s`}
              {failed > 0 && t(' · 실패 있음 {count}건', { count: failed })}
            </Text>
          </Group>
        </UnstyledButton>
        <Button
          size="compact-xs"
          variant="subtle"
          color="gray"
          disabled={batches.length === active}
          onClick={() => run(() => TransferService.ClearFinished())}
        >
          {t('끝난 항목 지우기')}
        </Button>
      </Group>
      {open && (
        <ScrollArea.Autosize mah={260} mt={6} type="auto">
          <Stack gap={6} pr={8}>
            {batches.map((b) => (
              <BatchRow key={b.id} b={b} onShowFailures={setFailuresOf} />
            ))}
          </Stack>
        </ScrollArea.Autosize>
      )}
      <FailuresModal batch={failuresOf} onClose={() => setFailuresOf(null)} />
    </Box>
  );
}
