import { useEffect, useState } from 'react';
import { Alert, Button, Group, List, Modal, Radio, Select, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';

import { BrowserService, Conflict, TransferService } from '../../api';
import { errorMessage, isCancelError } from '../../lib/errors';
import { useSettings } from '../../stores/settings';
import { useTransfers } from '../../stores/transfers';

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
  const [buckets, setBuckets] = useState<string[]>([]);
  const [bucket, setBucket] = useState('');
  const [folder, setFolder] = useState('');
  const [conflict, setConflict] = useState<Conflict>(Conflict.ConflictOverwrite);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setBucket(target.bucket);
    setFolder(target.prefix);
    setConflict(defaultConflict || Conflict.ConflictOverwrite);
    setError(null);
    const call = BrowserService.ListBuckets(target.profileId);
    call
      .then((bs) => setBuckets((bs ?? []).map((b) => b.name)))
      .catch((err) => {
        if (!isCancelError(err)) setBuckets([target.bucket]);
      });
    return () => {
      void call.cancel();
    };
  }, [target, defaultConflict]);

  if (!target) return null;
  const verb = target.move ? '이동' : '복사';
  const dstPrefix = normalizeFolder(folder);
  const sameLocation = bucket === target.bucket && dstPrefix === target.prefix;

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
      });
      setPanelOpen(true);
      notifications.show({ message: `${verb}를 시작했습니다. 진행 상황은 아래 전송 패널에서 볼 수 있습니다.` });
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
            {verb}할 항목 {target.keys.length}개 <Text span size="xs" c="dimmed">(폴더는 하위 항목까지)</Text>
          </Text>
          <List size="sm" spacing={2}>
            {target.keys.slice(0, MAX_LISTED).map((k) => (
              <List.Item key={k}>{display(k, target.prefix)}</List.Item>
            ))}
          </List>
          {target.keys.length > MAX_LISTED && (
            <Text size="sm" c="dimmed">
              외 {target.keys.length - MAX_LISTED}개
            </Text>
          )}
        </div>

        <Group grow align="flex-start">
          <Select
            label="대상 버킷"
            data={buckets.length ? buckets : [target.bucket]}
            value={bucket}
            onChange={(v) => v && setBucket(v)}
            searchable
            allowDeselect={false}
          />
          <TextInput
            label="대상 폴더"
            description="비우면 버킷 맨 위. 없는 폴더는 새로 만들어집니다"
            placeholder="예: backup/2026/"
            value={folder}
            onChange={(e) => setFolder(e.currentTarget.value)}
          />
        </Group>
        <Text size="xs" c="dimmed">
          결과 위치: {bucket}/{dstPrefix}
          {target.keys.length === 1 ? display(target.keys[0], target.prefix) : '…'}
        </Text>

        <Radio.Group label="같은 이름이 이미 있으면" value={conflict} onChange={(v) => setConflict(v as Conflict)}>
          <Group mt={6} gap="lg">
            <Radio value={Conflict.ConflictOverwrite} label="덮어쓰기" />
            <Radio value={Conflict.ConflictSkip} label="건너뛰기" />
            <Radio value={Conflict.ConflictRename} label="이름 바꿔 저장" />
          </Group>
        </Radio.Group>

        {target.move && (
          <Text size="xs" c="dimmed">
            이동은 서버에서 복사한 뒤 원본을 삭제합니다. 복사에 실패한 항목의 원본은 그대로 남습니다.
          </Text>
        )}
        {sameLocation && <Alert color="yellow">원본과 같은 위치입니다. 다른 버킷이나 폴더를 지정하세요.</Alert>}
        {error && <Alert color="red">{error}</Alert>}

        <Group justify="flex-end" gap="xs">
          <Button variant="subtle" onClick={onClose}>
            취소
          </Button>
          <Button onClick={start} loading={busy} disabled={sameLocation}>
            {verb} 시작
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
