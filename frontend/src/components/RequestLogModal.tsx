import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  Code,
  CopyButton,
  Group,
  Modal,
  ScrollArea,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
} from '@mantine/core';
import { IconCheck, IconCopy, IconSearch, IconTrash } from '@tabler/icons-react';

import { LogService, type LogEntry } from '../api';
import { formatBytes, formatCount } from '../lib/format';
import { t, tc } from '../i18n';

const POLL_MS = 1000;
const MAX_ROWS = 2000;

function statusColor(e: LogEntry): string {
  if (e.status === 0) return 'red';
  if (e.status >= 500) return 'red';
  if (e.status >= 400) return 'orange';
  if (e.status >= 300) return 'yellow';
  return 'teal';
}

function timeOf(iso: string): string {
  const d = new Date(iso);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

// 표에 보여 줄 대상: 호스트를 뺀 경로와 쿼리 (퍼센트 인코딩은 풀어서)
function target(url: string): string {
  try {
    const u = new URL(url);
    return decodeURIComponent(u.pathname) + (u.search ? decodeURIComponent(u.search) : '');
  } catch {
    return url;
  }
}

function size(n: number): string {
  return n < 0 ? '-' : formatBytes(n);
}

function HeaderTable({ title, headers }: { title: string; headers?: Record<string, string | undefined> | null }) {
  const rows = Object.entries(headers ?? {});
  return (
    <div>
      <Text size="xs" fw={600} mb={2}>
        {title}
      </Text>
      {rows.length === 0 ? (
        <Text size="xs" c="dimmed">
          {t('없음')}
        </Text>
      ) : (
        <Table withTableBorder verticalSpacing={2} fz="xs" layout="fixed">
          <Table.Tbody>
            {rows.map(([k, v]) => (
              <Table.Tr key={k}>
                <Table.Td w={230} style={{ wordBreak: 'break-all' }}>
                  {k}
                </Table.Td>
                <Table.Td style={{ wordBreak: 'break-all', fontFamily: 'var(--mantine-font-family-monospace)' }}>{v}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </div>
  );
}

interface Props {
  opened: boolean;
  onClose: () => void;
}

/** S3 요청 로그 (최근 2,000건). 열려 있는 동안 1초마다 새 기록을 가져온다. */
export function RequestLogModal({ opened, onClose }: Props) {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [filter, setFilter] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [live, setLive] = useState(true);
  const [selected, setSelected] = useState<number | null>(null);
  const lastSeq = useRef(0);

  useEffect(() => {
    if (!opened) return;
    let stopped = false;
    const poll = async () => {
      try {
        const more = (await LogService.Entries(lastSeq.current)) ?? [];
        if (stopped || more.length === 0) return;
        lastSeq.current = more[more.length - 1].seq;
        setEntries((prev) => {
          const all = prev.concat(more);
          return all.length > MAX_ROWS ? all.slice(all.length - MAX_ROWS) : all;
        });
      } catch {
        // 다음 주기에 다시 시도한다
      }
    };
    void poll();
    if (!live) return () => void (stopped = true);
    const id = window.setInterval(poll, POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, [opened, live]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return entries
      .filter((e) => !errorsOnly || e.status === 0 || e.status >= 400 || !!e.error)
      .filter(
        (e) =>
          !q ||
          e.operation.toLowerCase().includes(q) ||
          e.url.toLowerCase().includes(q) ||
          e.errorCode.toLowerCase().includes(q) ||
          e.profile.toLowerCase().includes(q) ||
          String(e.status) === q,
      )
      .reverse(); // 최근 것이 위로
  }, [entries, filter, errorsOnly]);

  const current = entries.find((e) => e.seq === selected) ?? null;
  const failures = entries.filter((e) => e.status === 0 || e.status >= 400).length;

  const clear = async () => {
    await LogService.Clear();
    setEntries([]);
    setSelected(null);
  };

  return (
    <Modal opened={opened} onClose={onClose} size="95%" title={<Text fw={600}>{t('요청 로그')}</Text>}>
      <Stack gap="xs">
        <Group gap="sm" wrap="nowrap">
          <TextInput
            size="xs"
            style={{ flex: 1 }}
            leftSection={<IconSearch size={14} />}
            placeholder={t('작업·경로·오류 코드·연결·상태 코드로 찾기')}
            value={filter}
            onChange={(e) => setFilter(e.currentTarget.value)}
          />
          <Checkbox size="xs" label={t('오류만')} checked={errorsOnly} onChange={(e) => setErrorsOnly(e.currentTarget.checked)} />
          <Switch size="xs" label={t('실시간')} checked={live} onChange={(e) => setLive(e.currentTarget.checked)} />
          <Button size="xs" variant="default" leftSection={<IconTrash size={14} />} onClick={clear}>
            {t('지우기')}
          </Button>
        </Group>
        <Text size="xs" c="dimmed">
          {t('{total}건 (오류 {errors}건)', { total: formatCount(entries.length), errors: formatCount(failures) })}
          {filter || errorsOnly ? t(' · {count}건 표시', { count: formatCount(shown.length) }) : ''}
          {t(' · 최근 {max}건까지 메모리에만 보관하며, 서명·토큰은 가려서 기록합니다.', { max: formatCount(MAX_ROWS) })}
        </Text>

        <ScrollArea h={current ? 250 : 520} type="auto">
          <Table striped highlightOnHover stickyHeader verticalSpacing={3} fz="xs" layout="fixed">
            <Table.Thead>
              <Table.Tr>
                <Table.Th w={100}>{t('시각')}</Table.Th>
                <Table.Th w={130}>{t('연결')}</Table.Th>
                <Table.Th w={190}>{tc('log', '작업')}</Table.Th>
                <Table.Th w={60}>{t('메서드')}</Table.Th>
                <Table.Th w={70}>{t('상태')}</Table.Th>
                <Table.Th w={80} ta="right">
                  {t('시간')}
                </Table.Th>
                <Table.Th w={90} ta="right">
                  {t('응답 크기')}
                </Table.Th>
                <Table.Th>{tc('log', '대상')}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {shown.map((e) => (
                <Table.Tr
                  key={e.seq}
                  onClick={() => setSelected(e.seq === selected ? null : e.seq)}
                  style={{ cursor: 'pointer' }}
                  bg={e.seq === selected ? 'var(--mantine-primary-color-light)' : undefined}
                >
                  <Table.Td ff="monospace">{timeOf(e.time)}</Table.Td>
                  <Table.Td>
                    <Text size="xs" truncate>
                      {e.profile}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Text size="xs" truncate>
                      {e.operation}
                    </Text>
                  </Table.Td>
                  <Table.Td>{e.method}</Table.Td>
                  <Table.Td>
                    <Badge size="xs" variant="light" color={statusColor(e)}>
                      {e.status || t('실패')}
                    </Badge>
                  </Table.Td>
                  <Table.Td ta="right">{e.durationMs < 10 ? e.durationMs.toFixed(1) : Math.round(e.durationMs)} ms</Table.Td>
                  <Table.Td ta="right">{size(e.respBytes)}</Table.Td>
                  <Table.Td>
                    <Text size="xs" truncate title={e.url}>
                      {e.errorCode ? `[${e.errorCode}] ` : ''}
                      {target(e.url)}
                    </Text>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          {shown.length === 0 && (
            <Text size="sm" c="dimmed" ta="center" py="lg">
              {entries.length === 0 ? t('아직 기록이 없습니다. 목록을 열거나 파일을 올리면 요청이 기록됩니다.') : t('조건에 맞는 기록이 없습니다.')}
            </Text>
          )}
        </ScrollArea>

        {current && (
          <ScrollArea h={230} type="auto">
            <Stack gap="xs">
              <Group justify="space-between" wrap="nowrap">
                <Code style={{ wordBreak: 'break-all' }}>
                  {current.method} {current.url}
                </Code>
                <CopyButton value={JSON.stringify(current, null, 2)} timeout={1500}>
                  {({ copied, copy }) => (
                    <Button size="compact-xs" variant="default" leftSection={copied ? <IconCheck size={12} /> : <IconCopy size={12} />} onClick={copy}>
                      {copied ? t('복사됨') : t('JSON 복사')}
                    </Button>
                  )}
                </CopyButton>
              </Group>
              <Text size="xs">
                {t('{operation} · 상태 {status} · {ms} ms · 요청 {req} · 응답 {resp}', {
                  operation: current.operation,
                  status: current.status || t('응답 없음'),
                  ms: current.durationMs.toFixed(1),
                  req: size(current.reqBytes),
                  resp: size(current.respBytes),
                })}
                {current.requestId && t(' · 요청 ID {id}', { id: current.requestId })}
              </Text>
              {(current.errorCode || current.error) && (
                <Text size="xs" c="red">
                  {current.errorCode && `${current.errorCode}: `}
                  {current.error}
                </Text>
              )}
              <HeaderTable title={t('요청 헤더')} headers={current.reqHeader} />
              <HeaderTable title={t('응답 헤더')} headers={current.respHeader} />
            </Stack>
          </ScrollArea>
        )}
      </Stack>
    </Modal>
  );
}
