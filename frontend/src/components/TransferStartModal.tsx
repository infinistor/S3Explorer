import { useEffect, useState } from 'react';
import {
  Button,
  Code,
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
import { useSettings } from '../stores/settings';
import { useTransfers } from '../stores/transfers';

// 업로드·다운로드 시작 전 확인 대화상자에 넘기는 요청
export type PendingTransfer =
  | { kind: 'upload'; profileId: string; bucket: string; prefix: string; paths: string[] }
  | { kind: 'download'; profileId: string; bucket: string; basePrefix: string; keys: string[]; versionId?: string };

const MAX_LISTED = 8;

function baseName(p: string): string {
  const t = p.replace(/[\\/]+$/, '');
  const i = Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\'));
  return i >= 0 ? t.slice(i + 1) : t;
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

  const names =
    pending.kind === 'upload' ? pending.paths.map(baseName) : pending.keys.map((k) => baseName(k) + (k.endsWith('/') ? '/' : ''));
  const target =
    pending.kind === 'upload' ? `${pending.bucket}/${pending.prefix}` : destDir || '(저장할 폴더를 선택하세요)';

  const chooseDest = async () => {
    try {
      const dir = await pickDirectory('저장할 폴더 선택');
      if (dir) setDestDir(dir);
    } catch (err) {
      notifications.show({ color: 'red', message: errorMessage(err) });
    }
  };

  const start = async () => {
    setStarting(true);
    try {
      if (pending.kind === 'upload') {
        await TransferService.StartUpload({
          profileId: pending.profileId,
          bucket: pending.bucket,
          prefix: pending.prefix,
          paths: pending.paths,
          conflict,
        });
      } else {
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
      }
      setPanelOpen(true);
      onClose();
    } catch (err) {
      notifications.show({ color: 'red', title: '전송을 시작하지 못했습니다', message: errorMessage(err) });
    } finally {
      setStarting(false);
    }
  };

  const isUpload = pending.kind === 'upload';
  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>{isUpload ? '업로드' : '다운로드'}</Text>} size="lg">
      <Stack gap="md">
        <div>
          <Text size="sm" fw={500} mb={4}>
            {isUpload ? `올릴 항목 ${names.length}개` : `받을 항목 ${names.length}개`}
            <Text span size="xs" c="dimmed">
              {' '}
              {!isUpload && pending.versionId ? `(버전 ${pending.versionId})` : '(폴더는 하위 항목까지 모두 전송)'}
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
                외 {names.length - MAX_LISTED}개
              </Text>
            )}
          </ScrollArea.Autosize>
        </div>

        {isUpload ? (
          <div>
            <Text size="sm" fw={500} mb={4}>
              업로드 위치
            </Text>
            <Code block>{target}</Code>
          </div>
        ) : (
          <Group align="flex-end" gap="xs">
            <TextInput
              style={{ flex: 1 }}
              label="저장할 폴더"
              value={destDir}
              onChange={(e) => setDestDir(e.currentTarget.value)}
              placeholder="C:\Users\...\Downloads"
            />
            <Button variant="default" leftSection={<IconFolderOpen size={16} />} onClick={chooseDest}>
              찾기
            </Button>
          </Group>
        )}

        <Radio.Group
          label="같은 이름이 이미 있으면"
          value={conflict}
          onChange={(v) => setConflict(v as Conflict)}
        >
          <Group mt={6} gap="lg">
            <Radio value={Conflict.ConflictOverwrite} label="덮어쓰기" />
            <Radio value={Conflict.ConflictSkip} label="건너뛰기" />
            <Radio value={Conflict.ConflictRename} label="이름 바꿔 저장 (예: 파일 (1).txt)" />
          </Group>
        </Radio.Group>
        {isUpload && conflict !== Conflict.ConflictOverwrite && (
          <Text size="xs" c="dimmed">
            파일마다 존재 여부를 확인하므로 파일이 많으면 시작이 조금 느려질 수 있습니다.
          </Text>
        )}

        <Group justify="flex-end" gap="xs">
          <Button variant="subtle" onClick={onClose}>
            취소
          </Button>
          <Button onClick={start} loading={starting} disabled={!isUpload && !destDir.trim()}>
            {isUpload ? '업로드 시작' : '다운로드 시작'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
