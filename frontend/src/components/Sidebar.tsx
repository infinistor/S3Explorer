import { useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { ActionIcon, Button, Group, Menu, NavLink, Paper, Portal, ScrollArea, Stack, Text, Tooltip } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import {
  IconCheck,
  IconCloud,
  IconDots,
  IconEdit,
  IconFolder,
  IconFolderOpen,
  IconFolderPlus,
  IconFolderSymlink,
  IconPlus,
  IconServer,
  IconTrash,
} from '@tabler/icons-react';

import { Kind, ProfileService, type Folder, type ProfileView } from '../api';
import { errorMessage } from '../lib/errors';
import { useAppStore } from '../stores/app';
import { NameModal, type NamePrompt } from './dialogs/NameModal';
import { t, tc } from '../i18n';

interface Props {
  onCreate: (folder?: string) => void;
  onEdit: (p: ProfileView) => void;
}

// 끌고 있는 항목
type DragItem = { kind: 'profile'; id: string; label: string } | { kind: 'folder'; name: string; label: string };

// 놓을 자리
type DropTarget =
  | { kind: 'profile'; id: string; after: boolean } // 연결 앞·뒤 (그 연결의 폴더로 들어감)
  | { kind: 'into'; name: string } // 연결을 폴더 안 맨 뒤로
  | { kind: 'folder'; name: string; after: boolean } // 폴더를 다른 폴더 앞·뒤로
  | { kind: 'end' }; // 연결을 폴더 밖 맨 뒤로

interface DragState {
  item: DragItem;
  x: number;
  y: number;
  target: DropTarget | null;
}

const DRAG_THRESHOLD = 5; // 이만큼 움직여야 끌기로 본다(그 전에는 클릭)

// 놓을 자리 표시: 위·아래 선, 또는 폴더 강조
const lineBefore: CSSProperties = { boxShadow: 'inset 0 2px 0 var(--mantine-primary-color-filled)' };
const lineAfter: CSSProperties = { boxShadow: 'inset 0 -2px 0 var(--mantine-primary-color-filled)' };
const intoStyle: CSSProperties = {
  backgroundColor: 'var(--mantine-primary-color-light)',
  outline: '1px dashed var(--mantine-primary-color-filled)',
  outlineOffset: -1,
};

function sameLayout(f1: Folder[], p1: ProfileView[], f2: Folder[], p2: ProfileView[]): boolean {
  return (
    f1.length === f2.length &&
    f1.every((f, i) => f.name === f2[i].name && f.collapsed === f2[i].collapsed) &&
    p1.length === p2.length &&
    p1.every((p, i) => p.id === p2[i].id && p.folder === p2[i].folder)
  );
}

function folderNameError(v: string, folders: Folder[], except = ''): string | null {
  const name = v.trim();
  if (!name) return t('폴더 이름을 입력하세요');
  if (name !== except && folders.some((f) => f.name === name)) return t('같은 이름의 폴더가 이미 있습니다');
  return null;
}

export function Sidebar({ onCreate, onEdit }: Props) {
  const profiles = useAppStore((s) => s.profiles);
  const folders = useAppStore((s) => s.folders);
  const profilesLoaded = useAppStore((s) => s.profilesLoaded);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [prompt, setPrompt] = useState<NamePrompt | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);

  const known = new Set(folders.map((f) => f.name));
  const loose = profiles.filter((p) => !p.folder || !known.has(p.folder));

  const apply = async (nf: Folder[], np: ProfileView[]) => {
    const s = useAppStore.getState();
    if (sameLayout(nf, np, s.folders, s.profiles)) return;
    try {
      await s.setLayout(nf, np);
    } catch (err) {
      notifications.show({ color: 'red', title: t('연결 목록을 바꾸지 못했습니다'), message: errorMessage(err) });
    }
  };

  // ── 끌어서 옮기기 ──
  // WebKitGTK에서 HTML5 드래그가 파일 드롭 처리와 부딪히지 않도록 포인터 이벤트로 직접 구현한다.

  const findTarget = (item: DragItem, x: number, y: number): DropTarget | null => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!el || !rootRef.current?.contains(el)) return null;
    if (item.kind === 'folder') {
      const group = el.closest<HTMLElement>('[data-folder-group]');
      const { folders: fs } = useAppStore.getState();
      if (!group) return fs.length ? { kind: 'folder', name: fs[fs.length - 1].name, after: true } : null;
      const name = group.dataset.folderGroup!;
      const r = group.getBoundingClientRect();
      return { kind: 'folder', name, after: y > r.top + r.height / 2 };
    }
    const row = el.closest<HTMLElement>('[data-row]');
    if (!row) return { kind: 'end' };
    const key = row.dataset.key!;
    if (row.dataset.row === 'folder') return { kind: 'into', name: key };
    if (key === item.id) return null;
    const r = row.getBoundingClientRect();
    return { kind: 'profile', id: key, after: y > r.top + r.height / 2 };
  };

  const drop = (item: DragItem, target: DropTarget) => {
    const { folders: fs, profiles: ps } = useAppStore.getState();
    if (item.kind === 'profile') {
      const moving = ps.find((p) => p.id === item.id);
      if (!moving) return;
      const rest = ps.filter((p) => p.id !== item.id);
      if (target.kind === 'profile') {
        const ti = rest.findIndex((p) => p.id === target.id);
        if (ti < 0) return;
        const at = ti + (target.after ? 1 : 0);
        void apply(fs, [...rest.slice(0, at), { ...moving, folder: rest[ti].folder }, ...rest.slice(at)]);
      } else if (target.kind === 'into') {
        void apply(fs, [...rest, { ...moving, folder: target.name }]);
      } else if (target.kind === 'end') {
        void apply(fs, [...rest, { ...moving, folder: '' }]);
      }
      return;
    }
    if (target.kind !== 'folder' || target.name === item.name) return;
    const moving = fs.find((f) => f.name === item.name);
    if (!moving) return;
    const rest = fs.filter((f) => f.name !== item.name);
    const at = rest.findIndex((f) => f.name === target.name) + (target.after ? 1 : 0);
    void apply([...rest.slice(0, at), moving, ...rest.slice(at)], ps);
  };

  const startDrag = (e: ReactPointerEvent, item: DragItem) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('[data-no-drag]')) return;
    const sx = e.clientX;
    const sy = e.clientY;
    let active = false;

    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('keydown', key, true);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
    const move = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < DRAG_THRESHOLD) return;
        active = true;
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'grabbing';
      }
      setDrag({ item, x: ev.clientX, y: ev.clientY, target: findTarget(item, ev.clientX, ev.clientY) });
    };
    const up = (ev: PointerEvent) => {
      cleanup();
      if (!active) return;
      // 놓은 직후의 클릭(연결 열기·폴더 접기)은 무시한다
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 0);
      setDrag(null);
      const target = findTarget(item, ev.clientX, ev.clientY);
      if (target) drop(item, target);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.stopPropagation();
      cleanup();
      setDrag(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('keydown', key, true);
  };

  // ── 폴더 관리 ──

  const newFolder = () =>
    setPrompt({
      title: t('새 폴더'),
      label: t('폴더 이름'),
      placeholder: t('예: 운영'),
      confirmLabel: t('만들기'),
      validate: (v) => folderNameError(v, useAppStore.getState().folders),
      onSubmit: async (v) => {
        const s = useAppStore.getState();
        await s.setLayout([...s.folders, { name: v.trim(), collapsed: false }], s.profiles);
      },
    });

  const renameFolder = (name: string) =>
    setPrompt({
      title: t('폴더 이름 바꾸기'),
      label: t('폴더 이름'),
      initial: name,
      confirmLabel: t('바꾸기'),
      validate: (v) => folderNameError(v, useAppStore.getState().folders, name),
      onSubmit: async (v) => {
        const next = v.trim();
        const s = useAppStore.getState();
        await s.setLayout(
          s.folders.map((f) => (f.name === name ? { ...f, name: next } : f)),
          s.profiles.map((p) => (p.folder === name ? { ...p, folder: next } : p)),
        );
      },
    });

  const deleteFolder = (name: string) => {
    const count = profiles.filter((p) => p.folder === name).length;
    const doDelete = () => {
      const s = useAppStore.getState();
      void apply(
        s.folders.filter((f) => f.name !== name),
        [
          ...s.profiles.filter((p) => p.folder !== name),
          ...s.profiles.filter((p) => p.folder === name).map((p) => ({ ...p, folder: '' })),
        ],
      );
    };
    if (count === 0) return doDelete();
    modals.openConfirmModal({
      title: t('폴더 삭제'),
      children: (
        <Text size="sm">
          {t('"{name}" 폴더를 삭제합니다. 안에 있는 연결 {count}개는 지워지지 않고 폴더 밖으로 옮겨집니다.', { name, count })}
        </Text>
      ),
      labels: { confirm: t('삭제'), cancel: t('취소') },
      confirmProps: { color: 'red' },
      onConfirm: doDelete,
    });
  };

  const toggleFolder = (name: string) => {
    const s = useAppStore.getState();
    void apply(
      s.folders.map((f) => (f.name === name ? { ...f, collapsed: !f.collapsed } : f)),
      s.profiles,
    );
  };

  const moveToFolder = (id: string, folder: string) => {
    const s = useAppStore.getState();
    const moving = s.profiles.find((p) => p.id === id);
    if (!moving || moving.folder === folder) return;
    void apply(s.folders, [...s.profiles.filter((p) => p.id !== id), { ...moving, folder }]);
  };

  const dt = drag?.target;
  const profileIndicator = (id: string): CSSProperties | undefined =>
    dt?.kind === 'profile' && dt.id === id ? (dt.after ? lineAfter : lineBefore) : undefined;

  const renderProfile = (p: ProfileView) => (
    <ProfileNode
      key={p.id}
      profile={p}
      folders={folders}
      dragging={drag?.item.kind === 'profile' && drag.item.id === p.id}
      indicator={profileIndicator(p.id)}
      onPointerDown={(e) => startDrag(e, { kind: 'profile', id: p.id, label: p.name })}
      onEdit={() => onEdit(p)}
      onMove={(folder) => moveToFolder(p.id, folder)}
    />
  );

  return (
    <Stack gap="xs" h="100%">
      <Group justify="space-between" px={4} wrap="nowrap">
        <Text size="sm" fw={600}>
          {tc('list', '연결')}
        </Text>
        <Group gap={4} wrap="nowrap">
          <Tooltip label={t('새 폴더')}>
            <ActionIcon variant="subtle" color="gray" aria-label={t('새 폴더')} onClick={newFolder}>
              <IconFolderPlus size={18} />
            </ActionIcon>
          </Tooltip>
          <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => onCreate()}>
            {t('새 연결')}
          </Button>
        </Group>
      </Group>
      <ScrollArea
        ref={rootRef}
        style={{ flex: 1 }}
        type="auto"
        onClickCapture={(e) => {
          if (!suppressClick.current) return;
          e.stopPropagation();
          e.preventDefault();
        }}
      >
        {profilesLoaded && profiles.length === 0 && folders.length === 0 && (
          <Text size="sm" c="dimmed" px={4}>
            {t('등록된 연결이 없습니다. [새 연결]로 추가하세요.')}
          </Text>
        )}
        {folders.map((f) => (
          <FolderNode
            key={f.name}
            folder={f}
            items={profiles.filter((p) => p.folder === f.name)}
            dragging={drag?.item.kind === 'folder' && drag.item.name === f.name}
            groupIndicator={dt?.kind === 'folder' && dt.name === f.name ? (dt.after ? lineAfter : lineBefore) : undefined}
            into={dt?.kind === 'into' && dt.name === f.name}
            onPointerDown={(e) => startDrag(e, { kind: 'folder', name: f.name, label: f.name })}
            onToggle={() => toggleFolder(f.name)}
            onCreate={() => onCreate(f.name)}
            onRename={() => renameFolder(f.name)}
            onDelete={() => deleteFolder(f.name)}
            renderProfile={renderProfile}
          />
        ))}
        {loose.map(renderProfile)}
        {/* 폴더 밖 맨 뒤 자리 표시 */}
        {dt?.kind === 'end' && <div style={{ height: 2, background: 'var(--mantine-primary-color-filled)' }} />}
      </ScrollArea>

      {drag && (
        <Portal>
          <Paper
            shadow="md"
            px="xs"
            py={4}
            withBorder
            style={{ position: 'fixed', left: drag.x + 12, top: drag.y + 8, pointerEvents: 'none', zIndex: 1000 }}
          >
            <Group gap={6} wrap="nowrap">
              {drag.item.kind === 'folder' && <IconFolder size={14} />}
              <Text size="sm">{drag.item.label}</Text>
            </Group>
          </Paper>
        </Portal>
      )}
      <NameModal prompt={prompt} onClose={() => setPrompt(null)} />
    </Stack>
  );
}

interface FolderNodeProps {
  folder: Folder;
  items: ProfileView[];
  dragging: boolean;
  groupIndicator?: CSSProperties;
  into: boolean;
  onPointerDown: (e: ReactPointerEvent) => void;
  onToggle: () => void;
  onCreate: () => void;
  onRename: () => void;
  onDelete: () => void;
  renderProfile: (p: ProfileView) => ReactNode;
}

function FolderNode({
  folder,
  items,
  dragging,
  groupIndicator,
  into,
  onPointerDown,
  onToggle,
  onCreate,
  onRename,
  onDelete,
  renderProfile,
}: FolderNodeProps) {
  const currentId = useAppStore((s) => s.location?.profileId);
  const opened = !folder.collapsed;
  // 접힌 폴더 안에 지금 연결이 있으면 폴더를 강조한다
  const hidesCurrent = !opened && items.some((p) => p.id === currentId);
  const Icon = opened ? IconFolderOpen : IconFolder;

  return (
    <div data-folder-group={folder.name} style={{ ...groupIndicator, opacity: dragging ? 0.4 : undefined }}>
      <NavLink
        data-row="folder"
        data-key={folder.name}
        label={folder.name}
        leftSection={<Icon size={18} />}
        opened={opened}
        onChange={onToggle}
        active={hidesCurrent}
        variant="subtle"
        style={into ? intoStyle : undefined}
        onPointerDown={onPointerDown}
        disableRightSectionRotation
        rightSection={
          <Group gap={4} wrap="nowrap">
            <Text size="xs" c="dimmed">
              {items.length}
            </Text>
            <Menu position="bottom-end" withinPortal>
              <Menu.Target>
                <ActionIcon
                  data-no-drag
                  variant="subtle"
                  color="gray"
                  size="sm"
                  aria-label={t('폴더 메뉴')}
                  onClick={(e) => e.stopPropagation()}
                >
                  <IconDots size={16} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
                <Menu.Item leftSection={<IconPlus size={14} />} onClick={onCreate}>
                  {t('이 폴더에 새 연결')}
                </Menu.Item>
                <Menu.Item leftSection={<IconEdit size={14} />} onClick={onRename}>
                  {t('이름 바꾸기')}
                </Menu.Item>
                <Menu.Divider />
                <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={onDelete}>
                  {t('폴더 삭제')}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        }
      >
        {items.length > 0 ? (
          items.map(renderProfile)
        ) : (
          <Text size="xs" c="dimmed" px="sm" py={4}>
            {t('빈 폴더 · 연결을 끌어다 놓으세요')}
          </Text>
        )}
      </NavLink>
    </div>
  );
}

interface ProfileNodeProps {
  profile: ProfileView;
  folders: Folder[];
  dragging: boolean;
  indicator?: CSSProperties;
  onPointerDown: (e: ReactPointerEvent) => void;
  onEdit: () => void;
  onMove: (folder: string) => void;
}

// 연결 하나. 누르면 오른쪽에 버킷 목록을 연다 (버킷은 사이드바에 펼치지 않는다).
function ProfileNode({ profile, folders, dragging, indicator, onPointerDown, onEdit, onMove }: ProfileNodeProps) {
  const location = useAppStore((s) => s.location);
  const navigate = useAppStore((s) => s.navigate);
  const loadProfiles = useAppStore((s) => s.loadProfiles);
  const clearProfile = useAppStore((s) => s.clearProfile);

  const isCurrent = location?.profileId === profile.id;

  const confirmDelete = () =>
    modals.openConfirmModal({
      title: t('연결 삭제'),
      children: (
        <Text size="sm">
          {t('"{name}" 연결을 삭제합니다. 저장된 Secret Key도 함께 삭제됩니다. S3의 데이터는 삭제되지 않습니다.', { name: profile.name })}
        </Text>
      ),
      labels: { confirm: t('삭제'), cancel: t('취소') },
      confirmProps: { color: 'red' },
      onConfirm: async () => {
        try {
          await ProfileService.Delete(profile.id);
          clearProfile(profile.id);
          await loadProfiles();
        } catch (err) {
          notifications.show({ color: 'red', title: t('삭제 실패'), message: errorMessage(err) });
        }
      },
    });

  const Icon = profile.kind === Kind.KindAWS ? IconCloud : IconServer;
  const folderItem = (name: string, label: string) => (
    <Menu.Item
      key={name || '-'}
      leftSection={profile.folder === name ? <IconCheck size={14} /> : <span style={{ width: 14 }} />}
      onClick={() => onMove(name)}
    >
      {label}
    </Menu.Item>
  );

  return (
    <NavLink
      data-row="profile"
      data-key={profile.id}
      label={profile.name}
      description={profile.endpoint || 'AWS S3'}
      leftSection={<Icon size={18} />}
      active={isCurrent}
      style={{ ...indicator, opacity: dragging ? 0.4 : undefined }}
      onPointerDown={onPointerDown}
      onClick={() => navigate({ profileId: profile.id, bucket: '', prefix: '' })}
      onAuxClick={(e) => {
        if (e.button === 1) useAppStore.getState().newTab({ profileId: profile.id, bucket: '', prefix: '' }); // 가운데 버튼: 새 탭
      }}
      rightSection={
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <ActionIcon
              data-no-drag
              variant="subtle"
              color="gray"
              size="sm"
              aria-label={t('연결 메뉴')}
              onClick={(e) => e.stopPropagation()}
            >
              <IconDots size={16} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
            <Menu.Item leftSection={<IconEdit size={14} />} onClick={onEdit}>
              {t('편집')}
            </Menu.Item>
            {folders.length > 0 && (
              <Menu.Sub>
                <Menu.Sub.Target>
                  <Menu.Sub.Item leftSection={<IconFolderSymlink size={14} />}>{t('폴더로 이동')}</Menu.Sub.Item>
                </Menu.Sub.Target>
                <Menu.Sub.Dropdown>
                  {folders.map((f) => folderItem(f.name, f.name))}
                  <Menu.Divider />
                  {folderItem('', t('폴더 밖으로'))}
                </Menu.Sub.Dropdown>
              </Menu.Sub>
            )}
            <Menu.Divider />
            <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={confirmDelete}>
              {t('삭제')}
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      }
    />
  );
}
