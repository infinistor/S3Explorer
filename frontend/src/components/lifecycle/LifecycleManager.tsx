import { useEffect, useMemo, useState } from 'react';
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  Loader,
  Modal,
  ScrollArea,
  Stack,
  Table,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconBraces, IconPlus, IconRefresh, IconSearch, IconSettings, IconTrash } from '@tabler/icons-react';

import { ConfigKind, ObjectService } from '../../api';
import { errorMessage, isCancelError } from '../../lib/errors';
import { currentText, noncurrentText, parseRule, scopeText, toRaw, type LcRule } from './model';
import { LifecycleRuleModal } from './LifecycleRuleModal';
import { t } from '../../i18n';

export interface LifecycleTarget {
  profileId: string;
  bucket: string;
}

interface Props {
  target: LifecycleTarget | null;
  onClose: () => void;
  /** 저장할 때마다 (버킷 정보 새로고침용) */
  onChanged: () => void;
  /** JSON으로 직접 편집 */
  onEditJson: () => void;
}

/** 수명 주기 규칙 목록. 추가·변경·삭제할 때마다 버킷 설정 전체를 저장한다(실패하면 되돌림). */
export function LifecycleManager({ target, onClose, onChanged, onEditJson }: Props) {
  const [rules, setRules] = useState<LcRule[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<{ rule: LcRule | null } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!target) return;
    setRules(null);
    setLoadError(null);
    setSelected(null);
    const call = ObjectService.GetBucketConfig(target.profileId, target.bucket, ConfigKind.ConfigLifecycle);
    call
      .then((text) => {
        const doc = text ? JSON.parse(text) : {};
        const raw = Array.isArray(doc.Rules) ? doc.Rules : [];
        setRules(raw.map(parseRule));
      })
      .catch((err) => {
        if (!isCancelError(err)) setLoadError(errorMessage(err));
      });
    return () => {
      void call.cancel();
    };
  }, [target, reloadKey]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!rules || !q) return rules ?? [];
    return rules.filter((r) =>
      [r.id, r.enabled ? t('활성화') : t('비활성화'), scopeText(r), currentText(r), noncurrentText(r)].some((s) => s.toLowerCase().includes(q)),
    );
  }, [rules, search]);

  if (!target) return null;

  // 규칙 목록 전체를 저장한다. 성공하면 목록을 바꾸고 true.
  const save = async (next: LcRule[], message: string): Promise<boolean> => {
    const text = next.length ? JSON.stringify({ Rules: next.map(toRaw) }, null, 2) : '';
    try {
      await ObjectService.PutBucketConfig(target.profileId, target.bucket, ConfigKind.ConfigLifecycle, text);
      setRules(next);
      notifications.show({ color: 'green', message });
      onChanged();
      return true;
    } catch (err) {
      notifications.show({ color: 'red', title: t('저장하지 못했습니다'), message: errorMessage(err), autoClose: 10000 });
      return false;
    }
  };

  const submitRule = async (rule: LcRule) => {
    const list = rules ?? [];
    const i = list.findIndex((r) => r.id === rule.id);
    const isNew = editing?.rule === null;
    const next = isNew ? [...list, rule] : list.map((r, j) => (j === i ? rule : r));
    const ok = await save(next, isNew ? t('규칙 "{id}"을(를) 추가했습니다', { id: rule.id }) : t('규칙 "{id}"을(를) 변경했습니다', { id: rule.id }));
    if (ok) setSelected(rule.id);
    return ok;
  };

  const remove = (id: string) =>
    modals.openConfirmModal({
      title: t('삭제'),
      children: <Text size="sm">{t('수명 주기 규칙 "{id}"을(를) 삭제합니다.', { id })}</Text>,
      labels: { confirm: t('삭제'), cancel: t('취소') },
      confirmProps: { color: 'red' },
      onConfirm: async () => {
        const next = (rules ?? []).filter((r) => r.id !== id);
        if (await save(next, t('규칙 "{id}"을(를) 삭제했습니다', { id }))) setSelected(null);
      },
    });

  const openJson = () => {
    onClose();
    onEditJson();
  };

  return (
    <>
      <Modal opened onClose={onClose} size="90%" title={<Text fw={600}>{t('수명 주기 규칙 · {bucket}', { bucket: target.bucket })}</Text>}>
        <Stack gap="sm">
          <Group justify="space-between" wrap="nowrap">
            <Group gap="xs" wrap="nowrap">
              <TextInput
                size="xs"
                w={250}
                leftSection={<IconSearch size={14} />}
                placeholder="Search"
                value={search}
                onChange={(e) => setSearch(e.currentTarget.value)}
              />
              <Tooltip label={t('새로고침')}>
                <ActionIcon variant="default" aria-label={t('새로고침')} onClick={() => setReloadKey((k) => k + 1)}>
                  <IconRefresh size={16} />
                </ActionIcon>
              </Tooltip>
              <Button size="xs" leftSection={<IconPlus size={14} />} disabled={!rules} onClick={() => setEditing({ rule: null })}>
                {t('규칙 추가')}
              </Button>
              <Button
                size="xs"
                variant="default"
                leftSection={<IconTrash size={14} />}
                disabled={!selected}
                onClick={() => selected && remove(selected)}
              >
                {t('삭제')}
              </Button>
            </Group>
            <Button size="xs" variant="subtle" color="gray" leftSection={<IconBraces size={14} />} onClick={openJson}>
              {t('JSON으로 편집')}
            </Button>
          </Group>

          {loadError && <Alert color="red">{loadError}</Alert>}
          {!rules && !loadError && (
            <Group gap="xs">
              <Loader size="sm" />
              <Text size="sm" c="dimmed">
                {t('규칙을 불러오는 중…')}
              </Text>
            </Group>
          )}

          {rules && (
            <ScrollArea.Autosize mah={480}>
              <Table striped highlightOnHover stickyHeader verticalSpacing={6} layout="fixed">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{t('수명 주기 규칙 이름')}</Table.Th>
                    <Table.Th w={80}>{t('상태')}</Table.Th>
                    <Table.Th w={150}>{t('범위')}</Table.Th>
                    <Table.Th>{t('현재 버전 작업')}</Table.Th>
                    <Table.Th>{t('이전 버전 작업')}</Table.Th>
                    <Table.Th w={110}>{t('만료된 삭제 마커')}</Table.Th>
                    <Table.Th w={150}>{t('완료되지 않은 멀티파트 업로드')}</Table.Th>
                    <Table.Th w={80} />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {shown.map((r) => (
                    <Table.Tr
                      key={r.id}
                      onClick={() => setSelected(r.id)}
                      onDoubleClick={() => setEditing({ rule: r })}
                      style={{ cursor: 'pointer' }}
                      bg={selected === r.id ? 'var(--mantine-primary-color-light)' : undefined}
                    >
                      <Table.Td style={{ wordBreak: 'break-all' }}>{r.id}</Table.Td>
                      <Table.Td>
                        <Badge size="sm" variant="light" color={r.enabled ? 'teal' : 'gray'}>
                          {r.enabled ? t('활성화') : t('비활성화')}
                        </Badge>
                      </Table.Td>
                      <Table.Td style={{ wordBreak: 'break-all' }}>{scopeText(r)}</Table.Td>
                      <Table.Td>{currentText(r) || '-'}</Table.Td>
                      <Table.Td>{noncurrentText(r) || '-'}</Table.Td>
                      <Table.Td>{r.expiredDeleteMarker ? t('영구 삭제') : '-'}</Table.Td>
                      <Table.Td>{r.abortMultipart ? t('{days}일 후 삭제', { days: r.abortDays }) : '-'}</Table.Td>
                      <Table.Td>
                        <Group gap={2} wrap="nowrap">
                          <Tooltip label={t('규칙 설정')}>
                            <ActionIcon
                              variant="subtle"
                              color="gray"
                              aria-label={t('규칙 설정')}
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditing({ rule: r });
                              }}
                            >
                              <IconSettings size={16} />
                            </ActionIcon>
                          </Tooltip>
                          <Tooltip label={t('삭제')}>
                            <ActionIcon
                              variant="subtle"
                              color="red"
                              aria-label={t('규칙 삭제')}
                              onClick={(e) => {
                                e.stopPropagation();
                                remove(r.id);
                              }}
                            >
                              <IconTrash size={16} />
                            </ActionIcon>
                          </Tooltip>
                        </Group>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
              {rules.length === 0 && (
                <Text size="sm" c="dimmed" ta="center" py="lg">
                  {t('수명 주기 규칙이 없습니다. [규칙 추가]로 만드세요.')}
                </Text>
              )}
            </ScrollArea.Autosize>
          )}
          <Text size="xs" c="dimmed">
            {t('추가·변경·삭제하면 바로 버킷에 저장됩니다. 규칙을 두 번 누르거나 설정 버튼으로 상세 설정을 엽니다.')}
          </Text>
        </Stack>
      </Modal>

      <LifecycleRuleModal
        open={editing}
        otherIds={(rules ?? []).filter((r) => r.id !== editing?.rule?.id).map((r) => r.id)}
        onClose={() => setEditing(null)}
        onSubmit={submitRule}
      />
    </>
  );
}
