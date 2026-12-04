import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Button, Checkbox, Fieldset, Group, List, Modal, Select, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';

import { FORMATS, OPTIONAL_FIELDS, emptyRule, validateRule, type InvRule } from './model';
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
  open: { rule: InvRule | null } | null;
  otherIds: string[];
  onClose: () => void;
  onSubmit: (rule: InvRule) => Promise<boolean>;
}

/** 인벤토리 설정 하나의 상세 창 (ksan2 포털의 "Inventory Rule" 창 구성) */
export function InventoryRuleModal({ open, otherIds, onClose, onSubmit }: Props) {
  const [r, setR] = useState<InvRule>(emptyRule);
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setR(open.rule ? structuredClone(open.rule) : emptyRule());
    setErrors([]);
  }, [open]);

  if (!open) return null;
  const editing = !!open.rule;
  const set = (patch: Partial<InvRule>) => {
    setR((prev) => ({ ...prev, ...patch }));
    setErrors([]);
  };
  const isArn = r.targetBucket.trim().startsWith('arn:');
  const toggleField = (f: string, on: boolean) => set({ fields: on ? [...r.fields, f] : r.fields.filter((x) => x !== f) });

  const submit = async () => {
    const errs = validateRule(r, otherIds);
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
    <Modal opened onClose={onClose} size={640} title={<Text fw={600}>{editing ? t('인벤토리 설정 변경 · {id}', { id: r.id }) : t('인벤토리 설정 추가')}</Text>}>
      <Stack gap="md">
        <Row label="Id" hint={editing ? t('이름은 바꿀 수 없습니다.') : t('영문·숫자와 . _ - 만 쓸 수 있습니다.')}>
          <TextInput value={r.id} readOnly={editing} onChange={(e) => set({ id: e.currentTarget.value })} data-autofocus={!editing || undefined} />
        </Row>
        <Row label={t('상태')}>
          <Checkbox mt={6} label={t('사용')} checked={r.enabled} onChange={(e) => set({ enabled: e.currentTarget.checked })} />
        </Row>

        <Fieldset legend={t('범위')}>
          <Stack gap="sm">
            <Row label={t('접두어')} hint={t('비우면 버킷 전체 객체가 대상입니다.')}>
              <TextInput placeholder={t('예: data/')} value={r.prefix} onChange={(e) => set({ prefix: e.currentTarget.value })} />
            </Row>
            <Row label={t('현재버전만')}>
              <Checkbox
                mt={6}
                label={t('현재 버전만 포함 (끄면 이전 버전도 포함)')}
                checked={r.currentOnly}
                onChange={(e) => set({ currentOnly: e.currentTarget.checked })}
              />
            </Row>
          </Stack>
        </Fieldset>

        <Fieldset legend={t('대상')}>
          <Stack gap="sm">
            <Row label={t('버킷명')} hint={t('인벤토리 파일을 저장할 버킷입니다. 이 버킷에 쓰기를 허용하는 버킷 정책이 필요할 수 있습니다. ARN 전체(arn:…)를 넣어도 됩니다.')}>
              <TextInput placeholder="inventory-bucket" value={r.targetBucket} onChange={(e) => set({ targetBucket: e.currentTarget.value })} />
            </Row>
            {!isArn && r.targetRegion && (
              <Row label={t('리전')}>
                <TextInput value={r.targetRegion} onChange={(e) => set({ targetRegion: e.currentTarget.value })} />
              </Row>
            )}
            <Row label={t('접두어')} hint={t('결과 파일은 <접두어>/<원본 버킷>/<Id>/ 아래에 저장됩니다.')}>
              <TextInput placeholder={t('예: inventory/')} value={r.targetPrefix} onChange={(e) => set({ targetPrefix: e.currentTarget.value })} />
            </Row>
            <Row label={t('형식')} hint={t('S3 호환 스토리지는 CSV만 지원하는 경우가 많습니다.')}>
              <Select w={160} data={FORMATS} value={r.format} allowDeselect={false} onChange={(v) => v && set({ format: v })} />
            </Row>
          </Stack>
        </Fieldset>

        <Row label={t('빈도')}>
          <Select
            w={160}
            data={[
              { value: 'Daily', label: t('매일') },
              { value: 'Weekly', label: t('매주') },
            ]}
            value={r.frequency}
            allowDeselect={false}
            onChange={(v) => v && set({ frequency: v })}
          />
        </Row>

        <Fieldset legend={t('추가 필드')}>
          <Text size="xs" c="dimmed" mb="xs">
            {t('버킷·키·버전 ID 외에 인벤토리 파일에 넣을 항목입니다.')}
          </Text>
          <SimpleGrid cols={2} spacing={6} verticalSpacing={6}>
            {OPTIONAL_FIELDS.map((f) => (
              <Checkbox
                key={f.value}
                label={t(f.label)}
                checked={r.fields.includes(f.value)}
                onChange={(e) => toggleField(f.value, e.currentTarget.checked)}
              />
            ))}
          </SimpleGrid>
        </Fieldset>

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
