// 버킷 정보·객체 정보 뷰가 함께 쓰는 표시 요소
import type { ReactNode } from 'react';
import { ActionIcon, Badge, CopyButton, Group, Paper, Table, Text, Tooltip } from '@mantine/core';
import { IconCheck, IconCopy } from '@tabler/icons-react';

import type { SectionStatus } from '../api';
import { t } from '../i18n';

export type Row = [string, ReactNode];

/** 항목 상태가 ok가 아닐 때 보여 줄 표시. ok면 null. */
export function StatusNote({ status }: { status?: SectionStatus | null }) {
  if (!status || status.state === 'ok') return null;
  if (status.state === 'none')
    return (
      <Text size="sm" c="dimmed">
        {t('설정 안 됨')}
      </Text>
    );
  if (status.state === 'unsupported')
    return (
      <Tooltip label={status.message} multiline w={300} disabled={!status.message}>
        <Text size="sm" c="dimmed" style={{ cursor: 'help' }}>
          {t('지원하지 않음')}
        </Text>
      </Tooltip>
    );
  return (
    <Text size="sm" c="red" style={{ wordBreak: 'break-all' }}>
      {t('조회 실패: {message}', { message: status.message })}
    </Text>
  );
}

/** 제목과 내용. status가 ok가 아니면 내용 대신 상태를 보여 준다. status를 생략하면 항상 내용을 보여 준다. */
export function Section({
  title,
  status,
  action,
  children,
}: {
  title: string;
  status?: SectionStatus | null;
  /** 제목 오른쪽에 두는 버튼 등 (조회 상태와 관계없이 표시) */
  action?: ReactNode;
  children?: ReactNode;
}) {
  const ok = status === undefined || status?.state === 'ok';
  return (
    <Paper withBorder p="xs" radius="sm">
      <Group justify="space-between" gap="xs" mb={4} wrap="nowrap">
        <Text size="sm" fw={600}>
          {title}
        </Text>
        {action}
      </Group>
      {ok ? children : <StatusNote status={status} />}
    </Paper>
  );
}

/** 섹션을 패널 너비에 맞춰 여러 열로 배치한다 (오른쪽 패널은 1열, 아래 패널은 여러 열). */
export function InfoGrid({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))',
        gap: 'var(--mantine-spacing-sm)',
        alignItems: 'start',
      }}
    >
      {children}
    </div>
  );
}

/** 이름-값 표. 값이 빈 문자열인 행은 생략한다. */
export function KV({ rows }: { rows: Row[] }) {
  const visible = rows.filter(([, v]) => v !== '' && v !== null && v !== undefined);
  return (
    <Table withRowBorders={false} verticalSpacing={2} layout="fixed">
      <Table.Tbody>
        {visible.map(([k, v]) => (
          <Table.Tr key={k}>
            <Table.Td w={160} c="dimmed" style={{ verticalAlign: 'top' }}>
              {k}
            </Table.Td>
            <Table.Td style={{ wordBreak: 'break-all' }}>{v}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

export function OnOff({ on }: { on: boolean }) {
  return (
    <Badge size="sm" variant="light" color={on ? 'teal' : 'gray'}>
      {on ? t('켜짐') : t('꺼짐')}
    </Badge>
  );
}

export function Copyable({ value, label }: { value: string; label?: string }) {
  return (
    <CopyButton value={value} timeout={1500}>
      {({ copied, copy }) => (
        <Tooltip label={copied ? t('복사됨') : (label ?? t('복사'))}>
          <ActionIcon variant="subtle" color={copied ? 'teal' : 'gray'} size="sm" onClick={copy}>
            {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
          </ActionIcon>
        </Tooltip>
      )}
    </CopyButton>
  );
}

/** 이름-값 목록을 테두리 있는 표로 보여 준다 (태그, 사용자 메타데이터 등). */
export function PairTable({ rows }: { rows: [string, string][] }) {
  return (
    <Table withTableBorder verticalSpacing={4} layout="fixed">
      <Table.Tbody>
        {rows.map(([k, v]) => (
          <Table.Tr key={k}>
            <Table.Td w={160} style={{ wordBreak: 'break-all' }}>
              {k}
            </Table.Td>
            <Table.Td style={{ wordBreak: 'break-all' }}>{v}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}
