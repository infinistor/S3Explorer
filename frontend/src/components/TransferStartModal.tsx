import { useEffect, useState } from 'react';
import {
  Button,
  Group,
  List,
  Modal,
  Radio,
  ScrollArea,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconFolderOpen } from '@tabler/icons-react';
import { Dialogs } from '@wailsio/runtime';

import { Conflict, TransferService } from '../api';
import { errorMessage } from '../lib/errors';
import { formatCount } from '../lib/format';
import { useSettings } from '../stores/settings';
import { useTransfers } from '../stores/transfers';
import { t, tk } from '../i18n';

// 다운로드 시작 전 확인 대화상자에 넘기는 요청 (업로드는 묻지 않고 startUpload로 바로 시작)
export type PendingTransfer = {
  kind: 'download';
  profileId: string;
  bucket: string;
  basePrefix: string;
  keys: string[];
  versionId?: string;
};

export const CONFLICT_LABELS: Record<Conflict, string> = {
  [Conflict.$zero]: tk('덮어쓰기'),
  [Conflict.ConflictOverwrite]: tk('덮어쓰기'),
  [Conflict.ConflictSkip]: tk('건너뛰기'),
  [Conflict.ConflictRename]: tk('이름 바꿔 저장'),
};

const MAX_LISTED = 8;

function baseName(p: string): string {
  const s = p.replace(/[\\/]+$/, '');
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return i >= 0 ? s.slice(i + 1) : s;
}

export async function pickDirectory(title: string): Promise<string> {
  const dir = await Dialogs.OpenFile({
    Title: title,
    CanChooseDirectories: true,
    CanChooseFiles: false,
    CanCreateDirectories: true,
  });
  return typeof dir === 'string' ? dir : '';
}

export interface UploadRequest {
  profileId: string;
  bucket: string;
  prefix: string;
  paths: string[];
}

/** 확인 창 없이 업로드를 시작한다. 같은 이름 처리는 설정의 값을 쓴다. */
export async function startUpload(req: UploadRequest): Promise<void> {
  const conflict = useSettings.getState().settings.defaultConflict || Conflict.ConflictOverwrite;
  try {
    await TransferService.StartUpload({ ...req, conflict });
    useTransfers.getState().setPanelOpen(true);
    const label = t(CONFLICT_LABELS[conflict]);
    notifications.show({
      message:
        req.paths.length === 1
          ? t('{name} 업로드를 시작했습니다 (같은 이름이 있으면 {conflict})', { name: baseName(req.paths[0]), conflict: label })
          : t('{count}개 항목 업로드를 시작했습니다 (같은 이름이 있으면 {conflict})', {
              count: formatCount(req.paths.length),
              conflict: label,
            }),
    });
  } catch (err) {
    notifications.show({ color: 'red', title: t('업로드를 시작하지 못했습니다'), message: errorMessage(err) });
  }
}

interface Props {
  pending: PendingTransfer | null;
  onClose: () => void;
}

export function TransferStartModal({ pending, onClose }: Props) {
  const settings = useSettings((s) => s.settings);
  const setPanelOpen = useTransfers((s) => s.setPanelOpen);

  const [conflict, setConflict] = useState<Conflict>(settings.defaultConflict);
  const [destDir, setDestDir] = useState('');
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    if (!pending) return;
    setConflict(settings.defaultConflict || Conflict.ConflictOverwrite);
    setDestDir(settings.lastDownloadDir);
  }, [pending, settings.defaultConflict, settings.lastDownloadDir]);

  if (!pending) return null;

  const names = pending.keys.map((k) => baseName(k) + (k.endsWith('/') ? '/' : ''));

  const chooseDest = async () => {
    try {
      const dir = await pickDirectory(t('저장할 폴더 선택'));
      if (dir) setDestDir(dir);
    } catch (err) {
      notifications.show({ color: 'red', message: errorMessage(err) });
    }
  };

  const start = async () => {
    setStarting(true);
    try {
      await TransferService.StartDownload({
        profileId: pending.profileId,
        bucket: pending.bucket,
        basePrefix: pending.basePrefix,
        keys: pending.keys,
        destDir,
        conflict,
        versionId: pending.versionId,
      });
      useSettings.setState((s) => ({ settings: { ...s.settings, lastDownloadDir: destDir } }));
      setPanelOpen(true);
      onClose();
    } catch (err) {
      notifications.show({ color: 'red', title: t('전송을 시작하지 못했습니다'), message: errorMessage(err) });
    } finally {
      setStarting(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>{t('다운로드')}</Text>} size="lg">
      <Stack gap="md">
        <div>
          <Text size="sm" fw={500} mb={4}>
            {t('받을 항목 {count}개', { count: formatCount(names.length) })}
            <Text span size="xs" c="dimmed">
              {' '}
              {pending.versionId ? t('(버전 {version})', { version: pending.versionId }) : t('(폴더는 하위 항목까지 모두 전송)')}
            </Text>
          </Text>
          <ScrollArea.Autosize mah={150}>
            <List size="sm" spacing={2}>
              {names.slice(0, MAX_LISTED).map((n, i) => (
                <List.Item key={i}>{n}</List.Item>
              ))}
            </List>
            {names.length > MAX_LISTED && (
              <Text size="sm" c="dimmed">
                {t('외 {count}개', { count: formatCount(names.length - MAX_LISTED) })}
              </Text>
            )}
          </ScrollArea.Autosize>
        </div>

        <Group align="flex-end" gap="xs">
          <TextInput
            style={{ flex: 1 }}
            label={t('저장할 폴더')}
            value={destDir}
            onChange={(e) => setDestDir(e.currentTarget.value)}
            placeholder="C:\Users\...\Downloads"
          />
          <Button variant="default" leftSection={<IconFolderOpen size={16} />} onClick={chooseDest}>
            {t('찾기')}
          </Button>
        </Group>

        <Radio.Group
          label={t('같은 이름이 이미 있으면')}
          value={conflict}
          onChange={(v) => setConflict(v as Conflict)}
        >
          <Group mt={6} gap="lg">
            <Radio value={Conflict.ConflictOverwrite} label={t('덮어쓰기')} />
            <Radio value={Conflict.ConflictSkip} label={t('건너뛰기')} />
            <Radio value={Conflict.ConflictRename} label={t('이름 바꿔 저장 (예: 파일 (1).txt)')} />
          </Group>
        </Radio.Group>

        <Group justify="flex-end" gap="xs">
          <Button variant="subtle" onClick={onClose}>
            {t('취소')}
          </Button>
          <Button onClick={start} loading={starting} disabled={!destDir.trim()}>
            {t('다운로드 시작')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
