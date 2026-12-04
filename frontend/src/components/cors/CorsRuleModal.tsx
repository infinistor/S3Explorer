import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Button, Checkbox, Fieldset, Group, List, Modal, NumberInput, Stack, TagsInput, Text, TextInput } from '@mantine/core';

import { METHODS, emptyRule, validateRule, type CorsRule } from './model';
import { t } from '../../i18n';

const LABEL_W = 150;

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
  open: { rule: CorsRule | null } | null;
  onClose: () => void;
  onSubmit: (rule: CorsRule) => Promise<boolean>;
}

/** CORS 규칙 하나의 상세 설정 창 */
export function CorsRuleModal({ open, onClose, onSubmit }: Props) {
  const [r, setR] = useState<CorsRule>(emptyRule);
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setR(open.rule ? structuredClone(open.rule) : emptyRule());
    setErrors([]);
  }, [open]);

  if (!open) return null;
  const editing = !!open.rule;
  const set = (patch: Partial<CorsRule>) => {
    setR((prev) => ({ ...prev, ...patch }));
    setErrors([]);
  };
  const toggleMethod = (m: string, on: boolean) => set({ methods: on ? [...r.methods, m] : r.methods.filter((x) => x !== m) });

  const submit = async () => {
    const errs = validateRule(r);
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
    <Modal opened onClose={onClose} size={640} title={<Text fw={600}>{editing ? t('CORS 규칙 변경') : t('CORS 규칙 추가')}</Text>}>
      <Stack gap="md">
        <Row label="ID" hint={t('선택 항목입니다. 규칙을 구분하기 쉽게 이름을 붙일 수 있습니다.')}>
          <TextInput placeholder={t('예: web-upload')} value={r.id} onChange={(e) => set({ id: e.currentTarget.value })} data-autofocus />
        </Row>

        <Fieldset legend={t('허용')}>
          <Stack gap="sm">
            <Row label={t('허용 Origin')} hint={t('입력하고 Enter. 예: https://example.com, http://*.example.com, 모든 곳은 *')}>
              <TagsInput
                placeholder={r.origins.length ? '' : 'https://example.com'}
                value={r.origins}
                onChange={(v) => set({ origins: v.map((x) => x.trim()).filter(Boolean) })}
                splitChars={[',', ' ']}
                clearable
              />
              <Group gap={6}>
                <Button size="compact-xs" variant="light" disabled={r.origins.includes('*')} onClick={() => set({ origins: ['*'] })}>
                  {t('모든 Origin 허용 (*)')}
                </Button>
              </Group>
            </Row>
            <Row label={t('허용 메서드')}>
              <Group gap="md" mt={6}>
                {METHODS.map((m) => (
                  <Checkbox key={m} label={m} checked={r.methods.includes(m)} onChange={(e) => toggleMethod(m, e.currentTarget.checked)} />
                ))}
              </Group>
            </Row>
            <Row label={t('허용 헤더')} hint={t('브라우저가 요청에 보낼 수 있는 헤더(Access-Control-Request-Headers). 모두 허용은 *')}>
              <TagsInput
                placeholder={r.allowedHeaders.length ? '' : t('예: Content-Type, Authorization')}
                value={r.allowedHeaders}
                onChange={(v) => set({ allowedHeaders: v.map((x) => x.trim()).filter(Boolean) })}
                splitChars={[',', ' ']}
                clearable
              />
              <Group gap={6}>
                <Button
                  size="compact-xs"
                  variant="light"
                  disabled={r.allowedHeaders.includes('*')}
                  onClick={() => set({ allowedHeaders: ['*'] })}
                >
                  {t('모든 헤더 허용 (*)')}
                </Button>
              </Group>
            </Row>
          </Stack>
        </Fieldset>

        <Fieldset legend={t('응답')}>
          <Stack gap="sm">
            <Row label={t('노출 헤더')} hint={t('브라우저의 스크립트가 읽을 수 있게 할 응답 헤더(Access-Control-Expose-Headers). 예: ETag')}>
              <TagsInput
                placeholder={r.exposeHeaders.length ? '' : t('예: ETag, x-amz-request-id')}
                value={r.exposeHeaders}
                onChange={(v) => set({ exposeHeaders: v.map((x) => x.trim()).filter(Boolean) })}
                splitChars={[',', ' ']}
                clearable
              />
            </Row>
            <Row label={t('캐시 시간')} hint={t('브라우저가 사전 요청(OPTIONS) 결과를 기억하는 시간입니다. 비우면 지정 안 함.')}>
              <NumberInput
                w={180}
                min={0}
                allowDecimal={false}
                value={r.maxAge}
                onChange={(v) => set({ maxAge: v === '' ? '' : Number(v) })}
                rightSection={
                  <Text size="xs" c="dimmed">
                    {t('초')}
                  </Text>
                }
              />
            </Row>
          </Stack>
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
