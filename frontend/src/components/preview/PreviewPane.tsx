// 객체 미리보기: 상세 정보 패널 위쪽 칸과 큰 창(Space)에서 함께 쓴다.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActionIcon, Alert, Box, Button, Center, Code, Group, Loader, Modal, ScrollArea, Stack, Text, Tooltip } from '@mantine/core';
import { IconArrowsMaximize, IconEye } from '@tabler/icons-react';

import { ObjectService, PreviewMode } from '../../api';
import { errorMessage, isCancelError } from '../../lib/errors';
import { formatBytes } from '../../lib/format';
import { useSettings } from '../../stores/settings';
import { Section } from '../InfoParts';
import {
  MAX_LIMIT,
  TEXT_LIMIT,
  base64ToBytes,
  baseName,
  cacheGet,
  cacheKey,
  cachePut,
  decodeText,
  mimeFor,
  previewKind,
  type Loaded,
  type PreviewKind,
  type PreviewTarget,
} from './model';
import { t } from '../../i18n';

interface PaneProps {
  target: PreviewTarget;
  /** 큰 창: 더 크게 그리고, 설정과 관계없이 바로 받는다 */
  large?: boolean;
  /** 바뀌면 캐시를 쓰지 않고 다시 받는다 (패널 새로고침) */
  refreshKey?: number;
  /** 패널에서 이미지를 누르면 큰 창으로 */
  onLarge?: () => void;
}

/** 대상이 바뀌면 상태가 처음으로 돌아가도록 key를 대상으로 주고 쓴다 */
function PreviewPane({ target, large = false, refreshKey = 0, onLarge }: PaneProps) {
  const settings = useSettings((s) => s.settings);
  const limitBytes = (settings.previewLimitMiB || 20) << 20;

  const [requested, setRequested] = useState(large || settings.previewMode !== PreviewMode.PreviewManual);
  const [asText, setAsText] = useState(false); // 모르는 형식을 텍스트로 보기
  const [expanded, setExpanded] = useState(false); // 텍스트를 한도까지 더 받기
  const [force, setForce] = useState(false); // 한도를 넘는 이미지·PDF도 받기
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const firstRefresh = useRef(refreshKey);

  const kind: PreviewKind = asText ? 'text' : previewKind(target.key);
  const whole = kind !== 'text';
  const limit = kind === 'text' ? (expanded ? Math.max(limitBytes, TEXT_LIMIT) : TEXT_LIMIT) : force ? MAX_LIMIT : limitBytes;

  useEffect(() => {
    if (!requested || kind === 'none') return;
    const ck = cacheKey(target, limit, whole);
    const cached = refreshKey === firstRefresh.current ? cacheGet(ck) : undefined;
    if (cached) {
      setLoaded(cached);
      setError(null);
      return;
    }
    setLoaded(null);
    setError(null);
    let call: ReturnType<typeof ObjectService.GetPreview> | null = null;
    // 방향키로 빠르게 지나갈 때는 받지 않도록 잠시 기다린다 (목록 선택 자체도 0.2초 늦게 반영됨)
    const timer = window.setTimeout(
      () => {
        call = ObjectService.GetPreview(target.profileId, target.bucket, target.key, limit, whole);
        call
          .then((p) => {
            const v: Loaded = { preview: p, bytes: base64ToBytes(p.data), at: Date.now() };
            v.preview.data = null; // base64 문자열은 더 들고 있지 않는다
            if (!p.tooLarge) cachePut(ck, v);
            setLoaded(v);
          })
          .catch((err) => {
            if (!isCancelError(err)) setError(errorMessage(err));
          });
      },
      large ? 0 : 150,
    );
    return () => {
      window.clearTimeout(timer);
      void call?.cancel();
    };
  }, [target.profileId, target.bucket, target.key, limit, whole, requested, kind, refreshKey, large]);

  const maxH = large ? '75vh' : 280;

  if (kind === 'none') {
    return (
      <Stack gap={6} align="flex-start">
        <Text size="sm" c="dimmed">
          {t('미리보기를 지원하지 않는 형식입니다.')}
        </Text>
        <Button size="compact-xs" variant="light" onClick={() => setAsText(true)}>
          {t('텍스트로 보기')}
        </Button>
      </Stack>
    );
  }
  if (!requested) {
    return (
      <Button size="compact-sm" variant="light" leftSection={<IconEye size={14} />} onClick={() => setRequested(true)}>
        {t('미리보기')}
      </Button>
    );
  }
  if (error) {
    return (
      <Alert color="red" p="xs">
        {error}
      </Alert>
    );
  }
  if (!loaded) {
    return (
      <Group gap="xs">
        <Loader size="xs" />
        <Text size="sm" c="dimmed">
          {t('미리보기를 받는 중…')}
        </Text>
      </Group>
    );
  }

  const p = loaded.preview;
  if (p.tooLarge) {
    const tooBig = p.size > MAX_LIMIT;
    return (
      <Stack gap={6} align="flex-start">
        <Text size="sm" c="dimmed">
          {tooBig
            ? t('파일이 커서({size}) 미리볼 수 없습니다. 최대 {max}까지 볼 수 있습니다.', { size: formatBytes(p.size), max: formatBytes(MAX_LIMIT) })
            : t('파일이 {size}라 바로 받지 않았습니다. (자동 미리보기 한도 {limit} MiB)', { size: formatBytes(p.size), limit: settings.previewLimitMiB })}
        </Text>
        {!tooBig && (
          <Button size="compact-xs" variant="light" onClick={() => setForce(true)}>
            {t('그래도 보기 ({size} 받음)', { size: formatBytes(p.size) })}
          </Button>
        )}
      </Stack>
    );
  }
  if (loaded.bytes.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        {t('빈 파일입니다.')}
      </Text>
    );
  }

  if (kind === 'image') return <ImageView loaded={loaded} target={target} maxH={maxH} onClick={onLarge} />;
  if (kind === 'pdf') return <BlobFrame loaded={loaded} target={target} height={large ? '75vh' : 360} />;
  return (
    <TextView
      loaded={loaded}
      maxH={maxH}
      canExpand={!expanded && p.truncated && limitBytes > TEXT_LIMIT}
      onExpand={() => setExpanded(true)}
      expandBytes={Math.min(p.size, limitBytes)}
    />
  );
}

function useBlobUrl(loaded: Loaded, type: string): string {
  const url = useMemo(() => URL.createObjectURL(new Blob([loaded.bytes as BlobPart], { type })), [loaded, type]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return url;
}

function ImageView({ loaded, target, maxH, onClick }: { loaded: Loaded; target: PreviewTarget; maxH: number | string; onClick?: () => void }) {
  const url = useBlobUrl(loaded, mimeFor(target.key, 'image', loaded.preview.contentType));
  const [dims, setDims] = useState<string>('');
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <Text size="sm" c="dimmed">
        {t('이미지를 표시할 수 없습니다. 손상되었거나 이 화면이 지원하지 않는 형식입니다.')}
      </Text>
    );
  }
  return (
    <Stack gap={4}>
      <Center
        style={{
          borderRadius: 4,
          // 투명한 부분이 보이도록 체크무늬 배경
          background: 'repeating-conic-gradient(var(--mantine-color-default-hover) 0% 25%, transparent 0% 50%) 50% / 16px 16px',
          cursor: onClick ? 'zoom-in' : undefined,
        }}
        onClick={onClick}
      >
        <img
          src={url}
          alt={baseName(target.key)}
          style={{ maxWidth: '100%', maxHeight: maxH, objectFit: 'contain', display: 'block' }}
          onLoad={(e) => setDims(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)}
          onError={() => setFailed(true)}
        />
      </Center>
      <Text size="xs" c="dimmed">
        {[dims, formatBytes(loaded.preview.size)].filter(Boolean).join(' · ')}
      </Text>
    </Stack>
  );
}

function BlobFrame({ loaded, target, height }: { loaded: Loaded; target: PreviewTarget; height: number | string }) {
  const url = useBlobUrl(loaded, mimeFor(target.key, 'pdf', loaded.preview.contentType));
  return <iframe src={url} title={baseName(target.key)} style={{ width: '100%', height, border: 0, borderRadius: 4 }} />;
}

function TextView({
  loaded,
  maxH,
  canExpand,
  onExpand,
  expandBytes,
}: {
  loaded: Loaded;
  maxH: number | string;
  canExpand: boolean;
  onExpand: () => void;
  expandBytes: number;
}) {
  const decoded = useMemo(() => decodeText(loaded.bytes), [loaded]);
  const p = loaded.preview;
  if (decoded.binary) {
    return (
      <Text size="sm" c="dimmed">
        {t('텍스트가 아닌 내용이라 표시하지 않습니다.')}
      </Text>
    );
  }
  return (
    <Stack gap={4}>
      <ScrollArea.Autosize mah={maxH} type="auto" offsetScrollbars>
        <Code block style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: 12 }}>
          {decoded.text}
        </Code>
      </ScrollArea.Autosize>
      <Group gap={4} justify="space-between">
        <Text size="xs" c="dimmed">
          {decoded.encoding}
          {' · '}
          {p.truncated
            ? t('앞부분 {shown}만 표시 (전체 {total})', { shown: formatBytes(loaded.bytes.length), total: formatBytes(p.size) })
            : formatBytes(p.size)}
        </Text>
        {canExpand && (
          <Button size="compact-xs" variant="subtle" onClick={onExpand}>
            {t('더 보기 ({size}까지)', { size: formatBytes(expandBytes) })}
          </Button>
        )}
      </Group>
    </Stack>
  );
}

const targetId = (pt: PreviewTarget) => `${pt.profileId}\n${pt.bucket}\n${pt.key}`;

/** 상세 정보 패널 위쪽의 미리보기 칸 */
export function PreviewSection({ target, refreshKey, onLarge }: { target: PreviewTarget; refreshKey: number; onLarge?: () => void }) {
  return (
    <Section
      title={t('미리보기')}
      action={
        onLarge && (
          <Tooltip label={t('크게 보기 (Space)')}>
            <ActionIcon variant="subtle" color="gray" size="sm" onClick={onLarge} aria-label={t('크게 보기')}>
              <IconArrowsMaximize size={14} />
            </ActionIcon>
          </Tooltip>
        )
      }
    >
      <PreviewPane key={targetId(target)} target={target} refreshKey={refreshKey} onLarge={onLarge} />
    </Section>
  );
}

/** 큰 미리보기 창 (Space, 우클릭 메뉴, 패널의 크게 보기) */
export function PreviewModal({ target, onClose }: { target: PreviewTarget | null; onClose: () => void }) {
  return (
    <Modal
      opened={!!target}
      onClose={onClose}
      size="90%"
      centered
      title={
        <Text fw={600} truncate="end">
          {t('미리보기')} · {target ? baseName(target.key) : ''}
        </Text>
      }
    >
      <Box mih={200}>{target && <PreviewPane key={targetId(target)} target={target} large />}</Box>
    </Modal>
  );
}
