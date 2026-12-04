import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ActionIcon, Box, Center, Group, ScrollArea, Stack, Text, Tooltip } from '@mantine/core';
import {
  IconBucket,
  IconFile,
  IconLayoutBottombar,
  IconLayoutSidebarRight,
  IconRefresh,
  IconX,
} from '@tabler/icons-react';

import { BucketInfoView } from './BucketInfoView';
import { ObjectInfoView, type PropertyAction } from './ObjectInfoView';
import { PreviewSection } from './preview/PreviewPane';
import { t } from '../i18n';

export type DetailPosition = 'right' | 'bottom';

export type DetailTarget =
  | { kind: 'bucket'; profileId: string; bucket: string }
  | { kind: 'object'; profileId: string; bucket: string; key: string };

interface Props {
  position: DetailPosition;
  target: DetailTarget | null;
  /** 대상이 없을 때 보여 줄 안내 */
  emptyText: string;
  /** 바뀌면 다시 조회한다 (메타데이터·태그 저장 후) */
  refreshKey: number;
  onClose: () => void;
  onTogglePosition: () => void;
  onAction?: (action: PropertyAction, key: string) => void;
}

const SIZE_KEY = 's3e.detail.size.';
const DEFAULT_SIZE: Record<DetailPosition, number> = { right: 420, bottom: 300 };
const MIN_SIZE: Record<DetailPosition, number> = { right: 260, bottom: 140 };

function loadSize(pos: DetailPosition): number {
  try {
    const v = Number(localStorage.getItem(SIZE_KEY + pos));
    return Number.isFinite(v) && v >= MIN_SIZE[pos] ? v : DEFAULT_SIZE[pos];
  } catch {
    return DEFAULT_SIZE[pos];
  }
}

function saveSize(pos: DetailPosition, size: number) {
  try {
    localStorage.setItem(SIZE_KEY + pos, String(Math.round(size)));
  } catch {
    // 저장하지 못해도 동작에는 문제없다
  }
}

/** 목록 오른쪽 또는 아래에 붙는 상세 정보 패널. 경계선을 끌어 크기를 바꿀 수 있다. */
export function DetailPanel({ position, target, emptyText, refreshKey, onClose, onTogglePosition, onAction }: Props) {
  const [sizes, setSizes] = useState<Record<DetailPosition, number>>(() => ({
    right: loadSize('right'),
    bottom: loadSize('bottom'),
  }));
  const [version, setVersion] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const isRight = position === 'right';
  const size = sizes[position];

  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const startPos = isRight ? e.clientX : e.clientY;
    const startSize = size;
    const parent = panelRef.current?.parentElement?.getBoundingClientRect();
    const max = parent ? (isRight ? parent.width : parent.height) * 0.8 : 2000;
    let last = startSize;

    const move = (ev: PointerEvent) => {
      const delta = startPos - (isRight ? ev.clientX : ev.clientY);
      last = Math.max(MIN_SIZE[position], Math.min(max, startSize + delta));
      setSizes((s) => ({ ...s, [position]: last }));
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      saveSize(position, last);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };

  const title =
    target?.kind === 'object' ? t('객체 정보') : target?.kind === 'bucket' ? t('버킷 정보') : t('상세 정보');
  const name = target?.kind === 'object' ? target.key.split('/').pop() : target?.kind === 'bucket' ? target.bucket : '';
  const Icon = target?.kind === 'object' ? IconFile : IconBucket;
  const refresh = refreshKey * 1000 + version;

  return (
    <Box
      ref={panelRef}
      style={{
        display: 'flex',
        flexDirection: isRight ? 'row' : 'column',
        flex: `0 0 ${size}px`,
        minWidth: 0,
        minHeight: 0,
      }}
    >
      {/* 크기 조절 손잡이 */}
      <Box
        onPointerDown={startResize}
        aria-label={t('패널 크기 조절')}
        style={{
          flex: '0 0 6px',
          cursor: isRight ? 'col-resize' : 'row-resize',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          touchAction: 'none',
        }}
      >
        <Box
          style={{
            background: 'var(--mantine-color-default-border)',
            ...(isRight ? { width: 1, height: '100%' } : { height: 1, width: '100%' }),
          }}
        />
      </Box>

      <Box style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <Group gap={6} wrap="nowrap" px="xs" py={4} justify="space-between">
          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
            <Icon size={16} style={{ flexShrink: 0 }} />
            <Text size="sm" fw={600} style={{ flexShrink: 0 }}>
              {title}
            </Text>
            {name && (
              <Text size="sm" c="dimmed" truncate="end">
                {name}
              </Text>
            )}
          </Group>
          <Group gap={2} wrap="nowrap">
            <Tooltip label={t('새로고침')}>
              <ActionIcon variant="subtle" color="gray" size="sm" disabled={!target} onClick={() => setVersion((v) => v + 1)}>
                <IconRefresh size={14} />
              </ActionIcon>
            </Tooltip>
            <Tooltip label={isRight ? t('아래로 옮기기') : t('오른쪽으로 옮기기')}>
              <ActionIcon variant="subtle" color="gray" size="sm" onClick={onTogglePosition}>
                {isRight ? <IconLayoutBottombar size={14} /> : <IconLayoutSidebarRight size={14} />}
              </ActionIcon>
            </Tooltip>
            <Tooltip label={t('닫기')}>
              <ActionIcon variant="subtle" color="gray" size="sm" onClick={onClose}>
                <IconX size={14} />
              </ActionIcon>
            </Tooltip>
          </Group>
        </Group>

        {target ? (
          <ScrollArea style={{ flex: 1 }} type="auto" offsetScrollbars px="xs" pb="xs">
            {target.kind === 'object' ? (
              <Stack gap="md">
                <PreviewSection
                  target={target}
                  refreshKey={refresh}
                  onLarge={onAction ? () => onAction('preview', target.key) : undefined}
                />
                <ObjectInfoView target={target} refreshKey={refresh} onAction={onAction} />
              </Stack>
            ) : (
              <BucketInfoView target={target} refreshKey={refresh} />
            )}
          </ScrollArea>
        ) : (
          <Center style={{ flex: 1 }} p="md">
            <Text size="sm" c="dimmed" ta="center">
              {emptyText}
            </Text>
          </Center>
        )}
      </Box>
    </Box>
  );
}
