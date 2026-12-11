import { useEffect, useMemo, useState } from 'react';
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Loader,
  Menu,
  Modal,
  ScrollArea,
  Stack,
  Table,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconDots, IconDownload, IconHistory, IconRestore, IconSearch, IconTrash, IconTrashX } from '@tabler/icons-react';

import { ObjectService, TransferService, type DeletedList, type ObjectVersion, type VersionList } from '../../api';
import { errorMessage, isCancelError } from '../../lib/errors';
import { formatBytes, formatCount, formatDate } from '../../lib/format';
import { shortVersionId } from '../../lib/versions';
import { Copyable } from '../InfoParts';
import type { ObjectRef } from './ObjectDialogs';
import { t } from '../../i18n';

export interface PrefixRef {
  profileId: string;
  bucket: string;
  prefix: string;
}

function baseName(key: string) {
  return key.slice(key.lastIndexOf('/') + 1);
}

// ---- 버전 기록 ----

interface VersionsProps {
  target: ObjectRef | null;
  onClose: () => void;
  /** 버전을 지정해 내려받기 (전송 시작 대화상자를 연다) */
  onDownload: (key: string, versionId: string) => void;
  /** 복원·삭제·되살리기 등으로 현재 버전이 바뀌었을 때 */
  onChanged: () => void;
}

export function VersionsModal({ target, onClose, onDownload, onChanged }: VersionsProps) {
  const [list, setList] = useState<VersionList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null); // 작업 중인 버전 ID
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!target) return;
    setList(null);
    setError(null);
    const call = ObjectService.ListVersions(target.profileId, target.bucket, target.key);
    call.then(setList).catch((err) => {
      if (!isCancelError(err)) setError(errorMessage(err));
    });
    return () => {
      void call.cancel();
    };
  }, [target, reloadKey]);

  if (!target) return null;

  const versions = list?.versions ?? [];
  const latest = versions[0];
  const isDeleted = !!latest?.deleteMarker;
  const unversioned = versions.length === 1 && latest?.versionId === 'null';

  const run = async (id: string, fn: () => Promise<void>, done: string) => {
    setBusy(id);
    try {
      await fn();
      notifications.show({ color: 'green', message: done });
      setReloadKey((k) => k + 1);
      onChanged();
    } catch (err) {
      notifications.show({ color: 'red', title: t('작업 실패'), message: errorMessage(err), autoClose: 8000 });
    } finally {
      setBusy(null);
    }
  };

  const restore = (v: ObjectVersion) =>
    run(
      v.versionId,
      () => ObjectService.RestoreVersion(target.profileId, target.bucket, target.key, v.versionId, v.size),
      t('{date} 버전을 현재 버전으로 복원했습니다', { date: formatDate(v.lastModified) }),
    );

  const undelete = () =>
    run('undelete', () => ObjectService.Undelete(target.profileId, target.bucket, [target.key]), t('"{name}"을(를) 되살렸습니다', { name: baseName(target.key) }));

  const removeVersion = (v: ObjectVersion) =>
    modals.openConfirmModal({
      title: v.deleteMarker ? t('삭제 표시 제거') : t('버전 영구 삭제'),
      children: (
        <Text size="sm">
          {v.deleteMarker
            ? t('이 삭제 표시를 지웁니다.')
            : t('{date}에 만들어진 버전({size})을 영구 삭제합니다. 되돌릴 수 없습니다.', {
                date: formatDate(v.lastModified),
                size: formatBytes(v.size),
              })}
          {v.isLatest && !v.deleteMarker && ' ' + t('현재 버전을 지우면 바로 이전 버전이 현재 버전이 됩니다.')}
          {v.isLatest && v.deleteMarker && ' ' + t('바로 이전 버전이 다시 현재 버전이 됩니다.')}
        </Text>
      ),
      labels: { confirm: t('삭제'), cancel: t('취소') },
      confirmProps: { color: 'red' },
      onConfirm: () =>
        run(
          v.versionId,
          () => ObjectService.DeleteVersion(target.profileId, target.bucket, target.key, v.versionId),
          v.deleteMarker ? t('삭제 표시를 지웠습니다') : t('버전을 영구 삭제했습니다'),
        ),
    });

  return (
    <Modal
      opened
      onClose={onClose}
      size="xl"
      title={
        <Group gap={6}>
          <IconHistory size={18} />
          <Text fw={600}>{t('버전 기록')}</Text>
          <Text c="dimmed" size="sm" style={{ wordBreak: 'break-all' }}>
            {target.key}
          </Text>
        </Group>
      }
    >
      <Stack gap="sm">
        {error && <Alert color="red">{error}</Alert>}
        {!list && !error && (
          <Group gap="xs">
            <Loader size="sm" />
            <Text size="sm" c="dimmed">
              {t('버전 목록을 불러오는 중…')}
            </Text>
          </Group>
        )}
        {list && versions.length === 0 && <Alert color="gray">{t('버전이 없습니다. 이미 모든 버전이 삭제되었을 수 있습니다.')}</Alert>}
        {isDeleted && (
          <Alert color="orange" title={t('삭제된 객체')}>
            <Group justify="space-between" gap="xs">
              <Text size="sm">{t('현재 버전이 삭제 표시입니다. 되살리면 가장 최근의 이전 버전이 다시 현재 버전이 됩니다.')}</Text>
              <Button size="xs" leftSection={<IconRestore size={14} />} loading={busy === 'undelete'} onClick={undelete}>
                {t('되살리기')}
              </Button>
            </Group>
          </Alert>
        )}
        {unversioned && (
          <Text size="xs" c="dimmed">
            {t('버전 관리를 켜기 전에 올린 객체이거나 버전 관리가 꺼진 버킷입니다. 이전 버전을 남기려면 버킷 정보에서 버전 관리를 켜세요.')}
          </Text>
        )}
        {list?.truncated && (
          <Alert color="yellow">
            {t('버전이 너무 많아 최근 {count}개만 표시합니다.', { count: formatCount(versions.length) })}
          </Alert>
        )}

        {versions.length > 0 && (
          <ScrollArea.Autosize mah={420}>
            <Table striped highlightOnHover stickyHeader verticalSpacing={6} layout="fixed">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th w={110}>{t('상태')}</Table.Th>
                  <Table.Th w={170}>{t('수정일')}</Table.Th>
                  <Table.Th w={100} ta="right">
                    {t('크기')}
                  </Table.Th>
                  <Table.Th>{t('버전 ID')}</Table.Th>
                  <Table.Th w={48} />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {versions.map((v) => (
                  <Table.Tr key={v.versionId + (v.deleteMarker ? '-dm' : '')} c={v.deleteMarker ? 'dimmed' : undefined}>
                    <Table.Td>
                      <Group gap={4} wrap="nowrap">
                        {v.isLatest && (
                          <Badge size="sm" variant="light" color={v.deleteMarker ? 'orange' : 'teal'}>
                            {t('현재')}
                          </Badge>
                        )}
                        {v.deleteMarker && (
                          <Badge size="sm" variant="outline" color="gray">
                            {t('삭제 표시')}
                          </Badge>
                        )}
                      </Group>
                    </Table.Td>
                    <Table.Td>{formatDate(v.lastModified)}</Table.Td>
                    <Table.Td ta="right">{v.deleteMarker ? '-' : formatBytes(v.size)}</Table.Td>
                    <Table.Td>
                      <Group gap={2} wrap="nowrap">
                        <Tooltip label={v.versionId} openDelay={300}>
                          <Text size="sm" ff="monospace" truncate>
                            {shortVersionId(v.versionId)}
                          </Text>
                        </Tooltip>
                        <Copyable value={v.versionId} label={t('버전 ID 복사')} />
                      </Group>
                    </Table.Td>
                    <Table.Td>
                      {busy === v.versionId ? (
                        <Loader size="xs" />
                      ) : (
                        <Menu position="bottom-end" withinPortal>
                          <Menu.Target>
                            <ActionIcon variant="subtle" color="gray" aria-label={t('버전 작업')} disabled={!!busy}>
                              <IconDots size={16} />
                            </ActionIcon>
                          </Menu.Target>
                          <Menu.Dropdown>
                            {!v.deleteMarker && (
                              <Menu.Item leftSection={<IconDownload size={14} />} onClick={() => onDownload(target.key, v.versionId)}>
                                {t('이 버전 다운로드…')}
                              </Menu.Item>
                            )}
                            {!v.deleteMarker && !v.isLatest && (
                              <Menu.Item leftSection={<IconRestore size={14} />} onClick={() => restore(v)}>
                                {t('이 버전으로 복원')}
                              </Menu.Item>
                            )}
                            {!v.deleteMarker && <Menu.Divider />}
                            <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={() => removeVersion(v)}>
                              {v.deleteMarker ? t('삭제 표시 제거…') : t('이 버전 영구 삭제…')}
                            </Menu.Item>
                          </Menu.Dropdown>
                        </Menu>
                      )}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </ScrollArea.Autosize>
        )}
        <Text size="xs" c="dimmed">
          {t('복원하면 선택한 버전을 복사해 새 현재 버전을 만듭니다. 기존 버전은 그대로 남습니다.')}
        </Text>
      </Stack>
    </Modal>
  );
}

// ---- 삭제된 항목 ----

interface DeletedProps {
  target: PrefixRef | null;
  onClose: () => void;
  onChanged: () => void;
  onShowVersions: (key: string) => void;
}

export function DeletedModal({ target, onClose, onChanged, onShowVersions }: DeletedProps) {
  const [list, setList] = useState<DeletedList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!target) return;
    setList(null);
    setError(null);
    setChecked(new Set());
    const call = ObjectService.ListDeleted(target.profileId, target.bucket, target.prefix);
    call.then(setList).catch((err) => {
      if (!isCancelError(err)) setError(errorMessage(err));
    });
    return () => {
      void call.cancel();
    };
  }, [target, reloadKey]);

  useEffect(() => setFilter(''), [target]);

  const items = useMemo(() => {
    const all = list?.items ?? [];
    const q = filter.trim().toLowerCase();
    return q ? all.filter((d) => d.key.toLowerCase().includes(q)) : all;
  }, [list, filter]);

  if (!target) return null;

  const rel = (key: string) => key.slice(target.prefix.length);
  const allChecked = items.length > 0 && items.every((d) => checked.has(d.key));
  const toggleAll = () => setChecked(allChecked ? new Set() : new Set(items.map((d) => d.key)));
  const toggle = (key: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const restore = async () => {
    const keys = [...checked];
    setRestoring(true);
    try {
      await ObjectService.Undelete(target.profileId, target.bucket, keys);
      notifications.show({ color: 'green', message: t('{count}개 항목을 되살렸습니다', { count: formatCount(keys.length) }) });
      onChanged();
    } catch (err) {
      notifications.show({ color: 'red', title: t('되살리기 실패'), message: errorMessage(err), autoClose: 8000 });
      onChanged();
    } finally {
      setRestoring(false);
      setReloadKey((k) => k + 1);
    }
  };

  const where = `${target.bucket}/${target.prefix}`;
  return (
    <Modal
      opened
      onClose={onClose}
      size="xl"
      title={
        <Group gap={6}>
          <IconRestore size={18} />
          <Text fw={600}>{t('삭제된 항목')}</Text>
          <Text c="dimmed" size="sm" style={{ wordBreak: 'break-all' }}>
            {where}
          </Text>
        </Group>
      }
    >
      <Stack gap="sm">
        <Text size="xs" c="dimmed">
          {t('버전 관리가 켜진 버킷에서 삭제했지만 이전 버전이 남아 있는 객체입니다(하위 폴더 포함). 되살리면 삭제 직전 버전이 다시 현재 버전이 됩니다.')}
        </Text>
        {error && <Alert color="red">{error}</Alert>}
        {!list && !error && (
          <Group gap="xs">
            <Loader size="sm" />
            <Text size="sm" c="dimmed">
              {t('삭제된 항목을 찾는 중…')}
            </Text>
          </Group>
        )}
        {list?.truncated && (
          <Alert color="yellow">
            {t('버전이 너무 많아 일부만 확인했습니다. 더 아래 폴더에서 다시 열면 나머지를 볼 수 있습니다.')}
          </Alert>
        )}
        {list && (list.items ?? []).length === 0 && <Alert color="gray">{t('삭제된 항목이 없습니다.')}</Alert>}

        {list && (list.items ?? []).length > 0 && (
          <>
            <TextInput
              size="xs"
              leftSection={<IconSearch size={14} />}
              placeholder={t('이름으로 찾기')}
              value={filter}
              onChange={(e) => setFilter(e.currentTarget.value)}
            />
            <ScrollArea.Autosize mah={380}>
              <Table striped highlightOnHover stickyHeader verticalSpacing={5} layout="fixed">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th w={36}>
                      <Checkbox size="xs" checked={allChecked} indeterminate={!allChecked && checked.size > 0} onChange={toggleAll} aria-label={t('모두 선택')} />
                    </Table.Th>
                    <Table.Th>{t('이름')}</Table.Th>
                    <Table.Th w={170}>{t('삭제일')}</Table.Th>
                    <Table.Th w={100} ta="right">
                      {t('크기')}
                    </Table.Th>
                    <Table.Th w={70} ta="right">
                      {t('버전')}
                    </Table.Th>
                    <Table.Th w={40} />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {items.map((d) => (
                    <Table.Tr key={d.key} onClick={() => toggle(d.key)} style={{ cursor: 'pointer' }}>
                      <Table.Td>
                        <Checkbox size="xs" checked={checked.has(d.key)} onChange={() => toggle(d.key)} onClick={(e) => e.stopPropagation()} aria-label={d.key} />
                      </Table.Td>
                      <Table.Td>
                        <Text size="sm" truncate title={d.key}>
                          {rel(d.key)}
                        </Text>
                      </Table.Td>
                      <Table.Td>{formatDate(d.deletedAt)}</Table.Td>
                      <Table.Td ta="right">{d.versions > 0 ? formatBytes(d.size) : '-'}</Table.Td>
                      <Table.Td ta="right">{formatCount(d.versions)}</Table.Td>
                      <Table.Td>
                        <Tooltip label={t('버전 기록')} openDelay={300}>
                          <ActionIcon
                            variant="subtle"
                            color="gray"
                            aria-label={t('버전 기록')}
                            onClick={(e) => {
                              e.stopPropagation();
                              onShowVersions(d.key);
                            }}
                          >
                            <IconHistory size={16} />
                          </ActionIcon>
                        </Tooltip>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </ScrollArea.Autosize>
          </>
        )}

        <Group justify="space-between">
          <Text size="sm" c="dimmed">
            {list
              ? filter
                ? t('{total}개 중 {count}개 표시', {
                    total: formatCount((list.items ?? []).length),
                    count: formatCount(items.length),
                  })
                : t('{count}개', { count: formatCount((list.items ?? []).length) })
              : ''}
          </Text>
          <Group gap="xs">
            <Button variant="subtle" onClick={onClose}>
              {t('닫기')}
            </Button>
            <Button leftSection={<IconRestore size={16} />} disabled={checked.size === 0} loading={restoring} onClick={restore}>
              {checked.size > 0 ? t('{count}개 되살리기', { count: formatCount(checked.size) }) : t('되살리기')}
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}

// ---- 폴더의 모든 버전 영구 삭제 ----

interface PurgeProps {
  /** prefix는 "/"로 끝나는 폴더 */
  target: PrefixRef | null;
  onClose: () => void;
  /** 작업을 시작했을 때 (전송 패널을 연다) */
  onStarted: () => void;
}

/**
 * 폴더 아래(하위 폴더 포함)의 모든 버전과 삭제 표시를 영구 삭제한다.
 * 되돌릴 수 없고 개수가 많을 수 있으므로 폴더 이름을 직접 입력해야 시작하고, 전송 패널의 작업으로 돌린다.
 */
export function PurgeVersionsModal({ target, onClose, onStarted }: PurgeProps) {
  const [typed, setTyped] = useState('');
  const [starting, setStarting] = useState(false);
  useEffect(() => setTyped(''), [target]);
  if (!target) return null;

  const name = baseName(target.prefix.replace(/\/$/, ''));
  const ok = typed.trim() === name;

  const start = async () => {
    setStarting(true);
    try {
      await TransferService.StartPurgeVersions({ profileId: target.profileId, bucket: target.bucket, prefix: target.prefix });
      onStarted();
      onClose();
    } catch (err) {
      notifications.show({ color: 'red', title: t('작업 실패'), message: errorMessage(err), autoClose: 8000 });
    } finally {
      setStarting(false);
    }
  };

  return (
    <Modal
      opened
      onClose={onClose}
      title={
        <Group gap={6}>
          <IconTrashX size={18} />
          <Text fw={600}>{t('모든 버전 영구 삭제')}</Text>
        </Group>
      }
    >
      <Stack gap="sm">
        <Alert color="red">
          {t('"{path}" 폴더 아래(하위 폴더 포함)의 모든 버전과 삭제 표시를 영구 삭제합니다. 현재 버전도 지워지며 되돌릴 수 없습니다.', {
            path: target.prefix,
          })}
        </Alert>
        <TextInput
          label={t('확인을 위해 폴더 이름 "{name}"을(를) 입력하세요', { name })}
          placeholder={name}
          value={typed}
          onChange={(e) => setTyped(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && ok && !starting) void start();
          }}
          data-autofocus
        />
        <Text size="xs" c="dimmed">
          {t('전송 패널에서 진행 상황을 보고 취소할 수 있습니다. 이미 지운 버전은 취소해도 돌아오지 않습니다.')}
        </Text>
        <Group justify="flex-end" gap="xs">
          <Button variant="subtle" onClick={onClose}>
            {t('취소')}
          </Button>
          <Button color="red" leftSection={<IconTrashX size={16} />} disabled={!ok} loading={starting} onClick={start}>
            {t('영구 삭제')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
