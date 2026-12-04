import { useEffect, useState } from 'react';
import { Alert, Button, Group, List, Modal, Radio, Select, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';

import { BrowserService, Conflict, TransferService } from '../../api';
import { errorMessage, isCancelError } from '../../lib/errors';
import { useAppStore } from '../../stores/app';
import { useSettings } from '../../stores/settings';
import { useTransfers } from '../../stores/transfers';
import { t } from '../../i18n';

export interface CopyMoveTarget {
  move: boolean;
  profileId: string;
  bucket: string;
  prefix: string; // 원본 위치(현재 폴더)
  keys: string[];
}

const MAX_LISTED = 6;

function display(key: string, prefix: string) {
  return key.slice(prefix.length);
}

// 대상 폴더 입력을 "a/b/" 형식으로 정리한다. 앞뒤 "/"와 빈 단계는 없앤다.
function normalizeFolder(v: string): string {
  const parts = v.split('/').map((p) => p.trim()).filter(Boolean);
  return parts.length ? parts.join('/') + '/' : '';
}

export function CopyMoveModal({ target, onClose }: { target: CopyMoveTarget | null; onClose: () => void }) {
  const defaultConflict = useSettings((s) => s.settings.defaultConflict);
  const setPanelOpen = useTransfers((s) => s.setPanelOpen);
  const profiles = useAppStore((s) => s.profiles);
  const folders = useAppStore((s) => s.folders);
  const [dstProfile, setDstProfile] = useState('');
  const [buckets, setBuckets] = useState<string[]>([]);
  const [bucketsLoading, setBucketsLoading] = useState(false);
  const [bucketsError, setBucketsError] = useState<string | null>(null);
  const [bucket, setBucket] = useState('');
  const [folder, setFolder] = useState('');
  const [conflict, setConflict] = useState<Conflict>(Conflict.ConflictOverwrite);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setDstProfile(target.profileId);
    setBucket(target.bucket);
    setFolder(target.prefix);
    setConflict(defaultConflict || Conflict.ConflictOverwrite);
    setError(null);
  }, [target, defaultConflict]);

  // 대상 연결의 버킷 목록
  useEffect(() => {
    if (!target || !dstProfile) return;
    const same = dstProfile === target.profileId;
    setBuckets(same ? [target.bucket] : []);
    setBucketsError(null);
    setBucketsLoading(true);
    const call = BrowserService.ListBuckets(dstProfile);
    call
      .then((bs) => {
        const names = (bs ?? []).map((b) => b.name);
        setBuckets(names);
        // 연결을 바꿨을 때 고른 버킷이 그 연결에 없으면: 같은 연결은 원본 버킷, 다른 연결은 첫 버킷
        setBucket((cur) => (names.includes(cur) ? cur : same ? target.bucket : (names[0] ?? '')));
      })
      .catch((err) => {
        if (isCancelError(err)) return;
        if (same) setBuckets([target.bucket]);
        else {
          setBucket('');
          setBucketsError(errorMessage(err));
        }
      })
      .finally(() => setBucketsLoading(false));
    return () => {
      void call.cancel();
    };
  }, [target, dstProfile]);

  if (!target) return null;

  // 사이드바와 같은 순서로, 폴더가 있으면 폴더별로 묶어 보여 준다
  const option = (p: (typeof profiles)[number]) => ({
    value: p.id,
    label: p.id === target.profileId ? t('{name} (현재 연결)', { name: p.name }) : p.name,
  });
  const loose = profiles.filter((p) => !folders.some((f) => f.name === p.folder));
  const profileOptions = folders.length
    ? [
        ...folders
          .map((f) => ({ group: f.name, items: profiles.filter((p) => p.folder === f.name).map(option) }))
          .filter((g) => g.items.length > 0),
        ...(loose.length ? [{ group: t('폴더 없음'), items: loose.map(option) }] : []),
      ]
    : profiles.map(option);
  const verb = target.move ? t('이동') : t('복사');
  const dstPrefix = normalizeFolder(folder);
  const crossProfile = dstProfile !== '' && dstProfile !== target.profileId;
  const sameLocation = !crossProfile && bucket === target.bucket && dstPrefix === target.prefix;
  const dstName = profiles.find((p) => p.id === dstProfile)?.name ?? '';

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await TransferService.StartCopy({
        profileId: target.profileId,
        srcBucket: target.bucket,
        srcBase: target.prefix,
        keys: target.keys,
        dstBucket: bucket,
        dstPrefix,
        move: target.move,
        conflict,
        dstProfileId: crossProfile ? dstProfile : '',
      });
      setPanelOpen(true);
      notifications.show({
        message: target.move
          ? t('이동을 시작했습니다. 진행 상황은 아래 전송 패널에서 볼 수 있습니다.')
          : t('복사를 시작했습니다. 진행 상황은 아래 전송 패널에서 볼 수 있습니다.'),
      });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>{verb}</Text>} size="lg">
      <Stack gap="sm">
        <div>
          <Text size="sm" fw={500} mb={4}>
            {target.move
              ? t('이동할 항목 {count}개', { count: target.keys.length })
              : t('복사할 항목 {count}개', { count: target.keys.length })}{' '}
            <Text span size="xs" c="dimmed">
              {t('(폴더는 하위 항목까지)')}
            </Text>
          </Text>
          <List size="sm" spacing={2}>
            {target.keys.slice(0, MAX_LISTED).map((k) => (
              <List.Item key={k}>{display(k, target.prefix)}</List.Item>
            ))}
          </List>
          {target.keys.length > MAX_LISTED && (
            <Text size="sm" c="dimmed">
              {t('외 {count}개', { count: target.keys.length - MAX_LISTED })}
            </Text>
          )}
        </div>

        <Select
          label={t('대상 연결')}
          data={profileOptions}
          value={dstProfile}
          onChange={(v) => v && setDstProfile(v)}
          allowDeselect={false}
        />
        <Group grow align="flex-start">
          <Select
            label={t('대상 버킷')}
            data={buckets}
            value={bucket || null}
            onChange={(v) => v && setBucket(v)}
            searchable
            allowDeselect={false}
            placeholder={bucketsLoading ? t('버킷 목록을 불러오는 중…') : t('버킷 선택')}
            nothingFoundMessage={t('버킷이 없습니다')}
            error={bucketsError}
          />
          <TextInput
            label={t('대상 폴더')}
            description={t('비우면 버킷 맨 위. 없는 폴더는 새로 만들어집니다')}
            placeholder={t('예: backup/2026/')}
            value={folder}
            onChange={(e) => setFolder(e.currentTarget.value)}
          />
        </Group>
        <Text size="xs" c="dimmed">
          {t('결과 위치: {path}', {
            path:
              (crossProfile ? `${dstName}: ` : '') +
              `${bucket}/${dstPrefix}` +
              (target.keys.length === 1 ? display(target.keys[0], target.prefix) : '…'),
          })}
        </Text>

        <Radio.Group label={t('같은 이름이 이미 있으면')} value={conflict} onChange={(v) => setConflict(v as Conflict)}>
          <Group mt={6} gap="lg">
            <Radio value={Conflict.ConflictOverwrite} label={t('덮어쓰기')} />
            <Radio value={Conflict.ConflictSkip} label={t('건너뛰기')} />
            <Radio value={Conflict.ConflictRename} label={t('이름 바꿔 저장')} />
          </Group>
        </Radio.Group>

        {crossProfile && (
          <Alert color="blue" p="xs">
            {t('다른 연결로는 서버끼리 바로 복사할 수 없어, 원본에서 받은 내용을 이 PC를 거쳐 대상에 올립니다(임시 파일은 남지 않음). 속도는 이 PC의 회선에 따라 정해집니다. 콘텐츠 헤더와 사용자 메타데이터는 옮기고, 스토리지 클래스·암호화·태그·ACL은 대상 버킷의 기본값을 따릅니다.')}
          </Alert>
        )}
        {target.move && (
          <Text size="xs" c="dimmed">
            {t('이동은 복사한 뒤 원본을 삭제합니다. 복사에 실패한 항목의 원본은 그대로 남습니다.')}
          </Text>
        )}
        {sameLocation && <Alert color="yellow">{t('원본과 같은 위치입니다. 다른 버킷이나 폴더를 지정하세요.')}</Alert>}
        {error && <Alert color="red">{error}</Alert>}

        <Group justify="flex-end" gap="xs">
          <Button variant="subtle" onClick={onClose}>
            {t('취소')}
          </Button>
          <Button onClick={start} loading={busy} disabled={sameLocation || !bucket}>
            {target.move ? t('이동 시작') : t('복사 시작')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
