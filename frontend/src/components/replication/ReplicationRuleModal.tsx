import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Autocomplete, Button, Checkbox, Fieldset, Group, List, Modal, NumberInput, Stack, Text, TextInput } from '@mantine/core';
import { IconPlus } from '@tabler/icons-react';

import { DEST_CLASSES, emptyRule, validateRule, type RpRule } from './model';
import { t } from '../../i18n';

const LABEL_W = 170;

function Row({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <Group gap="sm" wrap="nowrap" align="flex-start">
      <Text size="sm" fw={500} w={LABEL_W} pt={6} style={{ flexShrink: 0 }}>
        {label}
      </Text>
      <Stack gap={2} style={{ flex: 1 }}>
        {children}
        {hint && (
          <Text size="xs" c="dimmed">
            {hint}
          </Text>
        )}
      </Stack>
    </Group>
  );
}

interface Props {
  /** null이면 닫힘. rule이 null이면 새 규칙 */
  open: { rule: RpRule | null } | null;
  others: RpRule[];
  /** 새 규칙의 기본 우선순위 */
  nextPriority: number;
  onClose: () => void;
  onSubmit: (rule: RpRule) => Promise<boolean>;
}

/** 복제 규칙 하나의 상세 설정 창 (ksan2 포털의 "복제 설정" 창 구성) */
export function ReplicationRuleModal({ open, others, nextPriority, onClose, onSubmit }: Props) {
  const [r, setR] = useState<RpRule>(() => emptyRule(1));
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setR(open.rule ? structuredClone(open.rule) : emptyRule(nextPriority));
    setErrors([]);
  }, [open, nextPriority]);

  if (!open) return null;
  const editing = !!open.rule;
  const set = (patch: Partial<RpRule>) => {
    setR((prev) => ({ ...prev, ...patch }));
    setErrors([]); // 입력을 바꾸면 이전 검사 결과를 지운다
  };
  const isArn = r.targetBucket.trim().startsWith('arn:');

  const submit = async () => {
    const errs = validateRule(r, others);
    setErrors(errs);
    if (errs.length) return;
    setSaving(true);
    try {
      if (await onSubmit(r)) onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal opened onClose={onClose} size={620} title={<Text fw={600}>{editing ? t('복제 규칙 변경 · {id}', { id: r.id }) : t('복제 규칙 추가')}</Text>}>
      <Stack gap="md">
        <Row label="Id" hint={editing ? t('규칙 이름은 바꿀 수 없습니다.') : undefined}>
          <TextInput value={r.id} readOnly={editing} onChange={(e) => set({ id: e.currentTarget.value })} data-autofocus={!editing || undefined} />
        </Row>
        <Row label={t('상태')}>
          <Checkbox mt={6} label={t('사용')} checked={r.enabled} onChange={(e) => set({ enabled: e.currentTarget.checked })} />
        </Row>
        <Row label={t('우선순위')} hint={t('규칙끼리 대상이 겹치면 숫자가 큰 규칙이 먼저 적용됩니다. 규칙마다 달라야 합니다.')}>
          <NumberInput w={160} min={0} allowDecimal={false} value={r.priority} onChange={(v) => set({ priority: v === '' ? '' : Number(v) })} />
        </Row>

        <Fieldset legend={t('범위')}>
          <Stack gap="sm">
            <Text size="xs" c="dimmed">
              {t('모두 비우면 버킷 전체 객체를 복제합니다.')}
            </Text>
            <Row label={t('접두어')}>
              <TextInput placeholder={t('예: docs/')} value={r.prefix} onChange={(e) => set({ prefix: e.currentTarget.value })} />
            </Row>
            <Fieldset legend="Tags" variant="filled" p="xs">
              <Stack gap={6}>
                {r.tags.map((it, i) => (
                  <Group key={i} gap="xs" wrap="nowrap">
                    <TextInput
                      style={{ flex: 1 }}
                      placeholder={t('키')}
                      value={it.key}
                      onChange={(e) => {
                        const v = e.currentTarget.value;
                        set({ tags: r.tags.map((x, j) => (j === i ? { ...x, key: v } : x)) });
                      }}
                    />
                    <TextInput
                      style={{ flex: 1 }}
                      placeholder={t('값')}
                      value={it.value}
                      onChange={(e) => {
                        const v = e.currentTarget.value;
                        set({ tags: r.tags.map((x, j) => (j === i ? { ...x, value: v } : x)) });
                      }}
                    />
                    <Button size="xs" variant="default" onClick={() => set({ tags: r.tags.filter((_, j) => j !== i) })}>
                      {t('제거')}
                    </Button>
                  </Group>
                ))}
                <Group>
                  <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => set({ tags: [...r.tags, { key: '', value: '' }] })}>
                    {t('태그 추가')}
                  </Button>
                </Group>
              </Stack>
            </Fieldset>
          </Stack>
        </Fieldset>

        <Fieldset legend={t('대상')}>
          <Stack gap="sm">
            <Row label={t('버킷명')} hint={t('대상 버킷이 없거나 버전 관리가 켜져 있지 않으면 저장에 실패합니다. ARN 전체(arn:…)를 넣어도 됩니다.')}>
              <TextInput placeholder="destination-bucket" value={r.targetBucket} onChange={(e) => set({ targetBucket: e.currentTarget.value })} />
            </Row>
            <Row label={t('리전')} hint={isArn ? t('ARN을 직접 넣으면 리전 칸은 쓰지 않습니다.') : t('비우면 리전 없이 지정합니다. 다른 시스템으로의 복제는 스토리지에 따라 동작하지 않을 수 있습니다.')}>
              <TextInput placeholder={t('예: ap-northeast-2')} disabled={isArn} value={r.targetRegion} onChange={(e) => set({ targetRegion: e.currentTarget.value })} />
            </Row>
            <Row label={t('스토리지 클래스')} hint={t('비우면 원본 객체와 같은 클래스로 복제합니다.')}>
              <Autocomplete w={220} data={DEST_CLASSES} placeholder={t('원본과 같음')} value={r.storageClass} onChange={(v) => set({ storageClass: v })} />
            </Row>
          </Stack>
        </Fieldset>

        <Row label={t('삭제마커 동기화')}>
          <Checkbox
            mt={6}
            label={t('원본에서 삭제할 때 생긴 삭제 마커도 대상에 복제')}
            checked={r.deleteMarker}
            onChange={(e) => set({ deleteMarker: e.currentTarget.checked })}
          />
        </Row>

        {errors.length > 0 && (
          <Alert color="red" title={t('확인이 필요합니다')}>
            <List size="sm" spacing={2}>
              {errors.map((e) => (
                <List.Item key={e}>{e}</List.Item>
              ))}
            </List>
          </Alert>
        )}

        <Group gap="xs">
          <Button loading={saving} onClick={submit}>
            {t('저장')}
          </Button>
          <Button variant="default" onClick={onClose}>
            {t('취소')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
