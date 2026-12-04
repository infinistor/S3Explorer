import { useEffect, useState } from 'react';
import {
  ActionIcon,
  Alert,
  Button,
  Checkbox,
  CopyButton,
  Group,
  Loader,
  Modal,
  SegmentedControl,
  Stack,
  Text,
  Textarea,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCheck, IconCopy, IconPlus, IconTrash } from '@tabler/icons-react';

import { ObjectService, type Metadata, type Tag } from '../../api';
import { errorMessage, isCancelError } from '../../lib/errors';
import { formatDate } from '../../lib/format';
import { t, tk } from '../../i18n';

export interface ObjectRef {
  profileId: string;
  bucket: string;
  key: string;
}

function baseName(key: string) {
  return key.slice(key.lastIndexOf('/') + 1);
}

export interface KV {
  key: string;
  value: string;
}

// 키·값 목록 편집기 (메타데이터·태그 공용)
export function KVEditor({
  rows,
  onChange,
  keyLabel,
  max,
  keyPrefix,
}: {
  rows: KV[];
  onChange: (rows: KV[]) => void;
  keyLabel: string;
  max?: number;
  keyPrefix?: string;
}) {
  const set = (i: number, patch: Partial<KV>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <Stack gap={6}>
      {rows.map((r, i) => (
        <Group key={i} gap="xs" wrap="nowrap" align="flex-start">
          <TextInput
            style={{ flex: 1 }}
            size="xs"
            placeholder={keyLabel}
            leftSection={keyPrefix ? <Text size="xs" c="dimmed">{keyPrefix}</Text> : undefined}
            leftSectionWidth={keyPrefix ? 84 : undefined}
            value={r.key}
            onChange={(e) => set(i, { key: e.currentTarget.value })}
          />
          <TextInput
            style={{ flex: 1 }}
            size="xs"
            placeholder={t('값')}
            value={r.value}
            onChange={(e) => set(i, { value: e.currentTarget.value })}
          />
          <ActionIcon variant="subtle" color="gray" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label={t('행 삭제')}>
            <IconTrash size={14} />
          </ActionIcon>
        </Group>
      ))}
      <Group>
        <Button
          size="compact-xs"
          variant="subtle"
          leftSection={<IconPlus size={12} />}
          disabled={max !== undefined && rows.length >= max}
          onClick={() => onChange([...rows, { key: '', value: '' }])}
        >
          {t('추가')}
        </Button>
        {max !== undefined && (
          <Text size="xs" c="dimmed">
            {t('최대 {count}개', { count: max })}
          </Text>
        )}
      </Group>
    </Stack>
  );
}

const META_KEY_RE = /^[A-Za-z0-9._-]+$/;

// 메타데이터(Content-Type 등 + x-amz-meta-*) 편집
export function MetadataModal({
  target,
  onClose,
  onSaved,
}: {
  target: ObjectRef | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [md, setMd] = useState<Metadata | null>(null);
  const [rows, setRows] = useState<KV[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setMd(null);
    setError(null);
    if (!target) return;
    const call = ObjectService.GetMetadata(target.profileId, target.bucket, target.key);
    call
      .then((m) => {
        setMd(m);
        setRows(Object.entries(m.userMetadata ?? {}).map(([key, value]) => ({ key, value: value ?? "" })));
      })
      .catch((err) => {
        if (!isCancelError(err)) setError(errorMessage(err));
      });
    return () => {
      void call.cancel();
    };
  }, [target]);

  if (!target) return null;
  const field = (k: keyof Metadata, label: string, placeholder?: string) => (
    <TextInput
      size="xs"
      label={label}
      placeholder={placeholder}
      value={(md?.[k] as string) ?? ''}
      onChange={(e) => md && setMd({ ...md, [k]: e.currentTarget.value })}
    />
  );

  const badKey = rows.find((r) => r.key && !META_KEY_RE.test(r.key));
  const dupKey = rows.find((r, i) => r.key && rows.findIndex((x) => x.key.toLowerCase() === r.key.toLowerCase()) !== i);

  const save = async () => {
    if (!md) return;
    setBusy(true);
    setError(null);
    try {
      const userMetadata: Record<string, string> = {};
      for (const r of rows) if (r.key.trim()) userMetadata[r.key.trim()] = r.value;
      await ObjectService.UpdateMetadata(target.profileId, target.bucket, target.key, { ...md, userMetadata });
      notifications.show({ color: 'green', message: t('메타데이터를 저장했습니다') });
      onSaved?.();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>{t('메타데이터 편집 · {name}', { name: baseName(target.key) })}</Text>} size="lg">
      {!md && !error && <Loader size="sm" />}
      {md && (
        <Stack gap="xs">
          <Group grow>
            {field('contentType', 'Content-Type', 'application/octet-stream')}
            {field('cacheControl', 'Cache-Control', 'max-age=3600')}
          </Group>
          <Group grow>
            {field('contentDisposition', 'Content-Disposition', t('inline 또는 attachment'))}
            {field('contentEncoding', 'Content-Encoding', 'gzip')}
          </Group>
          <Group grow>
            {field('contentLanguage', 'Content-Language', 'ko-KR')}
            {field('expires', 'Expires', 'Mon, 02 Jan 2006 15:04:05 GMT')}
          </Group>
          <Text size="sm" fw={500} mt={4}>
            {t('사용자 메타데이터')}
          </Text>
          <KVEditor rows={rows} onChange={setRows} keyLabel={t('키 (영문·숫자·-_.)')} keyPrefix="x-amz-meta-" />
          {badKey && (
            <Text size="xs" c="red">
              {t('키 "{key}"에는 영문·숫자·-_. 만 쓸 수 있습니다', { key: badKey.key })}
            </Text>
          )}
          {dupKey && (
            <Text size="xs" c="red">
              {t('키 "{key}"가 중복됩니다 (대소문자 구분 없음)', { key: dupKey.key })}
            </Text>
          )}
          <Text size="xs" c="dimmed">
            {t('S3는 속성만 따로 바꿀 수 없어 객체를 자기 자신으로 복사합니다. 수정일이 바뀌고, 버전 관리가 켜진 버킷에서는 새 버전이 생깁니다.')}
          </Text>
        </Stack>
      )}
      {error && (
        <Alert color="red" mt="sm">
          {error}
        </Alert>
      )}
      <Group justify="flex-end" gap="xs" mt="md">
        <Button variant="subtle" onClick={onClose}>
          {t('취소')}
        </Button>
        <Button onClick={save} loading={busy} disabled={!md || !!badKey || !!dupKey}>
          {t('저장')}
        </Button>
      </Group>
    </Modal>
  );
}

// 태그 편집 (최대 10개)
export function TagsModal({
  target,
  onClose,
  onSaved,
}: {
  target: ObjectRef | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [rows, setRows] = useState<KV[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setRows(null);
    setError(null);
    if (!target) return;
    const call = ObjectService.GetTags(target.profileId, target.bucket, target.key);
    call
      .then((tags) => setRows((tags ?? []).map((tg) => ({ key: tg.key, value: tg.value }))))
      .catch((err) => {
        if (!isCancelError(err)) setError(errorMessage(err));
      });
    return () => {
      void call.cancel();
    };
  }, [target]);

  if (!target) return null;
  const dup = rows?.find((r, i) => r.key && rows.findIndex((x) => x.key === r.key) !== i);

  const save = async () => {
    if (!rows) return;
    setBusy(true);
    setError(null);
    try {
      const tags: Tag[] = rows.filter((r) => r.key.trim()).map((r) => ({ key: r.key.trim(), value: r.value }));
      await ObjectService.PutTags(target.profileId, target.bucket, target.key, tags);
      notifications.show({ color: 'green', message: t('태그를 저장했습니다') });
      onSaved?.();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>{t('태그 편집 · {name}', { name: baseName(target.key) })}</Text>} size="lg">
      {rows === null && !error && <Loader size="sm" />}
      {rows && <KVEditor rows={rows} onChange={setRows} keyLabel={t('키')} max={10} />}
      {dup && (
        <Text size="xs" c="red" mt={4}>
          {t('키 "{key}"가 중복됩니다', { key: dup.key })}
        </Text>
      )}
      {error && (
        <Alert color="red" mt="sm">
          {error}
        </Alert>
      )}
      <Group justify="flex-end" gap="xs" mt="md">
        <Button variant="subtle" onClick={onClose}>
          {t('취소')}
        </Button>
        <Button onClick={save} loading={busy} disabled={!rows || !!dup}>
          {t('저장')}
        </Button>
      </Group>
    </Modal>
  );
}

const EXPIRY: { value: string; label: string; seconds: number }[] = [
  { value: '15m', label: tk('15분'), seconds: 15 * 60 },
  { value: '1h', label: tk('1시간'), seconds: 3600 },
  { value: '1d', label: tk('1일'), seconds: 86400 },
  { value: '7d', label: tk('7일 (최대)'), seconds: 7 * 86400 },
];

// Presigned URL 만들기
export function PresignModal({ target, onClose }: { target: ObjectRef | null; onClose: () => void }) {
  const [expiry, setExpiry] = useState('1h');
  const [attachment, setAttachment] = useState(false);
  const [url, setUrl] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setUrl('');
    setError(null);
  }, [target, expiry, attachment]);

  if (!target) return null;

  const generate = async () => {
    const sec = EXPIRY.find((e) => e.value === expiry)!.seconds;
    setBusy(true);
    setError(null);
    try {
      const u = await ObjectService.Presign(target.profileId, target.bucket, target.key, sec, attachment);
      setUrl(u);
      setExpiresAt(formatDate(new Date(Date.now() + sec * 1000).toISOString()));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>{t('공유 URL 만들기 · {name}', { name: baseName(target.key) })}</Text>} size="lg">
      <Stack gap="sm">
        <div>
          <Text size="sm" fw={500} mb={4}>
            {t('유효 기간')}
          </Text>
          <SegmentedControl fullWidth value={expiry} onChange={setExpiry} data={EXPIRY.map(({ value, label }) => ({ value, label: t(label) }))} />
        </div>
        <Checkbox
          label={t('브라우저에서 열지 않고 바로 내려받게 하기 (Content-Disposition: attachment)')}
          checked={attachment}
          onChange={(e) => setAttachment(e.currentTarget.checked)}
        />
        <Group justify="flex-end">
          <Button onClick={generate} loading={busy}>
            {t('URL 만들기')}
          </Button>
        </Group>
        {url && (
          <Stack gap={4}>
            <Group justify="space-between">
              <Text size="sm" fw={500}>
                URL{' '}
                <Text span size="xs" c="dimmed">
                  {t('({time}까지 유효)', { time: expiresAt })}
                </Text>
              </Text>
              <CopyButton value={url} timeout={1500}>
                {({ copied, copy }) => (
                  <Tooltip label={copied ? t('복사됨') : t('클립보드에 복사')}>
                    <Button
                      size="compact-sm"
                      variant="light"
                      color={copied ? 'teal' : undefined}
                      leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                      onClick={copy}
                    >
                      {copied ? t('복사됨') : t('복사')}
                    </Button>
                  </Tooltip>
                )}
              </CopyButton>
            </Group>
            <Textarea value={url} readOnly autosize minRows={2} maxRows={5} styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 12 } }} />
            <Text size="xs" c="dimmed">
              {t('이 URL을 가진 사람은 누구나 만료 전까지 객체를 내려받을 수 있습니다. 연결의 자격 증명이 임시 자격 증명이면 그 만료 시각에 URL도 함께 만료됩니다.')}
            </Text>
          </Stack>
        )}
        {error && <Alert color="red">{error}</Alert>}
      </Stack>
    </Modal>
  );
}
