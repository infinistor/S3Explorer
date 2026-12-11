import { useDeferredValue, useEffect, useMemo, useRef } from 'react';
import { Badge, Box, Center, Group, Text, UnstyledButton } from '@mantine/core';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  IconArrowDown,
  IconArrowUp,
  IconBucket,
  IconCornerDownRight,
  IconFile,
  IconFileOff,
  IconFolderFilled,
} from '@tabler/icons-react';

import type { Entry } from '../api';
import { formatBytes, formatDate } from '../lib/format';
import { compareVersions, entryId, isOlderVersion, isVersionRow, shortVersionId } from '../lib/versions';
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
function sortPlain(entries: Entry[], sort: Sort): Entry[] {
  const dir = sort.desc ? -1 : 1;
  return [...entries].sort((a, b) => {
    if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
    const c = compare(a, b, sort.key) * dir;
    return c !== 0 ? c : collator.compare(a.name, b.name);
  });
}

interface SortedRows {
  rows: Entry[];
  /** 이전 버전이 있는 키 (현재 버전 줄에 [현재] 표시) */
  multi: Set<string>;
}

/**
 * 버전 표시에서는 같은 키의 버전을 한 묶음으로 두고, 묶음의 첫 줄(현재 버전)로 정렬한다.
 * 묶음 안은 현재 버전 먼저, 그다음 최신순이다.
 */
export function sortEntries(entries: Entry[], sort: Sort, versionMode = false): SortedRows {
  const multi = new Set<string>();
  if (!versionMode) return { rows: sortPlain(entries, sort), multi };
  const groups = new Map<string, Entry[]>();
  const heads: Entry[] = [];
  for (const e of entries) {
    if (e.isFolder) {
      heads.push(e);
      continue;
    }
    const g = groups.get(e.key);
    if (g) g.push(e);
    else groups.set(e.key, [e]);
  }
  for (const [key, g] of groups) {
    g.sort(compareVersions);
    heads.push(g[0]);
    if (g.length > 1) multi.add(key);
  }
  const rows: Entry[] = [];
  for (const h of sortPlain(heads, sort)) {
    if (h.isFolder) rows.push(h);
    else rows.push(...groups.get(h.key)!);
  }
  return { rows, multi };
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
  /** 버전 표시: 객체마다 이전 버전과 삭제 표시를 밑에 붙이고 버전 ID 열을 보인다 */
  versionMode?: boolean;
  /** 목록 끝 근처까지 스크롤했을 때 (더 불러올 것이 있을 때만 준다) */
  onEndReached?: () => void;
}

// 끝에서 이만큼 행이 남았을 때 미리 다음 페이지를 요청한다
const END_THRESHOLD = 40;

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
  versionMode = false,
  onEndReached,
}: Props) {
  // 대량 목록 정렬이 입력을 막지 않도록 지연 값으로 정렬한다.
  const deferred = useDeferredValue(entries);
  const { rows, multi } = useMemo(() => sortEntries(deferred, sort, versionMode), [deferred, sort, versionMode]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<number>(-1); // Shift 범위 선택 기준 행
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  });

  // 끝 근처가 보이면 다음 페이지를 요청한다. 행이 화면을 다 채우지 못해도 요청해 화면이 찰 때까지 이어 받는다.
  const items = virtualizer.getVirtualItems();
  const lastIndex = items.length ? items[items.length - 1].index : -1;
  useEffect(() => {
    if (onEndReached && lastIndex >= rows.length - END_THRESHOLD) onEndReached();
  }, [onEndReached, lastIndex, rows.length]);

  // 클릭: 단일 선택, Ctrl/⌘: 토글, Shift: 범위
  const clickRow = (index: number, ev: React.MouseEvent) => {
    const key = entryId(rows[index]);
    if (ev.shiftKey && anchorRef.current >= 0) {
      const [a, b] = [Math.min(anchorRef.current, index), Math.max(anchorRef.current, index)];
      const next = ev.ctrlKey || ev.metaKey ? new Set(selected) : new Set<string>();
      for (let i = a; i <= b; i++) next.add(entryId(rows[i]));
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
      onSelectedChange(new Set(rows.map(entryId)));
    } else if (ev.key === 'Escape') {
      onSelectedChange(new Set());
    } else if (ev.key === 'Enter' && selected.size === 1) {
      const e = rows.find((r) => selected.has(entryId(r)));
      if (e) onOpen(e);
    } else if (ev.key === ' ' && onPreview && selected.size === 1) {
      const e = rows.find((r) => selected.has(entryId(r)));
      if (e && !e.isFolder && !isVersionRow(e)) {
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
    <Box className={classes.table} data-versions={versionMode || undefined}>
      <div className={classes.header}>
        {header('name', t('이름'))}
        {versionMode && <div className={classes.headerCell}>{t('버전 ID')}</div>}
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
            {items.map((vi) => {
              const e = rows[vi.index];
              const id = entryId(e);
              const older = versionMode && isOlderVersion(e);
              const Icon = isBucketList
                ? IconBucket
                : e.isFolder
                  ? IconFolderFilled
                  : older
                    ? IconCornerDownRight
                    : e.deleteMarker
                      ? IconFileOff
                      : IconFile;
              return (
                <div
                  key={id}
                  className={classes.row}
                  data-selected={selected.has(id) || undefined}
                  data-version={older || e.deleteMarker || undefined}
                  style={{ transform: `translateY(${vi.start}px)`, height: ROW_HEIGHT }}
                  onClick={(ev) => clickRow(vi.index, ev)}
                  onContextMenu={(ev) => {
                    if (!onContextMenu) return;
                    ev.preventDefault();
                    ev.stopPropagation();
                    // 선택되지 않은 행을 우클릭하면 그 행만 선택한다
                    if (!selected.has(id)) {
                      onSelectedChange(new Set([id]));
                      anchorRef.current = vi.index;
                    }
                    onContextMenu(e, ev);
                  }}
                  onDoubleClick={() => onOpen(e)}
                  title={e.versionId ? `${e.key}\n${t('버전 ID')}: ${e.versionId}` : e.key}
                >
                  <div className={classes.nameCell} data-indent={older || undefined}>
                    <Icon size={16} className={e.isFolder ? classes.folderIcon : classes.fileIcon} />
                    <span className={classes.ellipsis}>
                      {older ? (e.deleteMarker ? t('삭제 표시') : t('이전 버전')) : e.name}
                    </span>
                    {versionMode && !older && e.deleteMarker && (
                      <Badge size="xs" variant="light" color="orange" style={{ flexShrink: 0 }}>
                        {t('삭제 표시')}
                      </Badge>
                    )}
                    {versionMode && !older && !e.deleteMarker && multi.has(e.key) && (
                      <Badge size="xs" variant="light" color="teal" style={{ flexShrink: 0 }}>
                        {t('현재')}
                      </Badge>
                    )}
                  </div>
                  {versionMode && (
                    <div className={classes.cell} data-mono>
                      {e.versionId ? shortVersionId(e.versionId) : ''}
                    </div>
                  )}
                  <div className={classes.cell} data-align="right">
                    {e.isFolder ? '' : e.deleteMarker ? '-' : formatBytes(e.size)}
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
