import { useDeferredValue, useMemo, useRef } from 'react';
import { Box, Center, Group, Text, UnstyledButton } from '@mantine/core';
import { useVirtualizer } from '@tanstack/react-virtual';
import { IconArrowDown, IconArrowUp, IconBucket, IconFile, IconFolderFilled } from '@tabler/icons-react';

import type { Entry } from '../api';
import { formatBytes, formatDate } from '../lib/format';
import classes from './ObjectTable.module.css';
import { t } from '../i18n';

export type SortKey = 'name' | 'size' | 'lastModified' | 'storageClass';
export interface Sort {
  key: SortKey;
  desc: boolean;
}

const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });

function compare(a: Entry, b: Entry, key: SortKey): number {
  switch (key) {
    case 'size':
      return a.size - b.size;
    case 'lastModified':
      return a.lastModified < b.lastModified ? -1 : a.lastModified > b.lastModified ? 1 : 0;
    case 'storageClass':
      return collator.compare(a.storageClass, b.storageClass);
    default:
      return collator.compare(a.name, b.name);
  }
}

// 폴더를 항상 위에 두고, 같은 종류 안에서 정렬한다. 동률이면 이름순.
export function sortEntries(entries: Entry[], sort: Sort): Entry[] {
  const dir = sort.desc ? -1 : 1;
  return [...entries].sort((a, b) => {
    if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
    const c = compare(a, b, sort.key) * dir;
    return c !== 0 ? c : collator.compare(a.name, b.name);
  });
}

const ROW_HEIGHT = 30;

interface Props {
  entries: Entry[];
  sort: Sort;
  onSortChange: (s: Sort) => void;
  selected: Set<string>;
  onSelectedChange: (keys: Set<string>) => void;
  onOpen: (e: Entry) => void;
  /** Space: 파일 하나를 큰 창으로 미리보기 */
  onPreview?: (e: Entry) => void;
  onContextMenu?: (e: Entry | null, ev: React.MouseEvent) => void; // null이면 빈 곳
  isBucketList: boolean;
  emptyText: string;
}

export function ObjectTable({
  entries,
  sort,
  onSortChange,
  selected,
  onSelectedChange,
  onOpen,
  onPreview,
  onContextMenu,
  isBucketList,
  emptyText,
}: Props) {
  // 대량 목록 정렬이 입력을 막지 않도록 지연 값으로 정렬한다.
  const deferred = useDeferredValue(entries);
  const rows = useMemo(() => sortEntries(deferred, sort), [deferred, sort]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<number>(-1); // Shift 범위 선택 기준 행
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  });

  // 클릭: 단일 선택, Ctrl/⌘: 토글, Shift: 범위
  const clickRow = (index: number, ev: React.MouseEvent) => {
    const key = rows[index].key;
    if (ev.shiftKey && anchorRef.current >= 0) {
      const [a, b] = [Math.min(anchorRef.current, index), Math.max(anchorRef.current, index)];
      const next = ev.ctrlKey || ev.metaKey ? new Set(selected) : new Set<string>();
      for (let i = a; i <= b; i++) next.add(rows[i].key);
      onSelectedChange(next);
      return;
    }
    if (ev.ctrlKey || ev.metaKey) {
      const next = new Set(selected);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      onSelectedChange(next);
    } else {
      onSelectedChange(new Set([key]));
    }
    anchorRef.current = index;
  };

  const onKeyDown = (ev: React.KeyboardEvent) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'a') {
      ev.preventDefault();
      onSelectedChange(new Set(rows.map((r) => r.key)));
    } else if (ev.key === 'Escape') {
      onSelectedChange(new Set());
    } else if (ev.key === 'Enter' && selected.size === 1) {
      const e = rows.find((r) => selected.has(r.key));
      if (e) onOpen(e);
    } else if (ev.key === ' ' && onPreview && selected.size === 1) {
      const e = rows.find((r) => selected.has(r.key));
      if (e && !e.isFolder) {
        ev.preventDefault();
        onPreview(e);
      }
    }
  };

  const header = (key: SortKey, label: string, align: 'left' | 'right' = 'left') => {
    const active = sort.key === key;
    return (
      <UnstyledButton
        className={classes.headerCell}
        data-align={align}
        onClick={() => onSortChange({ key, desc: active ? !sort.desc : false })}
      >
        <Group gap={4} wrap="nowrap" justify={align === 'right' ? 'flex-end' : 'flex-start'}>
          <span>{label}</span>
          {active && (sort.desc ? <IconArrowDown size={12} /> : <IconArrowUp size={12} />)}
        </Group>
      </UnstyledButton>
    );
  };

  return (
    <Box className={classes.table}>
      <div className={classes.header}>
        {header('name', t('이름'))}
        {header('size', t('크기'), 'right')}
        {header('lastModified', isBucketList ? t('생성일') : t('수정일'))}
        {header('storageClass', t('스토리지 클래스'))}
      </div>
      <div
        ref={scrollRef}
        className={classes.body}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onClick={(ev) => {
          if (ev.target === ev.currentTarget) onSelectedChange(new Set()); // 빈 곳 클릭 시 선택 해제
        }}
        onContextMenu={(ev) => {
          if (!onContextMenu) return;
          ev.preventDefault();
          onSelectedChange(new Set());
          onContextMenu(null, ev);
        }}
      >
        {rows.length === 0 ? (
          <Center h="100%">
            <Text c="dimmed" size="sm">
              {emptyText}
            </Text>
          </Center>
        ) : (
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((vi) => {
              const e = rows[vi.index];
              const Icon = isBucketList ? IconBucket : e.isFolder ? IconFolderFilled : IconFile;
              return (
                <div
                  key={e.key}
                  className={classes.row}
                  data-selected={selected.has(e.key) || undefined}
                  style={{ transform: `translateY(${vi.start}px)`, height: ROW_HEIGHT }}
                  onClick={(ev) => clickRow(vi.index, ev)}
                  onContextMenu={(ev) => {
                    if (!onContextMenu) return;
                    ev.preventDefault();
                    ev.stopPropagation();
                    // 선택되지 않은 행을 우클릭하면 그 행만 선택한다
                    if (!selected.has(e.key)) {
                      onSelectedChange(new Set([e.key]));
                      anchorRef.current = vi.index;
                    }
                    onContextMenu(e, ev);
                  }}
                  onDoubleClick={() => onOpen(e)}
                  title={e.key}
                >
                  <div className={classes.nameCell}>
                    <Icon size={16} className={e.isFolder ? classes.folderIcon : classes.fileIcon} />
                    <span className={classes.ellipsis}>{e.name}</span>
                  </div>
                  <div className={classes.cell} data-align="right">
                    {e.isFolder ? '' : formatBytes(e.size)}
                  </div>
                  <div className={classes.cell}>{formatDate(e.lastModified)}</div>
                  <div className={classes.cell}>{e.storageClass}</div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Box>
  );
}
