import { useEffect, useState, type ReactNode } from 'react';
import {
  ActionIcon,
  Alert,
  Autocomplete,
  Button,
  Checkbox,
  Fieldset,
  Group,
  List,
  Modal,
  NumberInput,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';

import { TRANSITION_CLASSES, emptyRule, validateRule, type LcRule, type Num } from './model';
import { t, tc } from '../../i18n';

const LABEL_W = 170;

// 왼쪽 라벨 + 오른쪽 입력 (포털 화면과 같은 배치)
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

function Days({ value, onChange, min = 1, suffix }: { value: Num; onChange: (v: Num) => void; min?: number; suffix?: string }) {
  return (
    <NumberInput
      w={160}
      min={min}
      allowDecimal={false}
      value={value}
      onChange={(v) => onChange(v === '' ? '' : Number(v))}
      rightSection={<Text size="xs" c="dimmed">{suffix ?? tc('unit', '일')}</Text>}
      rightSectionWidth={60}
    />
  );
}

const SIZE_UNITS = [
  { value: '1', label: 'B' },
  { value: '1024', label: 'KiB' },
  { value: String(1024 ** 2), label: 'MiB' },
  { value: String(1024 ** 3), label: 'GiB' },
];

// 바이트 값을 단위와 함께 입력한다
function SizeInput({ value, onChange }: { value: Num; onChange: (v: Num) => void }) {
  const pick = (n: number) => [...SIZE_UNITS].reverse().find((u) => n % Number(u.value) === 0 && n >= Number(u.value))?.value ?? '1';
  const [unit, setUnit] = useState(() => (value === '' ? String(1024 ** 2) : pick(value)));
  const shown = value === '' ? '' : value / Number(unit);
  return (
    <Group gap={4} wrap="nowrap">
      <NumberInput
        w={130}
        min={0}
        allowDecimal={false}
        value={shown}
        placeholder={t('제한 없음')}
        onChange={(v) => onChange(v === '' ? '' : Number(v) * Number(unit))}
      />
      <Select
        w={80}
        data={SIZE_UNITS}
        value={unit}
        allowDeselect={false}
        onChange={(u) => {
          if (!u) return;
          if (value !== '') onChange((value / Number(unit)) * Number(u));
          setUnit(u);
        }}
      />
    </Group>
  );
}

interface Props {
  /** null이면 닫힘. rule이 null이면 새 규칙 */
  open: { rule: LcRule | null } | null;
  otherIds: string[];
  onClose: () => void;
  /** 저장(목록 반영 + 서버 저장)이 성공하면 true를 돌려준다 */
  onSubmit: (rule: LcRule) => Promise<boolean>;
}

/** 수명 주기 규칙 하나의 상세 설정 창 */
export function LifecycleRuleModal({ open, otherIds, onClose, onSubmit }: Props) {
  const [r, setR] = useState<LcRule>(emptyRule);
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setR(open.rule ? structuredClone(open.rule) : emptyRule());
    setErrors([]);
  }, [open]);

  if (!open) return null;
  const editing = !!open.rule;
  const set = (patch: Partial<LcRule>) => {
    setR((prev) => ({ ...prev, ...patch }));
    setErrors([]); // 입력을 바꾸면 이전 검사 결과를 지운다
  };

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

  const actions: { key: keyof LcRule; label: string; disabled?: boolean; note?: string }[] = [
    { key: 'currentTransition', label: t('객체의 현재 버전을 다른 스토리지 클래스로 전환') },
    { key: 'currentExpiration', label: t('객체의 현재 버전 만료'), disabled: r.expiredDeleteMarker },
    { key: 'noncurrentTransition', label: t('객체의 이전 버전을 다른 스토리지 클래스로 전환') },
    { key: 'noncurrentExpiration', label: t('객체의 이전 버전 영구 삭제') },
    {
      key: 'expiredDeleteMarker',
      label: t('만료된 객체 삭제 마커 정리'),
      disabled: r.currentExpiration || r.tags.length > 0,
      note: r.currentExpiration ? t('현재 버전 만료와 함께 쓸 수 없음') : r.tags.length ? t('태그 필터와 함께 쓸 수 없음') : undefined,
    },
    {
      key: 'abortMultipart',
      label: t('완료되지 않은 멀티파트 업로드 삭제'),
      disabled: r.tags.length > 0,
      note: r.tags.length ? t('태그 필터와 함께 쓸 수 없음') : undefined,
    },
  ];

  return (
    <Modal
      opened
      onClose={onClose}
      size={640}
      title={<Text fw={600}>{editing ? t('수명 주기 규칙 변경 · {id}', { id: r.id }) : t('수명 주기 규칙 추가')}</Text>}
    >
      <Stack gap="md">
        <Row label="Id" hint={editing ? t('규칙 이름은 바꿀 수 없습니다.') : undefined}>
          <TextInput value={r.id} readOnly={editing} onChange={(e) => set({ id: e.currentTarget.value })} data-autofocus={!editing || undefined} />
        </Row>
        <Row label={t('상태')}>
          <Checkbox mt={6} label={t('사용')} checked={r.enabled} onChange={(e) => set({ enabled: e.currentTarget.checked })} />
        </Row>

        <Fieldset legend="Filtering">
          <Stack gap="sm">
            <Text size="xs" c="dimmed">
              {t('모두 비우면 버킷 전체 객체에 적용됩니다.')}
            </Text>
            <Row label={t('접두어')}>
              <TextInput placeholder={t('예: logs/')} value={r.prefix} onChange={(e) => set({ prefix: e.currentTarget.value })} />
            </Row>
            <Fieldset legend={t('태그')} variant="filled" p="xs">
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
                  <Button
                    size="xs"
                    variant="light"
                    leftSection={<IconPlus size={14} />}
                    onClick={() => set({ tags: [...r.tags, { key: '', value: '' }], expiredDeleteMarker: false, abortMultipart: false })}
                  >
                    {t('태그 추가')}
                  </Button>
                </Group>
              </Stack>
            </Fieldset>
            <Row label={t('객체 크기')} hint={t('지정한 범위의 객체에만 적용합니다. 비우면 제한 없음.')}>
              <Group gap="md">
                <Group gap={4}>
                  <Text size="xs">{t('최소(초과)')}</Text>
                  <SizeInput value={r.sizeGreater} onChange={(v) => set({ sizeGreater: v })} />
                </Group>
                <Group gap={4}>
                  <Text size="xs">{t('최대(미만)')}</Text>
                  <SizeInput value={r.sizeLess} onChange={(v) => set({ sizeLess: v })} />
                </Group>
              </Group>
            </Row>
          </Stack>
        </Fieldset>

        <Fieldset legend={t('수명주기 규칙 작업')}>
          <Stack gap={8}>
            {actions.map((a) => (
              <Checkbox
                key={a.key}
                label={a.label}
                description={a.note}
                disabled={a.disabled && !r[a.key]}
                checked={r[a.key] as boolean}
                onChange={(e) => set({ [a.key]: e.currentTarget.checked } as Partial<LcRule>)}
              />
            ))}
          </Stack>
        </Fieldset>

        {r.currentTransition && (
          <Fieldset legend={t('객체의 현재 버전 전환')}>
            <Stack gap={6}>
              {r.transitions.map((it, i) => (
                <Group key={i} gap="xs" wrap="nowrap">
                  <Text size="sm" w={70}>
                    {t('생성 후')}
                  </Text>
                  <Days
                    min={0}
                    value={it.days}
                    onChange={(v) => set({ transitions: r.transitions.map((x, j) => (j === i ? { ...x, days: v } : x)) })}
                  />
                  <Text size="sm">→</Text>
                  <Autocomplete
                    w={200}
                    data={TRANSITION_CLASSES}
                    value={it.storageClass}
                    onChange={(v) => set({ transitions: r.transitions.map((x, j) => (j === i ? { ...x, storageClass: v } : x)) })}
                  />
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    aria-label={t('전환 삭제')}
                    disabled={r.transitions.length === 1}
                    onClick={() => set({ transitions: r.transitions.filter((_, j) => j !== i) })}
                  >
                    <IconTrash size={16} />
                  </ActionIcon>
                </Group>
              ))}
              <Group>
                <Button
                  size="xs"
                  variant="light"
                  leftSection={<IconPlus size={14} />}
                  onClick={() => set({ transitions: [...r.transitions, { days: 90, storageClass: 'GLACIER' }] })}
                >
                  {t('전환 추가')}
                </Button>
              </Group>
            </Stack>
          </Fieldset>
        )}

        {r.currentExpiration && (
          <Fieldset legend={t('객체의 현재 버전 만료')}>
            <Stack gap="xs">
              <SegmentedControl
                size="xs"
                w={220}
                value={r.expirationMode}
                onChange={(v) => set({ expirationMode: v as 'days' | 'date' })}
                data={[
                  { value: 'days', label: t('생성 후 일수') },
                  { value: 'date', label: t('날짜 지정') },
                ]}
              />
              {r.expirationMode === 'days' ? (
                <Row label="Current Days" hint={t('버전 관리가 켜진 버킷에서는 삭제 마커가 생기고 현재 버전은 이전 버전이 됩니다.')}>
                  <Days value={r.expirationDays} onChange={(v) => set({ expirationDays: v })} />
                </Row>
              ) : (
                <Row label={t('만료 날짜')} hint={t('이 날짜(UTC 0시) 이후 대상 객체가 만료됩니다.')}>
                  <TextInput type="date" w={180} value={r.expirationDate} onChange={(e) => set({ expirationDate: e.currentTarget.value })} />
                </Row>
              )}
            </Stack>
          </Fieldset>
        )}

        {r.noncurrentTransition && (
          <Fieldset legend={t('객체의 이전 버전 전환')}>
            <Stack gap={6}>
              {r.noncurrentTransitions.map((it, i) => (
                <Group key={i} gap="xs" wrap="nowrap">
                  <Text size="sm" w={110}>
                    {t('이전 버전이 된 후')}
                  </Text>
                  <Days
                    value={it.days}
                    onChange={(v) =>
                      set({ noncurrentTransitions: r.noncurrentTransitions.map((x, j) => (j === i ? { ...x, days: v } : x)) })
                    }
                  />
                  <Text size="sm">→</Text>
                  <Autocomplete
                    w={180}
                    data={TRANSITION_CLASSES}
                    value={it.storageClass}
                    onChange={(v) =>
                      set({ noncurrentTransitions: r.noncurrentTransitions.map((x, j) => (j === i ? { ...x, storageClass: v } : x)) })
                    }
                  />
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    aria-label={t('전환 삭제')}
                    disabled={r.noncurrentTransitions.length === 1}
                    onClick={() => set({ noncurrentTransitions: r.noncurrentTransitions.filter((_, j) => j !== i) })}
                  >
                    <IconTrash size={16} />
                  </ActionIcon>
                </Group>
              ))}
              <Group>
                <Button
                  size="xs"
                  variant="light"
                  leftSection={<IconPlus size={14} />}
                  onClick={() =>
                    set({ noncurrentTransitions: [...r.noncurrentTransitions, { days: 90, storageClass: 'GLACIER', newerVersions: '' }] })
                  }
                >
                  {t('전환 추가')}
                </Button>
              </Group>
            </Stack>
          </Fieldset>
        )}

        {r.noncurrentExpiration && (
          <Fieldset legend={t('객체의 이전 버전 영구 삭제')}>
            <Stack gap="xs">
              <Row label="Noncurrent Days" hint={t('이전 버전이 된 뒤 이 일수가 지나면 영구 삭제합니다.')}>
                <Days value={r.noncurrentDays} onChange={(v) => set({ noncurrentDays: v })} />
              </Row>
              <Row label={t('유지할 이전 버전 수')} hint={t('비우면 제한 없음. 지정하면 가장 최근 이전 버전 N개는 남깁니다.')}>
                <Days value={r.noncurrentNewer} onChange={(v) => set({ noncurrentNewer: v })} suffix={t('개')} />
              </Row>
            </Stack>
          </Fieldset>
        )}

        {r.abortMultipart && (
          <Fieldset legend={t('완료되지 않은 멀티파트 업로드 삭제')}>
            <Row label="Days After Initiation" hint={t('업로드를 시작한 뒤 이 일수가 지나도 완료되지 않으면 올린 파트를 삭제합니다.')}>
              <Days value={r.abortDays} onChange={(v) => set({ abortDays: v })} />
            </Row>
          </Fieldset>
        )}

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
