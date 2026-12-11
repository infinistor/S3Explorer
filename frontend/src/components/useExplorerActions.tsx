import { useState, type ReactNode } from 'react';
import { List, Text } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import {
  IconBucket,
  IconClipboard,
  IconCopy,
  IconDownload,
  IconEdit,
  IconEye,
  IconFileInfo,
  IconFolderOpen,
  IconFolderPlus,
  IconHistory,
  IconInfoCircle,
  IconLink,
  IconSquarePlus,
  IconRefresh,
  IconRestore,
  IconStack2,
  IconTag,
  IconTrash,
  IconTrashX,
  IconTransfer,
  IconUpload,
} from '@tabler/icons-react';
import type { ContextMenuContent } from 'mantine-contextmenu';

import { Conflict, ObjectService, TransferService, type Entry } from '../api';
import { errorMessage } from '../lib/errors';
import { formatCount, formatDate } from '../lib/format';
import { deletesVersions, entryId, isVersionRow, shortVersionId } from '../lib/versions';
import { useAppStore, type Location } from '../stores/app';
import { useTransfers } from '../stores/transfers';
import { CopyMoveModal, type CopyMoveTarget } from './dialogs/CopyMoveModal';
import { NameModal, validateBucketName, validateObjectName, type NamePrompt } from './dialogs/NameModal';
import { MetadataModal, PresignModal, TagsModal, type ObjectRef } from './dialogs/ObjectDialogs';
import { StorageClassModal, type StorageClassTarget } from './dialogs/StorageClassModal';
import { DeletedModal, PurgeVersionsModal, VersionsModal, type PrefixRef } from './dialogs/VersionDialogs';
import { PreviewModal } from './preview/PreviewPane';
import { t } from '../i18n';

interface Params {
  location: Location;
  entries: Entry[];
  selected: Set<string>;
  /** 선택된 항목 (Explorer가 한 번 계산해 넘긴다) */
  selectedEntries: Entry[];
  open: (e: Entry) => void;
  showProperties: (e: Entry) => void;
  showBucketInfo: (bucket: string) => void;
  /** versionId를 주면 객체 하나의 해당 버전을 내려받는다 */
  startDownload: (keys: string[], versionId?: string) => void;
  pickUpload: (folders: boolean) => void;
  /** 버전 표시 중인지 (폴더 삭제를 막는다) */
  versionMode: boolean;
}

const MAX_LISTED = 8;
const ICON = 14;

/** 탐색 화면의 객체·버킷 작업(우클릭 메뉴, 도구 모음, 대화상자)을 모은다. */
export function useExplorerActions({
  location,
  entries,
  selected,
  selectedEntries,
  open,
  showProperties,
  showBucketInfo,
  startDownload,
  pickUpload,
  versionMode,
}: Params) {
  const reload = useAppStore((s) => s.reload);
  const bumpBuckets = useAppStore((s) => s.bumpBuckets);
  const newTab = useAppStore((s) => s.newTab);
  const setPanelOpen = useTransfers((s) => s.setPanelOpen);

  const [namePrompt, setNamePrompt] = useState<NamePrompt | null>(null);
  const [copyMove, setCopyMove] = useState<CopyMoveTarget | null>(null);
  const [metaTarget, setMetaTarget] = useState<ObjectRef | null>(null);
  const [tagsTarget, setTagsTarget] = useState<ObjectRef | null>(null);
  const [presignTarget, setPresignTarget] = useState<ObjectRef | null>(null);
  const [versionsTarget, setVersionsTarget] = useState<ObjectRef | null>(null);
  const [deletedTarget, setDeletedTarget] = useState<PrefixRef | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<PrefixRef | null>(null);
  const [classTarget, setClassTarget] = useState<StorageClassTarget | null>(null);
  const [previewTarget, setPreviewTarget] = useState<ObjectRef | null>(null);
  // 메타데이터·태그를 저장하면 올려서 열린 객체 정보를 다시 조회하게 한다.
  const [infoVersion, setInfoVersion] = useState(0);
  const bumpInfo = () => setInfoVersion((v) => v + 1);

  const isBucketList = !location.bucket;
  const ref = (e: Entry): ObjectRef => ({ profileId: location.profileId, bucket: location.bucket, key: e.key });
  // 버전 표시 중에는 이전 버전·삭제 표시 줄을 빼고 본다 (삭제된 객체의 이름은 다시 쓸 수 있다)
  const exists = (name: string, folder: boolean) =>
    entries.some((e) => e.name === name && e.isFolder === folder && !isVersionRow(e));

  // ---- 버킷 ----
  const createBucket = () =>
    setNamePrompt({
      title: t('버킷 만들기'),
      label: t('버킷 이름'),
      description: t('영문 소문자·숫자·하이픈(-)·마침표(.), 3~63자. AWS S3에서는 전 세계에서 고유해야 합니다.'),
      placeholder: 'my-bucket',
      confirmLabel: t('만들기'),
      validate: validateBucketName,
      onSubmit: async (name) => {
        await ObjectService.CreateBucket(location.profileId, name, '');
        notifications.show({ color: 'green', message: t('버킷 "{name}"을(를) 만들었습니다', { name }) });
        bumpBuckets();
      },
    });

  const deleteBucket = (name: string) =>
    modals.openConfirmModal({
      title: t('버킷 삭제'),
      children: (
        <Text size="sm">
          {t('버킷 "{name}"을(를) 삭제합니다. 비어 있는 버킷만 삭제할 수 있습니다. 되돌릴 수 없습니다.', { name })}
        </Text>
      ),
      labels: { confirm: t('삭제'), cancel: t('취소') },
      confirmProps: { color: 'red' },
      onConfirm: async () => {
        try {
          await ObjectService.DeleteBucket(location.profileId, name);
          notifications.show({ color: 'green', message: t('버킷 "{name}"을(를) 삭제했습니다', { name }) });
          bumpBuckets();
        } catch (err) {
          notifications.show({ color: 'red', title: t('버킷 삭제 실패'), message: errorMessage(err), autoClose: 8000 });
        }
      },
    });

  // ---- 객체 ----
  const newFolder = () =>
    setNamePrompt({
      title: t('새 폴더'),
      label: t('폴더 이름'),
      placeholder: t('새 폴더'),
      confirmLabel: t('만들기'),
      validate: (v) => validateObjectName(v) ?? (exists(v, true) ? t('같은 이름의 폴더가 이미 있습니다') : null),
      onSubmit: async (name) => {
        await ObjectService.CreateFolder(location.profileId, location.bucket, location.prefix, name);
        reload();
      },
    });

  const rename = (e: Entry) =>
    setNamePrompt({
      title: e.isFolder ? t('폴더 이름 바꾸기') : t('이름 바꾸기'),
      label: t('새 이름'),
      initial: e.name,
      description: e.isFolder ? t('폴더 안의 모든 객체를 새 이름으로 복사한 뒤 원본을 삭제합니다.') : undefined,
      confirmLabel: t('바꾸기'),
      validate: (v) =>
        validateObjectName(v) ?? (v === e.name ? t('이전 이름과 같습니다') : exists(v, e.isFolder) ? t('같은 이름이 이미 있습니다') : null),
      onSubmit: async (name) => {
        const dst = location.prefix + name + (e.isFolder ? '/' : '');
        await TransferService.StartCopy({
          profileId: location.profileId,
          srcBucket: location.bucket,
          srcBase: e.key,
          keys: [e.key],
          dstBucket: location.bucket,
          dstPrefix: dst,
          move: true,
          conflict: Conflict.ConflictSkip, // 그 사이에 같은 이름이 생겼다면 덮어쓰지 않는다
        });
        if (e.isFolder) setPanelOpen(true);
      },
    });

  const confirmDelete = (targets: Entry[]) => {
    if (targets.length === 0) return;
    const folders = targets.filter((x) => x.isFolder).length;
    modals.openConfirmModal({
      title: t('삭제'),
      children: (
        <>
          <Text size="sm" mb="xs">
            {folders > 0
              ? t('{count}개 항목을 삭제합니다. 폴더는 안의 모든 객체가 함께 삭제됩니다. 되돌릴 수 없습니다.', {
                  count: formatCount(targets.length),
                })
              : t('{count}개 항목을 삭제합니다. 되돌릴 수 없습니다.', { count: formatCount(targets.length) })}
          </Text>
          <List size="sm" spacing={2}>
            {targets.slice(0, MAX_LISTED).map((x) => (
              <List.Item key={x.key}>
                {x.name}
                {x.isFolder ? '/' : ''}
              </List.Item>
            ))}
          </List>
          {targets.length > MAX_LISTED && (
            <Text size="sm" c="dimmed">
              {t('외 {count}개', { count: formatCount(targets.length - MAX_LISTED) })}
            </Text>
          )}
          <Text size="xs" c="dimmed" mt="xs">
            {t('버전 관리가 켜진 버킷에서는 삭제 표시가 추가되고 이전 버전은 남습니다.')}
          </Text>
        </>
      ),
      labels: { confirm: t('삭제'), cancel: t('취소') },
      confirmProps: { color: 'red' },
      onConfirm: async () => {
        try {
          await TransferService.StartDelete({ profileId: location.profileId, bucket: location.bucket, keys: targets.map((x) => x.key) });
          if (folders > 0 || targets.length > 20) setPanelOpen(true);
        } catch (err) {
          notifications.show({ color: 'red', title: t('삭제를 시작하지 못했습니다'), message: errorMessage(err) });
        }
      },
    });
  };

  const copyOrMove = (move: boolean, targets: Entry[]) =>
    targets.length > 0 &&
    setCopyMove({ move, profileId: location.profileId, bucket: location.bucket, prefix: location.prefix, keys: targets.map((x) => x.key) });

  const changeStorageClass = (targets: Entry[]) => {
    if (targets.length === 0) return;
    const single = targets.length === 1 && !targets[0].isFolder ? targets[0] : null;
    setClassTarget({
      profileId: location.profileId,
      bucket: location.bucket,
      keys: targets.map((x) => x.key),
      current: single ? single.storageClass || 'STANDARD' : undefined,
    });
  };

  // ---- 버전 ----
  const openVersions = (key: string) => setVersionsTarget({ profileId: location.profileId, bucket: location.bucket, key });
  const openDeleted = (prefix: string) => setDeletedTarget({ profileId: location.profileId, bucket: location.bucket, prefix });
  // 복원·되살리기 등으로 현재 버전이 바뀌면 목록과 상세 정보를 새로 고치고, 열려 있는 삭제된 항목 목록도 다시 조회한다
  const versionsChanged = () => {
    reload();
    bumpInfo();
    setDeletedTarget((d) => (d ? { ...d } : d));
  };

  // ---- 버전 표시 목록의 버전 줄 ----
  const runVersionOp = async (fn: () => Promise<void>, done: string) => {
    try {
      await fn();
      notifications.show({ color: 'green', message: done });
      versionsChanged();
    } catch (err) {
      notifications.show({ color: 'red', title: t('작업 실패'), message: errorMessage(err), autoClose: 8000 });
    }
  };

  const restoreVersion = (v: Entry) =>
    runVersionOp(
      () => ObjectService.RestoreVersion(location.profileId, location.bucket, v.key, v.versionId ?? '', v.size),
      t('{date} 버전을 현재 버전으로 복원했습니다', { date: formatDate(v.lastModified) }),
    );

  const undelete = (v: Entry) =>
    runVersionOp(
      () => ObjectService.Undelete(location.profileId, location.bucket, [v.key]),
      t('"{name}"을(를) 되살렸습니다', { name: v.name }),
    );

  /** 선택한 버전·삭제 표시를 영구 삭제한다. 폴더 줄은 뺀다. */
  const confirmDeleteVersions = (targets: Entry[]) => {
    const items = targets.filter((x) => !x.isFolder && x.versionId);
    if (items.length === 0) return;
    const one = items.length === 1 ? items[0] : null;
    const latestObject = items.some((x) => x.isLatest && !x.deleteMarker);
    modals.openConfirmModal({
      title: one?.deleteMarker ? t('삭제 표시 제거') : t('버전 영구 삭제'),
      children: (
        <>
          <Text size="sm" mb="xs">
            {one?.deleteMarker
              ? t('이 삭제 표시를 지웁니다.')
              : t('{count}개 버전을 영구 삭제합니다. 되돌릴 수 없습니다.', { count: formatCount(items.length) })}
          </Text>
          <List size="sm" spacing={2}>
            {items.slice(0, MAX_LISTED).map((x) => (
              <List.Item key={entryId(x)}>
                {x.name} · <Text span ff="monospace" size="xs">{shortVersionId(x.versionId ?? '')}</Text>
                {x.deleteMarker && ' ' + t('(삭제 표시)')}
              </List.Item>
            ))}
          </List>
          {items.length > MAX_LISTED && (
            <Text size="sm" c="dimmed">
              {t('외 {count}개', { count: formatCount(items.length - MAX_LISTED) })}
            </Text>
          )}
          {latestObject && (
            <Text size="xs" c="dimmed" mt="xs">
              {t('현재 버전을 지우면 바로 이전 버전이 현재 버전이 됩니다.')}
            </Text>
          )}
        </>
      ),
      labels: { confirm: t('삭제'), cancel: t('취소') },
      confirmProps: { color: 'red' },
      onConfirm: () =>
        runVersionOp(
          () =>
            ObjectService.DeleteVersions(
              location.profileId,
              location.bucket,
              items.map((x) => ({ key: x.key, versionId: x.versionId ?? '' })),
            ),
          one?.deleteMarker
            ? t('삭제 표시를 지웠습니다')
            : t('버전 {count}개를 영구 삭제했습니다', { count: formatCount(items.length) }),
        ),
    });
  };

  // 버전 표시 중에는 폴더를 지울 수 없다. 파일처럼 버전을 지우려면 폴더 안의 모든 버전을 영구 삭제해야 하는데,
  // 되돌릴 수 없고 개수도 많을 수 있어 막는다. 폴더 삭제(삭제 표시 추가)는 버전 표시를 끄고 한다.
  const folderDeleteBlocked = (targets: Entry[]) => versionMode && targets.some((x) => x.isFolder);

  /** 삭제(Del·도구 모음·우클릭): 버전 표시 중의 파일 줄은 그 버전을 영구 삭제, 아니면 보통 삭제(삭제 표시 추가) */
  const deleteSelection = (targets: Entry[]) => {
    if (targets.length === 0) return;
    if (folderDeleteBlocked(targets)) {
      notifications.show({ color: 'yellow', message: t('버전 표시 중에는 폴더를 삭제할 수 없습니다. 버전 표시를 끄고 삭제하세요.') });
      return;
    }
    if (deletesVersions(targets)) confirmDeleteVersions(targets);
    else confirmDelete(targets);
  };

  const copyVersionId = async (v: Entry) => {
    try {
      await navigator.clipboard.writeText(v.versionId ?? '');
      notifications.show({ message: t('버전 ID를 복사했습니다') });
    } catch (err) {
      notifications.show({ color: 'red', message: errorMessage(err) });
    }
  };

  const versionMenu = (targets: Entry[]): ContextMenuContent => {
    if (targets.length > 1) {
      const n = targets.filter((x) => !x.isFolder && x.versionId).length;
      return [
        {
          key: 'delete',
          icon: <IconTrash size={ICON} />,
          title: t('선택한 버전 영구 삭제 ({count}개)…', { count: formatCount(n) }),
          color: 'red',
          disabled: folderDeleteBlocked(targets),
          onClick: () => deleteSelection(targets),
        },
      ];
    }
    const v = targets[0];
    const items: ContextMenuContent = [];
    if (!v.deleteMarker) {
      items.push({
        key: 'download',
        icon: <IconDownload size={ICON} />,
        title: t('이 버전 다운로드…'),
        onClick: () => startDownload([v.key], v.versionId),
      });
      items.push({ key: 'restore', icon: <IconRestore size={ICON} />, title: t('이 버전으로 복원'), onClick: () => restoreVersion(v) });
    } else if (v.isLatest) {
      items.push({ key: 'undelete', icon: <IconRestore size={ICON} />, title: t('되살리기'), onClick: () => undelete(v) });
    }
    if (items.length > 0) items.push({ key: 'd1' });
    items.push({ key: 'versions', icon: <IconHistory size={ICON} />, title: t('버전 기록…'), onClick: () => openVersions(v.key) });
    items.push({ key: 'vid', icon: <IconClipboard size={ICON} />, title: t('버전 ID 복사'), onClick: () => copyVersionId(v) });
    items.push({ key: 'd2' });
    items.push({
      key: 'delete',
      icon: <IconTrash size={ICON} />,
      title: v.deleteMarker ? t('삭제 표시 제거…') : t('이 버전 영구 삭제…'),
      color: 'red',
      onClick: () => confirmDeleteVersions([v]),
    });
    return items;
  };

  const copyUri = async (targets: Entry[]) => {
    const text = targets.map((x) => `s3://${location.bucket}/${x.key}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      notifications.show({ message: t('S3 URI {count}개를 복사했습니다', { count: formatCount(targets.length) }) });
    } catch (err) {
      notifications.show({ color: 'red', message: errorMessage(err) });
    }
  };

  // ---- 우클릭 메뉴 ----
  const menuFor = (e: Entry | null): ContextMenuContent => {
    if (isBucketList) {
      if (!e) return [{ key: 'create', icon: <IconBucket size={ICON} />, title: t('버킷 만들기…'), onClick: createBucket }];
      return [
        { key: 'open', icon: <IconFolderOpen size={ICON} />, title: t('열기'), onClick: () => open(e) },
        {
          key: 'newtab',
          icon: <IconSquarePlus size={ICON} />,
          title: t('새 탭에서 열기'),
          onClick: () => newTab({ profileId: location.profileId, bucket: e.name, prefix: '' }),
        },
        { key: 'info', icon: <IconInfoCircle size={ICON} />, title: t('버킷 정보'), onClick: () => showBucketInfo(e.name) },
        { key: 'd1' },
        { key: 'delete', icon: <IconTrash size={ICON} />, title: t('버킷 삭제…'), color: 'red', onClick: () => deleteBucket(e.name) },
      ];
    }
    if (!e) {
      return [
        { key: 'folder', icon: <IconFolderPlus size={ICON} />, title: t('새 폴더…'), onClick: newFolder },
        { key: 'upf', icon: <IconUpload size={ICON} />, title: t('파일 업로드…'), onClick: () => pickUpload(false) },
        { key: 'upd', icon: <IconUpload size={ICON} />, title: t('폴더 업로드…'), onClick: () => pickUpload(true) },
        { key: 'd1' },
        { key: 'refresh', icon: <IconRefresh size={ICON} />, title: t('새로고침'), onClick: reload },
        { key: 'deleted', icon: <IconRestore size={ICON} />, title: t('삭제된 항목…'), onClick: () => openDeleted(location.prefix) },
        { key: 'd2' },
        { key: 'info', icon: <IconInfoCircle size={ICON} />, title: t('버킷 정보'), onClick: () => showBucketInfo(location.bucket) },
      ];
    }
    // 우클릭 시 선택에 포함되도록 ObjectTable이 처리하므로, 대상은 현재 선택 전체
    const targets = selected.has(entryId(e)) && selectedEntries.length > 0 ? selectedEntries : [e];
    if (targets.some(isVersionRow)) return versionMenu(targets);
    const single = targets.length === 1 ? targets[0] : null;
    const items: ContextMenuContent = [];
    if (single?.isFolder) items.push({ key: 'open', icon: <IconFolderOpen size={ICON} />, title: t('열기'), onClick: () => open(single) });
    if (single?.isFolder)
      items.push({
        key: 'newtab',
        icon: <IconSquarePlus size={ICON} />,
        title: t('새 탭에서 열기'),
        onClick: () => newTab({ profileId: location.profileId, bucket: location.bucket, prefix: single.key }),
      });
    if (single?.isFolder) items.push({ key: 'deleted', icon: <IconRestore size={ICON} />, title: t('삭제된 항목…'), onClick: () => openDeleted(single.key) });
    // 버전 표시에서는 폴더 삭제를 막는 대신, 폴더 안의 모든 버전을 지우는 메뉴를 따로 둔다 (이름 입력 확인)
    if (single?.isFolder && versionMode)
      items.push({
        key: 'purge',
        icon: <IconTrashX size={ICON} />,
        title: t('모든 버전 영구 삭제…'),
        color: 'red',
        onClick: () => setPurgeTarget({ profileId: location.profileId, bucket: location.bucket, prefix: single.key }),
      });
    items.push({
      key: 'download',
      icon: <IconDownload size={ICON} />,
      title: targets.length > 1 ? t('다운로드 ({count}개)…', { count: formatCount(targets.length) }) : t('다운로드…'),
      onClick: () => startDownload(targets.map((x) => x.key)),
    });
    items.push({ key: 'd1' });
    if (single) items.push({ key: 'rename', icon: <IconEdit size={ICON} />, title: t('이름 바꾸기… (F2)'), onClick: () => rename(single) });
    items.push({ key: 'copy', icon: <IconCopy size={ICON} />, title: t('복사…'), onClick: () => copyOrMove(false, targets) });
    items.push({ key: 'move', icon: <IconTransfer size={ICON} />, title: t('이동…'), onClick: () => copyOrMove(true, targets) });
    items.push({ key: 'class', icon: <IconStack2 size={ICON} />, title: t('스토리지 클래스 변경…'), onClick: () => changeStorageClass(targets) });
    items.push({
      key: 'delete',
      icon: <IconTrash size={ICON} />,
      title: !deletesVersions(targets)
        ? t('삭제… (Del)')
        : single
          ? t('이 버전 영구 삭제…')
          : t('선택한 버전 영구 삭제 ({count}개)…', { count: formatCount(targets.filter((x) => !x.isFolder).length) }),
      color: 'red',
      disabled: folderDeleteBlocked(targets),
      onClick: () => deleteSelection(targets),
    });
    if (single && !single.isFolder) {
      items.push({ key: 'd2' });
      items.push({ key: 'preview', icon: <IconEye size={ICON} />, title: t('미리보기 (Space)'), onClick: () => setPreviewTarget(ref(single)) });
      items.push({ key: 'presign', icon: <IconLink size={ICON} />, title: t('공유 URL 만들기…'), onClick: () => setPresignTarget(ref(single)) });
      items.push({ key: 'meta', icon: <IconEdit size={ICON} />, title: t('메타데이터 편집…'), onClick: () => setMetaTarget(ref(single)) });
      items.push({ key: 'tags', icon: <IconTag size={ICON} />, title: t('태그 편집…'), onClick: () => setTagsTarget(ref(single)) });
      items.push({ key: 'versions', icon: <IconHistory size={ICON} />, title: t('버전 기록…'), onClick: () => openVersions(single.key) });
      items.push({ key: 'props', icon: <IconFileInfo size={ICON} />, title: t('객체 정보'), onClick: () => showProperties(single) });
    }
    items.push({ key: 'd3' });
    items.push({ key: 'uri', icon: <IconClipboard size={ICON} />, title: t('S3 URI 복사'), onClick: () => copyUri(targets) });
    return items;
  };

  const modalsJsx: ReactNode = (
    <>
      <NameModal prompt={namePrompt} onClose={() => setNamePrompt(null)} />
      <CopyMoveModal target={copyMove} onClose={() => setCopyMove(null)} />
      <MetadataModal target={metaTarget} onClose={() => setMetaTarget(null)} onSaved={bumpInfo} />
      <TagsModal target={tagsTarget} onClose={() => setTagsTarget(null)} onSaved={bumpInfo} />
      <PresignModal target={presignTarget} onClose={() => setPresignTarget(null)} />
      <StorageClassModal target={classTarget} onClose={() => setClassTarget(null)} />
      <PreviewModal target={previewTarget} onClose={() => setPreviewTarget(null)} />
      <DeletedModal
        target={deletedTarget}
        onClose={() => setDeletedTarget(null)}
        onChanged={versionsChanged}
        onShowVersions={openVersions}
      />
      <PurgeVersionsModal target={purgeTarget} onClose={() => setPurgeTarget(null)} onStarted={() => setPanelOpen(true)} />
      <VersionsModal
        target={versionsTarget}
        onClose={() => setVersionsTarget(null)}
        onDownload={(key, versionId) => startDownload([key], versionId)}
        onChanged={versionsChanged}
      />
    </>
  );

  return {
    menuFor,
    folderDeleteBlocked,
    modals: modalsJsx,
    createBucket,
    deleteBucket,
    infoVersion,
    newFolder,
    rename,
    confirmDelete,
    deleteSelection,
    copyOrMove,
    openMetadata: (e: Entry) => setMetaTarget(ref(e)),
    openTags: (e: Entry) => setTagsTarget(ref(e)),
    openPresign: (e: Entry) => setPresignTarget(ref(e)),
    openPreview: (e: Entry) => setPreviewTarget(ref(e)),
    openVersions,
    openDeleted,
    changeStorageClass,
  };
}
