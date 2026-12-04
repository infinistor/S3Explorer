import { useEffect, useState } from 'react';
import { Alert, Button, Group, List, Modal, Radio, ScrollArea, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';

import { TransferService } from '../../api';
import { errorMessage } from '../../lib/errors';
import { formatCount } from '../../lib/format';
import { useTransfers } from '../../stores/transfers';
import { t, tk } from '../../i18n';

export interface StorageClassTarget {
  profileId: string;
  bucket: string;
  keys: string[];
  /** 파일 하나만 고른 경우 현재 클래스 */
  current?: string;
}

const CUSTOM = '__custom__';
const MAX_LISTED = 6;

// AWS S3 스토리지 클래스. 호환 스토리지는 지원하는 값이 다를 수 있어 직접 입력도 받는다.
const CLASSES: { value: string; label: string; note: string }[] = [
  { value: 'STANDARD', label: 'STANDARD', note: tk('기본. 자주 읽는 데이터') },
  { value: 'INTELLIGENT_TIERING', label: 'INTELLIGENT_TIERING', note: tk('접근 빈도에 따라 자동으로 계층 이동') },
  { value: 'STANDARD_IA', label: 'STANDARD_IA', note: tk('가끔 읽는 데이터. 최소 30일 보관·조회 요금') },
  { value: 'ONEZONE_IA', label: 'ONEZONE_IA', note: tk('단일 가용 영역. 최소 30일 보관·조회 요금') },
  { value: 'GLACIER_IR', label: 'GLACIER_IR', note: tk('보관용이지만 즉시 읽기 가능. 최소 90일 보관') },
  { value: 'GLACIER', label: 'GLACIER (Flexible Retrieval)', note: tk('읽으려면 먼저 복원 필요(수 분~수 시간). 최소 90일 보관') },
  { value: 'DEEP_ARCHIVE', label: 'DEEP_ARCHIVE', note: tk('읽으려면 먼저 복원 필요(최대 48시간). 최소 180일 보관') },
];

const ARCHIVE = new Set(['GLACIER', 'DEEP_ARCHIVE']);

function baseName(key: string) {
  const k = key.endsWith('/') ? key.slice(0, -1) : key;
  return k.slice(k.lastIndexOf('/') + 1) + (key.endsWith('/') ? '/' : '');
}

interface Props {
  target: StorageClassTarget | null;
  onClose: () => void;
}

/** 선택한 객체·폴더의 스토리지 클래스를 바꾼다 (같은 키에 서버 측 복사) */
export function StorageClassModal({ target, onClose }: Props) {
  const setPanelOpen = useTransfers((s) => s.setPanelOpen);
  const [choice, setChoice] = useState('STANDARD_IA');
  const [custom, setCustom] = useState('');
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    if (!target) return;
    const cur = target.current || 'STANDARD';
    // 현재와 다른 값 중 흔히 쓰는 것을 기본으로 고른다
    setChoice(cur === 'STANDARD_IA' ? 'STANDARD' : 'STANDARD_IA');
    setCustom('');
  }, [target]);

  if (!target) return null;
  const value = (choice === CUSTOM ? custom : choice).trim().toUpperCase();
  const folders = target.keys.filter((k) => k.endsWith('/')).length;
  const same = !!target.current && value === target.current && folders === 0;

  const start = async () => {
    setStarting(true);
    try {
      await TransferService.StartStorageClass({
        profileId: target.profileId,
        bucket: target.bucket,
        keys: target.keys,
        storageClass: value,
      });
      setPanelOpen(true);
      onClose();
    } catch (err) {
      notifications.show({ color: 'red', title: t('스토리지 클래스 변경을 시작하지 못했습니다'), message: errorMessage(err) });
    } finally {
      setStarting(false);
    }
  };

  return (
    <Modal opened onClose={onClose} size="lg" title={<Text fw={600}>{t('스토리지 클래스 변경')}</Text>}>
      <Stack gap="sm">
        <div>
          <Text size="sm" fw={500} mb={4}>
            {t('대상 {count}개', { count: formatCount(target.keys.length) })}
            {folders > 0 && (
              <Text span size="xs" c="dimmed">
                {' '}
                {t('(폴더는 하위 객체까지 모두 변경)')}
              </Text>
            )}
            {target.current && (
              <Text span size="xs" c="dimmed">
                {' '}
                · {t('현재 {value}', { value: target.current })}
              </Text>
            )}
          </Text>
          <ScrollArea.Autosize mah={110}>
            <List size="sm" spacing={2}>
              {target.keys.slice(0, MAX_LISTED).map((k) => (
                <List.Item key={k}>{baseName(k)}</List.Item>
              ))}
            </List>
            {target.keys.length > MAX_LISTED && (
              <Text size="sm" c="dimmed">
                {t('외 {count}개', { count: formatCount(target.keys.length - MAX_LISTED) })}
              </Text>
            )}
          </ScrollArea.Autosize>
        </div>

        <Radio.Group label={t('바꿀 클래스')} value={choice} onChange={setChoice}>
          <Stack gap={6} mt={6}>
            {CLASSES.map((c) => (
              <Radio
                key={c.value}
                value={c.value}
                label={c.label}
                description={t(c.note)}
                disabled={c.value === target.current && folders === 0}
              />
            ))}
            <Radio value={CUSTOM} label={t('직접 입력')} description={t('S3 호환 스토리지가 쓰는 클래스 이름')} />
          </Stack>
        </Radio.Group>
        {choice === CUSTOM && (
          <TextInput
            placeholder={t('예: COLD')}
            value={custom}
            onChange={(e) => setCustom(e.currentTarget.value)}
            data-autofocus
          />
        )}

        {ARCHIVE.has(value) && (
          <Alert color="orange">
            {t('{value}로 바꾼 객체는 바로 다운로드·복사할 수 없고, 먼저 복원(Restore)해야 합니다.', { value })}
          </Alert>
        )}
        <Text size="xs" c="dimmed">
          {t('객체를 같은 키에 다시 복사해 클래스를 바꿉니다. 메타데이터·암호화 설정은 유지되고 수정 시각은 바뀝니다. 버전 관리가 켜진 버킷에서는 새 버전이 생깁니다. 이미 같은 클래스인 객체는 건너뜁니다.')}
        </Text>

        <Group justify="flex-end" gap="xs">
          <Button variant="subtle" onClick={onClose}>
            {t('취소')}
          </Button>
          <Button onClick={start} loading={starting} disabled={!value || same}>
            {t('변경 시작')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
