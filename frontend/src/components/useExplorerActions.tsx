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
  IconTransfer,
  IconUpload,
} from '@tabler/icons-react';
import type { ContextMenuContent } from 'mantine-contextmenu';

import { Conflict, ObjectService, TransferService, type Entry } from '../api';
import { errorMessage } from '../lib/errors';
import { formatCount } from '../lib/format';
import { useAppStore, type Location } from '../stores/app';
import { useTransfers } from '../stores/transfers';
import { CopyMoveModal, type CopyMoveTarget } from './dialogs/CopyMoveModal';
import { NameModal, validateBucketName, validateObjectName, type NamePrompt } from './dialogs/NameModal';
import { MetadataModal, PresignModal, TagsModal, type ObjectRef } from './dialogs/ObjectDialogs';
import { StorageClassModal, type StorageClassTarget } from './dialogs/StorageClassModal';
import { DeletedModal, VersionsModal, type PrefixRef } from './dialogs/VersionDialogs';
import { PreviewModal } from './preview/PreviewPane';

interface Params {
  location: Location;
  entries: Entry[];
  selected: Set<string>;
  open: (e: Entry) => void;
  showProperties: (e: Entry) => void;
  showBucketInfo: (bucket: string) => void;
  /** versionId를 주면 객체 하나의 해당 버전을 내려받는다 */
  startDownload: (keys: string[], versionId?: string) => void;
  pickUpload: (folders: boolean) => void;
}

const MAX_LISTED = 8;
const ICON = 14;

/** 탐색 화면의 객체·버킷 작업(우클릭 메뉴, 도구 모음, 대화상자)을 모은다. */
export function useExplorerActions({
  location,
  entries,
  selected,
  open,
  showProperties,
  showBucketInfo,
  startDownload,
  pickUpload,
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
  const [classTarget, setClassTarget] = useState<StorageClassTarget | null>(null);
  const [previewTarget, setPreviewTarget] = useState<ObjectRef | null>(null);
  // 메타데이터·태그를 저장하면 올려서 열린 객체 정보를 다시 조회하게 한다.
  const [infoVersion, setInfoVersion] = useState(0);
  const bumpInfo = () => setInfoVersion((v) => v + 1);

  const isBucketList = !location.bucket;
  const selectedEntries = entries.filter((e) => selected.has(e.key));
  const ref = (e: Entry): ObjectRef => ({ profileId: location.profileId, bucket: location.bucket, key: e.key });
  const exists = (name: string, folder: boolean) =>
    entries.some((e) => e.name === name && e.isFolder === folder);

  // ---- 버킷 ----
  const createBucket = () =>
    setNamePrompt({
      title: '버킷 만들기',
      label: '버킷 이름',
      description: '영문 소문자·숫자·하이픈(-)·마침표(.), 3~63자. AWS S3에서는 전 세계에서 고유해야 합니다.',
      placeholder: 'my-bucket',
      confirmLabel: '만들기',
      validate: validateBucketName,
      onSubmit: async (name) => {
        await ObjectService.CreateBucket(location.profileId, name, '');
        notifications.show({ color: 'green', message: `버킷 "${name}"을(를) 만들었습니다` });
        bumpBuckets();
      },
    });

  const deleteBucket = (name: string) =>
    modals.openConfirmModal({
      title: '버킷 삭제',
      children: (
        <Text size="sm">
          버킷 "{name}"을(를) 삭제합니다. 비어 있는 버킷만 삭제할 수 있습니다. 되돌릴 수 없습니다.
        </Text>
      ),
      labels: { confirm: '삭제', cancel: '취소' },
      confirmProps: { color: 'red' },
      onConfirm: async () => {
        try {
          await ObjectService.DeleteBucket(location.profileId, name);
          notifications.show({ color: 'green', message: `버킷 "${name}"을(를) 삭제했습니다` });
          bumpBuckets();
        } catch (err) {
          notifications.show({ color: 'red', title: '버킷 삭제 실패', message: errorMessage(err), autoClose: 8000 });
        }
      },
    });

  // ---- 객체 ----
  const newFolder = () =>
    setNamePrompt({
      title: '새 폴더',
      label: '폴더 이름',
      placeholder: '새 폴더',
      confirmLabel: '만들기',
      validate: (v) => validateObjectName(v) ?? (exists(v, true) ? '같은 이름의 폴더가 이미 있습니다' : null),
      onSubmit: async (name) => {
        await ObjectService.CreateFolder(location.profileId, location.bucket, location.prefix, name);
        reload();
      },
    });

  const rename = (e: Entry) =>
    setNamePrompt({
      title: e.isFolder ? '폴더 이름 바꾸기' : '이름 바꾸기',
      label: '새 이름',
      initial: e.name,
      description: e.isFolder ? '폴더 안의 모든 객체를 새 이름으로 복사한 뒤 원본을 삭제합니다.' : undefined,
      confirmLabel: '바꾸기',
      validate: (v) =>
        validateObjectName(v) ?? (v === e.name ? '이전 이름과 같습니다' : exists(v, e.isFolder) ? '같은 이름이 이미 있습니다' : null),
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
    const folders = targets.filter((t) => t.isFolder).length;
    modals.openConfirmModal({
      title: '삭제',
      children: (
        <>
          <Text size="sm" mb="xs">
            {formatCount(targets.length)}개 항목을 삭제합니다.
            {folders > 0 && ' 폴더는 안의 모든 객체가 함께 삭제됩니다.'} 되돌릴 수 없습니다.
          </Text>
          <List size="sm" spacing={2}>
            {targets.slice(0, MAX_LISTED).map((t) => (
              <List.Item key={t.key}>
                {t.name}
                {t.isFolder ? '/' : ''}
              </List.Item>
            ))}
          </List>
          {targets.length > MAX_LISTED && (
            <Text size="sm" c="dimmed">
              외 {formatCount(targets.length - MAX_LISTED)}개
            </Text>
          )}
          <Text size="xs" c="dimmed" mt="xs">
            버전 관리가 켜진 버킷에서는 삭제 표시가 추가되고 이전 버전은 남습니다.
          </Text>
        </>
      ),
      labels: { confirm: '삭제', cancel: '취소' },
      confirmProps: { color: 'red' },
      onConfirm: async () => {
        try {
          await TransferService.StartDelete({ profileId: location.profileId, bucket: location.bucket, keys: targets.map((t) => t.key) });
          if (folders > 0 || targets.length > 20) setPanelOpen(true);
        } catch (err) {
          notifications.show({ color: 'red', title: '삭제를 시작하지 못했습니다', message: errorMessage(err) });
        }
      },
    });
  };

  const copyOrMove = (move: boolean, targets: Entry[]) =>
    targets.length > 0 &&
    setCopyMove({ move, profileId: location.profileId, bucket: location.bucket, prefix: location.prefix, keys: targets.map((t) => t.key) });

  const changeStorageClass = (targets: Entry[]) => {
    if (targets.length === 0) return;
    const single = targets.length === 1 && !targets[0].isFolder ? targets[0] : null;
    setClassTarget({
      profileId: location.profileId,
      bucket: location.bucket,
      keys: targets.map((t) => t.key),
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
    setDeletedTarget((t) => (t ? { ...t } : t));
  };

  const copyUri = async (targets: Entry[]) => {
    const text = targets.map((t) => `s3://${location.bucket}/${t.key}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      notifications.show({ message: `S3 URI ${targets.length}개를 복사했습니다` });
    } catch (err) {
      notifications.show({ color: 'red', message: errorMessage(err) });
    }
  };

  // ---- 우클릭 메뉴 ----
  const menuFor = (e: Entry | null): ContextMenuContent => {
    if (isBucketList) {
      if (!e) return [{ key: 'create', icon: <IconBucket size={ICON} />, title: '버킷 만들기…', onClick: createBucket }];
      return [
        { key: 'open', icon: <IconFolderOpen size={ICON} />, title: '열기', onClick: () => open(e) },
        {
          key: 'newtab',
          icon: <IconSquarePlus size={ICON} />,
          title: '새 탭에서 열기',
          onClick: () => newTab({ profileId: location.profileId, bucket: e.name, prefix: '' }),
        },
        { key: 'info', icon: <IconInfoCircle size={ICON} />, title: '버킷 정보', onClick: () => showBucketInfo(e.name) },
        { key: 'd1' },
        { key: 'delete', icon: <IconTrash size={ICON} />, title: '버킷 삭제…', color: 'red', onClick: () => deleteBucket(e.name) },
      ];
    }
    if (!e) {
      return [
        { key: 'folder', icon: <IconFolderPlus size={ICON} />, title: '새 폴더…', onClick: newFolder },
        { key: 'upf', icon: <IconUpload size={ICON} />, title: '파일 업로드…', onClick: () => pickUpload(false) },
        { key: 'upd', icon: <IconUpload size={ICON} />, title: '폴더 업로드…', onClick: () => pickUpload(true) },
        { key: 'd1' },
        { key: 'refresh', icon: <IconRefresh size={ICON} />, title: '새로고침', onClick: reload },
        { key: 'deleted', icon: <IconRestore size={ICON} />, title: '삭제된 항목…', onClick: () => openDeleted(location.prefix) },
        { key: 'd2' },
        { key: 'info', icon: <IconInfoCircle size={ICON} />, title: '버킷 정보', onClick: () => showBucketInfo(location.bucket) },
      ];
    }
    // 우클릭 시 선택에 포함되도록 ObjectTable이 처리하므로, 대상은 현재 선택 전체
    const targets = selected.has(e.key) && selectedEntries.length > 0 ? selectedEntries : [e];
    const single = targets.length === 1 ? targets[0] : null;
    const items: ContextMenuContent = [];
    if (single?.isFolder) items.push({ key: 'open', icon: <IconFolderOpen size={ICON} />, title: '열기', onClick: () => open(single) });
    if (single?.isFolder)
      items.push({
        key: 'newtab',
        icon: <IconSquarePlus size={ICON} />,
        title: '새 탭에서 열기',
        onClick: () => newTab({ profileId: location.profileId, bucket: location.bucket, prefix: single.key }),
      });
    if (single?.isFolder) items.push({ key: 'deleted', icon: <IconRestore size={ICON} />, title: '삭제된 항목…', onClick: () => openDeleted(single.key) });
    items.push({
      key: 'download',
      icon: <IconDownload size={ICON} />,
      title: targets.length > 1 ? `다운로드 (${formatCount(targets.length)}개)…` : '다운로드…',
      onClick: () => startDownload(targets.map((t) => t.key)),
    });
    items.push({ key: 'd1' });
    if (single) items.push({ key: 'rename', icon: <IconEdit size={ICON} />, title: '이름 바꾸기… (F2)', onClick: () => rename(single) });
    items.push({ key: 'copy', icon: <IconCopy size={ICON} />, title: '복사…', onClick: () => copyOrMove(false, targets) });
    items.push({ key: 'move', icon: <IconTransfer size={ICON} />, title: '이동…', onClick: () => copyOrMove(true, targets) });
    items.push({ key: 'class', icon: <IconStack2 size={ICON} />, title: '스토리지 클래스 변경…', onClick: () => changeStorageClass(targets) });
    items.push({ key: 'delete', icon: <IconTrash size={ICON} />, title: '삭제… (Del)', color: 'red', onClick: () => confirmDelete(targets) });
    if (single && !single.isFolder) {
      items.push({ key: 'd2' });
      items.push({ key: 'preview', icon: <IconEye size={ICON} />, title: '미리보기 (Space)', onClick: () => setPreviewTarget(ref(single)) });
      items.push({ key: 'presign', icon: <IconLink size={ICON} />, title: '공유 URL 만들기…', onClick: () => setPresignTarget(ref(single)) });
      items.push({ key: 'meta', icon: <IconEdit size={ICON} />, title: '메타데이터 편집…', onClick: () => setMetaTarget(ref(single)) });
      items.push({ key: 'tags', icon: <IconTag size={ICON} />, title: '태그 편집…', onClick: () => setTagsTarget(ref(single)) });
      items.push({ key: 'versions', icon: <IconHistory size={ICON} />, title: '버전 기록…', onClick: () => openVersions(single.key) });
      items.push({ key: 'props', icon: <IconFileInfo size={ICON} />, title: '객체 정보', onClick: () => showProperties(single) });
    }
    items.push({ key: 'd3' });
    items.push({ key: 'uri', icon: <IconClipboard size={ICON} />, title: 'S3 URI 복사', onClick: () => copyUri(targets) });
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
    modals: modalsJsx,
    createBucket,
    infoVersion,
    newFolder,
    rename,
    confirmDelete,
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
