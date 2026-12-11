import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActionIcon,
  Alert,
  Anchor,
  Box,
  Breadcrumbs,
  Button,
  Center,
  Group,
  Loader,
  Menu,
  Stack,
  Switch,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { useDebouncedValue, useHotkeys } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import {
  IconArrowLeft,
  IconArrowRight,
  IconArrowUp,
  IconBucket,
  IconChevronDown,
  IconCopy,
  IconDownload,
  IconEdit,
  IconFolderPlus,
  IconLink,
  IconTag,
  IconTransfer,
  IconTrash,
  IconFileInfo,
  IconFiles,
  IconFolderUp,
  IconHistory,
  IconInfoCircle,
  IconLayoutBottombar,
  IconLayoutSidebarRight,
  IconPlayerPlay,
  IconPlayerStop,
  IconPuzzle,
  IconRefresh,
  IconRestore,
  IconSearch,
  IconStack2,
  IconUpload,
  IconX,
} from '@tabler/icons-react';
import { Dialogs, Events } from '@wailsio/runtime';
import { useContextMenu } from 'mantine-contextmenu';

import { DetailPosition, FilesDropped, ObjectService, type Entry } from '../api';
import { useListing } from '../hooks/useListing';
import { errorMessage } from '../lib/errors';
import { formatBytes, formatCount } from '../lib/format';
import { deletesVersions, entryId, isOlderVersion, isVersionRow } from '../lib/versions';
import { useAppStore, type Location } from '../stores/app';
import { useSettings } from '../stores/settings';
import { MultipartModal } from './MultipartModal';
import { ObjectTable, type Sort } from './ObjectTable';
import { DetailPanel, type DetailTarget } from './DetailPanel';
import { TransferStartModal, startUpload, type PendingTransfer } from './TransferStartModal';
import { useExplorerActions } from './useExplorerActions';
import classes from './Explorer.module.css';
import { t } from '../i18n';

export function Explorer() {
  const location = useAppStore((s) => s.location);
  if (!location) {
    return (
      <Center h="100%">
        <Stack align="center" gap={4}>
          <Text fw={600}>{t('연결을 선택하세요')}</Text>
          <Text size="sm" c="dimmed">
            {t('왼쪽 목록에서 연결이나 버킷을 고르면 내용이 표시됩니다.')}
          </Text>
        </Stack>
      </Center>
    );
  }
  return <ExplorerView location={location} />;
}

function ExplorerView({ location }: { location: Location }) {
  const profiles = useAppStore((s) => s.profiles);
  const reloadKey = useAppStore((s) => s.reloadKey);
  const back = useAppStore((s) => s.back);
  const forward = useAppStore((s) => s.forward);
  const { navigate, goBack, goForward, goUp, reload } = useAppStore.getState();

  // 버전 표시는 켠 버킷에서만 유지한다 (다른 버킷으로 가면 꺼진다)
  const bucketId = location.bucket ? `${location.profileId}\u0000${location.bucket}` : '';
  const [versionsFor, setVersionsFor] = useState('');
  const showVersions = !!bucketId && versionsFor === bucketId;
  // 버킷의 버전 관리 상태. null이면 모름(조회 중이거나 권한이 없음) → 스위치를 막지 않는다
  const [versioning, setVersioning] = useState<string | null>(null);
  useEffect(() => {
    setVersioning(null);
    if (!location.bucket) return;
    let alive = true;
    const call = ObjectService.GetVersioning(location.profileId, location.bucket);
    call.then((v) => alive && setVersioning(v)).catch(() => undefined);
    return () => {
      alive = false;
      void call.cancel();
    };
  }, [location.profileId, location.bucket, reloadKey]);
  const neverVersioned = versioning === '';

  const listing = useListing(location, reloadKey, showVersions);

  const [filter, setFilter] = useState('');
  const [debouncedFilter] = useDebouncedValue(filter, 150);
  const [sort, setSort] = useState<Sort>({ key: 'name', desc: false });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [detailOpen, setDetailOpenState] = useState(loadDetailOpen);
  // 선택과 무관하게 보여 줄 대상 (버킷 안에서 [버킷 정보]를 누른 경우). 선택·위치가 바뀌면 해제한다.
  const [detailOverride, setDetailOverride] = useState<DetailTarget | null>(null);
  const settings = useSettings((s) => s.settings);
  const saveSettings = useSettings((s) => s.save);
  const detailPosition = settings.detailPosition === DetailPosition.DetailBottom ? 'bottom' : 'right';
  const [pending, setPending] = useState<PendingTransfer | null>(null);
  const [multipartOpen, setMultipartOpen] = useState(false);

  // 위치가 바뀌면 필터와 선택을 초기화한다.
  useEffect(() => {
    setFilter('');
    setSelected(new Set());
  }, [location]);
  useEffect(() => setDetailOverride(null), [selected, location]);
  useEffect(() => setSelected(new Set()), [showVersions]);

  const setDetailOpen = (v: boolean) => {
    setDetailOpenState(v);
    saveDetailOpen(v);
  };
  const toggleDetailPosition = () => {
    const next = detailPosition === 'right' ? DetailPosition.DetailBottom : DetailPosition.DetailRight;
    saveSettings({ ...settings, detailPosition: next }).catch((err) =>
      notifications.show({ color: 'red', message: errorMessage(err) }),
    );
  };

  // OS에서 파일을 끌어다 놓으면 현재 폴더로 업로드한다.
  const locationRef = useRef<Location | null>(location);
  locationRef.current = location;
  useEffect(
    () =>
      Events.On(FilesDropped, (ev) => {
        const loc = locationRef.current;
        const paths = ev.data ?? [];
        if (paths.length === 0) return;
        if (!loc?.bucket) {
          notifications.show({ color: 'yellow', message: t('업로드하려면 먼저 버킷이나 폴더를 여세요.') });
          return;
        }
        void startUpload({ profileId: loc.profileId, bucket: loc.bucket, prefix: loc.prefix, paths });
      }),
    [],
  );

  const filtered = useMemo(() => {
    const q = debouncedFilter.trim().toLowerCase();
    return q ? listing.entries.filter((e) => e.name.toLowerCase().includes(q)) : listing.entries;
  }, [listing.entries, debouncedFilter]);

  const stats = useMemo(() => {
    let folders = 0;
    let objects = 0;
    let versions = 0; // 버전 표시 중의 이전 버전 수 (삭제 표시 제외)
    let bytes = 0; // 버전 표시 중에는 이전 버전까지 합친 크기
    for (const e of listing.entries) {
      if (e.isFolder) folders++;
      else if (e.deleteMarker) continue;
      else {
        if (isOlderVersion(e)) versions++;
        else objects++;
        bytes += e.size;
      }
    }
    return { folders, objects, versions, bytes };
  }, [listing.entries]);

  useHotkeys([
    ['alt+ArrowLeft', goBack],
    ['alt+ArrowRight', goForward],
    ['alt+ArrowUp', goUp],
    ['F5', reload],
  ]);

  // 마우스 뒤로(button 3)·앞으로(button 4) 버튼. WebView 자체 기록 이동은 막는다.
  useEffect(() => {
    const isNav = (e: MouseEvent) => e.button === 3 || e.button === 4;
    const block = (e: MouseEvent) => {
      if (isNav(e)) e.preventDefault();
    };
    const onUp = (e: MouseEvent) => {
      if (!isNav(e)) return;
      e.preventDefault();
      if (e.button === 3) goBack();
      else goForward();
    };
    window.addEventListener('mousedown', block);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousedown', block);
      window.removeEventListener('mouseup', onUp);
    };
  }, [goBack, goForward]);

  const profile = profiles.find((p) => p.id === location.profileId);
  const isBucketList = !location.bucket;

  const open = (e: Entry) => {
    if (isVersionRow(e)) {
      actions.openVersions(e.key);
    } else if (isBucketList) {
      navigate({ ...location, bucket: e.name, prefix: '' });
    } else if (e.isFolder) {
      navigate({ ...location, prefix: e.key });
    } else {
      showDetailFor(e);
    }
  };

  // 항목을 선택하고 상세 정보 패널을 연다. 패널은 선택된 항목을 따라간다.
  function showDetailFor(e: Entry) {
    setSelected(new Set([e.key]));
    setDetailOverride(null);
    setDetailOpen(true);
  }
  const showBucketInfo = (bucket: string) => {
    if (isBucketList) {
      setSelected(new Set([bucket]));
      setDetailOverride(null);
    } else {
      // setSelected를 부르지 않으므로 override가 바로 해제되지 않는다
      setDetailOverride({ kind: 'bucket', profileId: location.profileId, bucket });
    }
    setDetailOpen(true);
  };

  const pickUpload = async (folders: boolean) => {
    try {
      const picked = await Dialogs.OpenFile({
        Title: folders ? t('업로드할 폴더 선택') : t('업로드할 파일 선택'),
        CanChooseFiles: !folders,
        CanChooseDirectories: folders,
        AllowsMultipleSelection: true,
      });
      const paths = (Array.isArray(picked) ? picked : picked ? [picked] : []).filter(Boolean);
      if (paths.length === 0) return;
      await startUpload({ profileId: location.profileId, bucket: location.bucket, prefix: location.prefix, paths });
    } catch (err) {
      notifications.show({ color: 'red', message: errorMessage(err) });
    }
  };

  const startDownload = (keys: string[], versionId?: string) => {
    if (keys.length === 0) return;
    // 버전 다운로드는 다른 폴더의 객체일 수 있으므로(삭제된 항목) 저장 폴더 바로 아래에 받도록 기준 위치를 그 객체의 폴더로 둔다
    const basePrefix = versionId ? keys[0].slice(0, keys[0].lastIndexOf('/') + 1) : location.prefix;
    setPending({ kind: 'download', profileId: location.profileId, bucket: location.bucket, basePrefix, keys, versionId });
  };

  // 버전 표시는 행 ID를 만드는 비용이 있으므로 목록이 바뀔 때 한 번만 ID 표를 만들고, 선택은 표에서 찾는다
  const idIndex = useMemo(
    () => (showVersions ? new Map(listing.entries.map((e) => [entryId(e), e] as const)) : null),
    [listing.entries, showVersions],
  );
  const selectedEntries = useMemo(() => {
    if (selected.size === 0) return [];
    if (idIndex) return [...selected].map((id) => idIndex.get(id)).filter((e): e is Entry => !!e);
    return listing.entries.filter((e) => selected.has(e.key));
  }, [selected, listing.entries, idIndex]);
  const selectedBytes = selectedEntries.reduce((n, e) => n + (e.isFolder ? 0 : e.size), 0);
  const singleSelected = selectedEntries.length === 1 ? selectedEntries[0] : null;
  // 이전 버전·삭제 표시 줄이 선택에 있으면 일반 작업(복사·이동 등)은 막고 버전 작업만 허용한다
  const hasVersionRows = selectedEntries.some(isVersionRow);
  const singleVersion = singleSelected && isVersionRow(singleSelected) ? singleSelected : null;

  const actions = useExplorerActions({
    location,
    entries: listing.entries,
    selected,
    selectedEntries,
    open,
    showProperties: showDetailFor,
    showBucketInfo,
    startDownload,
    pickUpload,
    versionMode: showVersions,
  });
  const { showContextMenu } = useContextMenu();

  // 상세 정보 대상: 버킷 목록에서는 선택한 버킷, 버킷 안에서는 선택한 파일 하나 또는 현재 버킷
  const selKey = singleSelected?.key;
  const selName = singleSelected?.name;
  const selIsFolder = singleSelected?.isFolder;
  const selIsVersion = !!singleVersion;
  const selectionTarget = useMemo<DetailTarget | null>(() => {
    if (isBucketList) return selName ? { kind: 'bucket', profileId: location.profileId, bucket: selName } : null;
    if (selKey && !selIsFolder && !selIsVersion)
      return { kind: 'object', profileId: location.profileId, bucket: location.bucket, key: selKey };
    return { kind: 'bucket', profileId: location.profileId, bucket: location.bucket };
  }, [isBucketList, location.profileId, location.bucket, selKey, selName, selIsFolder, selIsVersion]);
  // 방향키로 선택을 옮길 때마다 조회하지 않도록 잠시 기다린다.
  const [debouncedTarget] = useDebouncedValue(selectionTarget, 200);
  const detailTarget = detailOverride ?? debouncedTarget;

  useHotkeys([
    // 버킷 목록에서는 하나를 골랐을 때만 버킷 삭제(빈 버킷만 지워지고 확인 창을 거친다)
    ['Delete', () => (isBucketList ? singleSelected && actions.deleteBucket(singleSelected.name) : actions.deleteSelection(selectedEntries))],
    ['F2', () => !isBucketList && singleSelected && actions.rename(singleSelected)],
  ]);

  // 경로 표시: 연결 > 버킷 > 폴더들
  const crumbs: { label: string; onClick: () => void }[] = [
    { label: profile?.name ?? t('연결'), onClick: () => navigate({ ...location, bucket: '', prefix: '' }) },
  ];
  if (location.bucket) {
    crumbs.push({ label: location.bucket, onClick: () => navigate({ ...location, prefix: '' }) });
    const parts = location.prefix.split('/').filter(Boolean);
    parts.forEach((part, i) => {
      const prefix = parts.slice(0, i + 1).join('/') + '/';
      crumbs.push({ label: part, onClick: () => navigate({ ...location, prefix }) });
    });
  }

  const emptyText = listing.loading
    ? t('불러오는 중…')
    : listing.error
      ? t('목록을 불러오지 못했습니다')
      : debouncedFilter
        ? t('필터와 일치하는 항목이 없습니다')
        : isBucketList
          ? t('버킷이 없습니다')
          : t('빈 폴더입니다');

  return (
    <Stack h="100%" gap="xs">
      <Group gap="xs" wrap="nowrap">
        <Tooltip label={t('뒤로 (Alt+← · 마우스 뒤로 버튼)')}>
          <ActionIcon variant="default" size="lg" onClick={goBack} disabled={back.length === 0} aria-label={t('뒤로')}>
            <IconArrowLeft size={18} />
          </ActionIcon>
        </Tooltip>
        <Tooltip label={t('앞으로 (Alt+→ · 마우스 앞으로 버튼)')}>
          <ActionIcon
            variant="default"
            size="lg"
            onClick={goForward}
            disabled={forward.length === 0}
            aria-label={t('앞으로')}
          >
            <IconArrowRight size={18} />
          </ActionIcon>
        </Tooltip>
        <Tooltip label={t('상위 폴더 (Alt+↑)')}>
          <ActionIcon variant="default" size="lg" onClick={goUp} disabled={isBucketList} aria-label={t('상위 폴더')}>
            <IconArrowUp size={18} />
          </ActionIcon>
        </Tooltip>
        <Tooltip label={t('새로고침 (F5)')}>
          <ActionIcon variant="default" size="lg" onClick={reload} aria-label={t('새로고침')}>
            <IconRefresh size={18} />
          </ActionIcon>
        </Tooltip>

        <Box
          style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}
          px="sm"
          py={6}
          bd="1px solid var(--mantine-color-default-border)"
          bdrs="sm"
        >
          <Breadcrumbs separatorMargin={6} style={{ flexWrap: 'nowrap', overflow: 'hidden' }}>
            {crumbs.map((c, i) => (
              <Anchor
                key={i}
                size="sm"
                c={i === crumbs.length - 1 ? undefined : 'dimmed'}
                fw={i === crumbs.length - 1 ? 600 : undefined}
                onClick={c.onClick}
                style={{ whiteSpace: 'nowrap' }}
              >
                {c.label}
              </Anchor>
            ))}
          </Breadcrumbs>
        </Box>

        <TextInput
          w={220}
          placeholder={t('현재 폴더에서 이름 필터')}
          leftSection={<IconSearch size={16} />}
          rightSection={
            filter ? (
              <ActionIcon variant="subtle" color="gray" size="sm" onClick={() => setFilter('')} aria-label={t('필터 지우기')}>
                <IconX size={14} />
              </ActionIcon>
            ) : null
          }
          value={filter}
          onChange={(e) => setFilter(e.currentTarget.value)}
        />
        <Tooltip label={detailOpen ? t('상세 정보 숨기기') : t('상세 정보 보기')}>
          <ActionIcon
            variant={detailOpen ? 'light' : 'default'}
            size="lg"
            onClick={() => setDetailOpen(!detailOpen)}
            aria-label={t('상세 정보')}
          >
            {detailPosition === 'right' ? <IconLayoutSidebarRight size={18} /> : <IconLayoutBottombar size={18} />}
          </ActionIcon>
        </Tooltip>
      </Group>

      {!isBucketList && (
        <Group gap="xs" justify="space-between">
          <Group gap="xs">
            <Menu position="bottom-start">
              <Menu.Target>
                <Button size="xs" leftSection={<IconUpload size={14} />}>
                  {t('업로드')}
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item leftSection={<IconFiles size={14} />} onClick={() => pickUpload(false)}>
                  {t('파일 업로드…')}
                </Menu.Item>
                <Menu.Item leftSection={<IconFolderUp size={14} />} onClick={() => pickUpload(true)}>
                  {t('폴더 업로드…')}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
            <Button
              size="xs"
              variant="default"
              leftSection={<IconDownload size={14} />}
              disabled={selected.size === 0 || (hasVersionRows && (!singleVersion || !!singleVersion.deleteMarker))}
              onClick={() =>
                singleVersion
                  ? startDownload([singleVersion.key], singleVersion.versionId)
                  : startDownload(selectedEntries.map((e) => e.key))
              }
            >
              {selected.size > 0 ? t('다운로드 ({count})', { count: formatCount(selected.size) }) : t('다운로드')}
            </Button>
            <Button size="xs" variant="default" leftSection={<IconFolderPlus size={14} />} onClick={actions.newFolder}>
              {t('새 폴더')}
            </Button>
            <Menu position="bottom-start">
              <Menu.Target>
                <Button
                  size="xs"
                  variant="default"
                  rightSection={<IconChevronDown size={14} />}
                  disabled={selected.size === 0 || hasVersionRows}
                >
                  {t('작업')}
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  leftSection={<IconEdit size={14} />}
                  disabled={!singleSelected}
                  onClick={() => singleSelected && actions.rename(singleSelected)}
                >
                  {t('이름 바꾸기… (F2)')}
                </Menu.Item>
                <Menu.Item leftSection={<IconCopy size={14} />} onClick={() => actions.copyOrMove(false, selectedEntries)}>
                  {t('복사…')}
                </Menu.Item>
                <Menu.Item leftSection={<IconTransfer size={14} />} onClick={() => actions.copyOrMove(true, selectedEntries)}>
                  {t('이동…')}
                </Menu.Item>
                <Menu.Item leftSection={<IconStack2 size={14} />} onClick={() => actions.changeStorageClass(selectedEntries)}>
                  {t('스토리지 클래스 변경…')}
                </Menu.Item>
                <Menu.Divider />
                <Menu.Item
                  leftSection={<IconFileInfo size={14} />}
                  disabled={!singleSelected || singleSelected.isFolder}
                  onClick={() => singleSelected && showDetailFor(singleSelected)}
                >
                  {t('객체 정보')}
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconLink size={14} />}
                  disabled={!singleSelected || singleSelected.isFolder}
                  onClick={() => singleSelected && actions.openPresign(singleSelected)}
                >
                  {t('공유 URL 만들기…')}
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconEdit size={14} />}
                  disabled={!singleSelected || singleSelected.isFolder}
                  onClick={() => singleSelected && actions.openMetadata(singleSelected)}
                >
                  {t('메타데이터 편집…')}
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconTag size={14} />}
                  disabled={!singleSelected || singleSelected.isFolder}
                  onClick={() => singleSelected && actions.openTags(singleSelected)}
                >
                  {t('태그 편집…')}
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconHistory size={14} />}
                  disabled={!singleSelected || singleSelected.isFolder}
                  onClick={() => singleSelected && actions.openVersions(singleSelected.key)}
                >
                  {t('버전 기록…')}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
            <Tooltip
              label={t('버전 표시 중에는 폴더를 삭제할 수 없습니다. 버전 표시를 끄고 삭제하세요.')}
              disabled={!actions.folderDeleteBlocked(selectedEntries)}
            >
              {/* 막힌 버튼에도 툴팁이 뜨도록 감싼다 */}
              <div>
                <Button
                  size="xs"
                  variant="default"
                  leftSection={<IconTrash size={14} />}
                  disabled={selected.size === 0 || actions.folderDeleteBlocked(selectedEntries)}
                  onClick={() => actions.deleteSelection(selectedEntries)}
                >
                  {deletesVersions(selectedEntries) ? t('영구 삭제') : t('삭제')}
                </Button>
              </div>
            </Tooltip>
          </Group>
          <Group gap="xs">
            <Tooltip
              label={
                neverVersioned
                  ? t('버전 관리를 켠 적이 없는 버킷입니다. 버킷 정보에서 버전 관리를 켤 수 있습니다.')
                  : t('객체마다 이전 버전과 삭제 표시를 함께 보여 줍니다')
              }
              openDelay={300}
            >
              <div>
                <Switch
                  size="xs"
                  label={t('버전 표시')}
                  checked={showVersions}
                  disabled={neverVersioned && !showVersions}
                  onChange={(ev) => setVersionsFor(ev.currentTarget.checked ? bucketId : '')}
                />
              </div>
            </Tooltip>
            <Button
              size="xs"
              variant="subtle"
              color="gray"
              leftSection={<IconInfoCircle size={14} />}
              onClick={() => showBucketInfo(location.bucket)}
            >
              {t('버킷 정보')}
            </Button>
            <Button
              size="xs"
              variant="subtle"
              color="gray"
              leftSection={<IconPuzzle size={14} />}
              onClick={() => setMultipartOpen(true)}
            >
              {t('미완료 업로드')}
            </Button>
            <Button
              size="xs"
              variant="subtle"
              color="gray"
              leftSection={<IconRestore size={14} />}
              onClick={() => actions.openDeleted(location.prefix)}
            >
              {t('삭제된 항목')}
            </Button>
          </Group>
        </Group>
      )}

      {isBucketList && (
        <Group gap="xs">
          <Button size="xs" leftSection={<IconBucket size={14} />} onClick={actions.createBucket}>
            {t('버킷 만들기')}
          </Button>
          <Button
            size="xs"
            variant="default"
            leftSection={<IconInfoCircle size={14} />}
            disabled={!singleSelected}
            onClick={() => singleSelected && showBucketInfo(singleSelected.name)}
          >
            {t('버킷 정보')}
          </Button>
          <Button
            size="xs"
            variant="default"
            leftSection={<IconTrash size={14} />}
            disabled={!singleSelected}
            onClick={() => singleSelected && actions.deleteBucket(singleSelected.name)}
          >
            {t('버킷 삭제')}
          </Button>
        </Group>
      )}

      {listing.error && (
        <Alert color="red" title={t('목록 조회 실패')} withCloseButton={false}>
          <Group justify="space-between" wrap="nowrap">
            <Text size="sm">{listing.error}</Text>
            {listing.entries.length > 0 ? (
              <Button size="xs" variant="light" color="red" onClick={listing.resume}>
                {t('이어서 불러오기')}
              </Button>
            ) : (
              <Button size="xs" variant="light" color="red" onClick={reload}>
                {t('다시 시도')}
              </Button>
            )}
          </Group>
        </Alert>
      )}

      <Box
        style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: detailPosition === 'right' ? 'row' : 'column' }}
      >
        <Box
          style={{ flex: 1, minHeight: 0, minWidth: 0 }}
          className={classes.dropZone}
          {...(!isBucketList ? { 'data-file-drop-target': true } : {})}
        >
          <ObjectTable
            entries={filtered}
            sort={sort}
            onSortChange={setSort}
            selected={selected}
            onSelectedChange={setSelected}
            onOpen={open}
            onPreview={isBucketList ? undefined : actions.openPreview}
            onContextMenu={(e, ev) => showContextMenu(actions.menuFor(e))(ev)}
            isBucketList={isBucketList}
            emptyText={emptyText}
            versionMode={showVersions}
            // 버전 표시는 끝 근처까지 스크롤하면 다음 페이지를 받는다. 필터 중에는 화면이 비어 끝없이 받게 되므로 버튼으로만.
            onEndReached={
              listing.onDemand && !listing.complete && !listing.stopped && !listing.error && !debouncedFilter
                ? listing.resume
                : undefined
            }
          />
        </Box>
        {detailOpen && (
          <DetailPanel
            position={detailPosition}
            target={detailTarget}
            emptyText={t('버킷을 선택하면 정보가 표시됩니다')}
            refreshKey={actions.infoVersion}
            onClose={() => setDetailOpen(false)}
            onTogglePosition={toggleDetailPosition}
            onAction={(action, key) => {
              const e = listing.entries.find((x) => x.key === key && !isVersionRow(x));
              if (!e) return;
              if (action === 'versions') actions.openVersions(key);
              else if (action === 'class') actions.changeStorageClass([e]);
              else if (action === 'meta') actions.openMetadata(e);
              else if (action === 'tags') actions.openTags(e);
              else if (action === 'preview') actions.openPreview(e);
              else actions.openPresign(e);
            }}
          />
        )}
      </Box>

      <Group justify="space-between" gap="xs" h={24}>
        <Text size="xs" c="dimmed">
          {isBucketList
            ? t('버킷 {count}개', { count: formatCount(stats.folders) })
            : showVersions
              ? t('폴더 {folders}개 · 객체 {objects}개 · 이전 버전 {versions}개 · {size}', {
                  folders: formatCount(stats.folders),
                  objects: formatCount(stats.objects),
                  versions: formatCount(stats.versions),
                  size: formatBytes(stats.bytes),
                })
              : t('폴더 {folders}개 · 객체 {objects}개 · {size}', {
                  folders: formatCount(stats.folders),
                  objects: formatCount(stats.objects),
                  size: formatBytes(stats.bytes),
                })}
          {debouncedFilter && t(' (필터 결과 {count}개)', { count: formatCount(filtered.length) })}
          {selected.size === 1 && selectedEntries[0] && t(' · 선택: {name}', { name: selectedEntries[0].name })}
          {selected.size > 1 &&
            t(' · {count}개 선택 (파일 {size})', { count: formatCount(selected.size), size: formatBytes(selectedBytes) })}
        </Text>
        <Group gap="xs">
          {listing.loading && (
            <>
              <Loader size={12} />
              <Text size="xs" c="dimmed">
                {t('불러오는 중… {count}개', { count: formatCount(listing.entries.length) })}
              </Text>
              {listing.pages > 0 && (
                <Button size="compact-xs" variant="subtle" leftSection={<IconPlayerStop size={12} />} onClick={listing.stop}>
                  {t('중지')}
                </Button>
              )}
            </>
          )}
          {listing.onDemand && !listing.complete && (debouncedFilter || sort.key !== 'name' || sort.desc) && (
            <Tooltip label={t('버전 표시는 필요한 만큼만 불러옵니다. 아래로 스크롤하거나 [더 불러오기]를 누르면 이어서 받습니다.')}>
              <Text size="xs" c="orange">
                {t('불러온 항목에서만 정렬·검색됩니다')}
              </Text>
            </Tooltip>
          )}
          {listing.onDemand && !listing.complete && !listing.loading && !listing.stopped && !listing.error && (
            <>
              <Text size="xs" c="dimmed">
                {t('{count}행 불러옴 · 더 있음', { count: formatCount(listing.entries.length) })}
              </Text>
              <Button size="compact-xs" variant="subtle" leftSection={<IconPlayerPlay size={12} />} onClick={listing.resume}>
                {t('더 불러오기')}
              </Button>
            </>
          )}
          {listing.stopped && !listing.complete && (
            <>
              <Text size="xs" c="orange">
                {t('일부만 불러옴')}
              </Text>
              <Button size="compact-xs" variant="subtle" leftSection={<IconPlayerPlay size={12} />} onClick={listing.resume}>
                {t('이어서 불러오기')}
              </Button>
            </>
          )}
        </Group>
      </Group>

      {actions.modals}
      <TransferStartModal pending={pending} onClose={() => setPending(null)} />
      {!isBucketList && (
        <MultipartModal
          opened={multipartOpen}
          onClose={() => setMultipartOpen(false)}
          profileId={location.profileId}
          bucket={location.bucket}
        />
      )}
    </Stack>
  );
}

const DETAIL_OPEN_KEY = 's3e.detail.open';

function loadDetailOpen(): boolean {
  try {
    return localStorage.getItem(DETAIL_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function saveDetailOpen(v: boolean) {
  try {
    localStorage.setItem(DETAIL_OPEN_KEY, v ? '1' : '0');
  } catch {
    // 저장하지 못해도 동작에는 문제없다
  }
}
