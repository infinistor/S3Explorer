import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Button, Checkbox, Fieldset, Group, List, Modal, SegmentedControl, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';

import { ARN_EXAMPLES, EVENT_GROUPS, KIND_LABELS, emptyRule, validateRule, type NotifKind, type NotifRule } from './model';
import { t } from '../../i18n';

const LABEL_W = 120;

/** wildcard(예: s3:ObjectCreated:*)가 ev를 포함하는지 */
const covers = (wildcard: string, ev: string) => ev !== wildcard && ev.startsWith(wildcard.slice(0, -1));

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
  /** null이면 닫힘. rule이 null이면 새 알림. others: 이름 중복 검사용(자기 자신 제외) */
  open: { rule: NotifRule | null; others: NotifRule[] } | null;
  onClose: () => void;
  onSubmit: (rule: NotifRule) => Promise<boolean>;
}

/** 이벤트 알림 하나의 상세 설정 창 */
export function NotificationRuleModal({ open, onClose, onSubmit }: Props) {
  const [r, setR] = useState<NotifRule>(emptyRule);
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setR(open.rule ? structuredClone(open.rule) : emptyRule());
    setErrors([]);
  }, [open]);

  if (!open) return null;
  const editing = !!open.rule;
  const set = (patch: Partial<NotifRule>) => {
    setR((prev) => ({ ...prev, ...patch }));
    setErrors([]);
  };

  // 종류 전체(*)를 고르면 그 아래 개별 이벤트는 뺀다
  const toggle = (ev: string, on: boolean) => {
    let next = r.events.filter((e) => e !== ev);
    if (on) {
      if (ev.endsWith(':*')) next = next.filter((e) => !covers(ev, e));
      next.push(ev);
    }
    set({ events: next });
  };

  const submit = async () => {
    const errs = validateRule(r, open.others);
    setErrors(errs);
    if (errs.length) return;
    setSaving(true);
    try {
      if (await onSubmit({ ...r, id: r.id.trim(), arn: r.arn.trim() })) onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal opened onClose={onClose} size={760} title={<Text fw={600}>{editing ? t('이벤트 알림 변경') : t('이벤트 알림 추가')}</Text>}>
      <Stack gap="md">
        <Row label={t('이름')} hint={t('선택 항목입니다. 비우면 S3가 이름을 붙입니다.')}>
          <TextInput placeholder={t('예: new-images')} value={r.id} onChange={(e) => set({ id: e.currentTarget.value })} data-autofocus />
        </Row>

        <Fieldset legend={t('대상')}>
          <Stack gap="sm">
            <Row label={t('대상 유형')}>
              <SegmentedControl
                value={r.kind}
                onChange={(v) => set({ kind: v as NotifKind })}
                data={(Object.keys(KIND_LABELS) as NotifKind[]).map((k) => ({ value: k, label: t(KIND_LABELS[k]) }))}
              />
            </Row>
            <Row label="ARN" hint={t('대상의 정책(권한)이 이 버킷의 알림 전송을 허용해야 저장됩니다.')}>
              <TextInput placeholder={ARN_EXAMPLES[r.kind]} value={r.arn} onChange={(e) => set({ arn: e.currentTarget.value })} />
            </Row>
          </Stack>
        </Fieldset>

        <Fieldset legend={t('대상 객체 (선택)')}>
          <Stack gap="sm">
            <Row label={t('접두어')} hint={t('이 문자열로 시작하는 키만 알립니다. 예: images/')}>
              <TextInput value={r.prefix} onChange={(e) => set({ prefix: e.currentTarget.value })} />
            </Row>
            <Row label={t('접미사')} hint={t('이 문자열로 끝나는 키만 알립니다. 예: .jpg')}>
              <TextInput value={r.suffix} onChange={(e) => set({ suffix: e.currentTarget.value })} />
            </Row>
          </Stack>
        </Fieldset>

        <Fieldset legend={t('이벤트')}>
          <SimpleGrid cols={2} spacing="md" verticalSpacing="sm">
            {EVENT_GROUPS.map((g) => {
              const wildcards = g.events.map(([e]) => e).filter((e) => e.endsWith(':*') && r.events.includes(e));
              const covered = (ev: string) => wildcards.some((w) => covers(w, ev));
              return (
                <Stack key={g.label} gap={4}>
                  <Text size="sm" fw={500}>
                    {t(g.label)}
                  </Text>
                  {g.events.map(([ev, label]) => (
                    <Checkbox
                      key={ev}
                      size="xs"
                      label={t(label)}
                      title={ev}
                      checked={r.events.includes(ev) || covered(ev)}
                      disabled={covered(ev)}
                      onChange={(e) => toggle(ev, e.currentTarget.checked)}
                    />
                  ))}
                </Stack>
              );
            })}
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
