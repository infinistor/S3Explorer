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
  Switch,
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
import { KIND_LABELS, eventLabel, eventsText, parseDoc, toText, type NotifDoc, type NotifRule } from './model';
import { NotificationRuleModal } from './NotificationRuleModal';
import { t } from '../../i18n';

export interface NotificationTarget {
  profileId: string;
  bucket: string;
}

interface Props {
  target: NotificationTarget | null;
  onClose: () => void;
  onChanged: () => void;
  onEditJson: () => void;
}

const ruleName = (r: NotifRule, i: number) => r.id || t('알림 {n}', { n: i + 1 });

/** 이벤트 알림 목록. 추가·변경·삭제 때마다 버킷 알림 설정 전체를 저장한다(실패하면 목록 유지). */
export function NotificationManager({ target, onClose, onChanged, onEditJson }: Props) {
  const [doc, setDoc] = useState<NotifDoc | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  // index: 변경할 알림 위치, -1이면 새 알림
  const [editing, setEditing] = useState<{ rule: NotifRule | null; index: number; others: NotifRule[] } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [savingEB, setSavingEB] = useState(false);

  useEffect(() => {
    if (!target) return;
    setDoc(null);
    setLoadError(null);
    setSelected(null);
    const call = ObjectService.GetBucketConfig(target.profileId, target.bucket, ConfigKind.ConfigNotification);
    call
      .then((text) => setDoc(parseDoc(text)))
      .catch((err) => {
        if (!isCancelError(err)) setLoadError(errorMessage(err));
      });
    return () => {
      void call.cancel();
    };
  }, [target, reloadKey]);

  const rules = doc?.rules;
  const shown = useMemo(() => {
    const all = (rules ?? []).map((r, i) => ({ r, i }));
    const q = search.trim().toLowerCase();
    if (!q) return all;
    return all.filter(({ r, i }) =>
      [ruleName(r, i), t(KIND_LABELS[r.kind]), r.arn, r.prefix, r.suffix, ...r.events].some((s) => s.toLowerCase().includes(q)),
    );
  }, [rules, search]);

  if (!target) return null;

  const save = async (next: NotifDoc, message: string): Promise<boolean> => {
    try {
      await ObjectService.PutBucketConfig(target.profileId, target.bucket, ConfigKind.ConfigNotification, toText(next));
      setDoc(next);
      notifications.show({ color: 'green', message });
      onChanged();
      return true;
    } catch (err) {
      notifications.show({ color: 'red', title: t('저장하지 못했습니다'), message: errorMessage(err), autoClose: 10000 });
      return false;
    }
  };

  const openEditor = (index: number) => {
    const list = rules ?? [];
    setEditing({ rule: index < 0 ? null : list[index], index, others: list.filter((_, i) => i !== index) });
  };

  const submitRule = async (rule: NotifRule) => {
    if (!doc) return false;
    const index = editing?.index ?? -1;
    const next = index < 0 ? [...doc.rules, rule] : doc.rules.map((r, i) => (i === index ? rule : r));
    const at = index < 0 ? next.length - 1 : index;
    const ok = await save(
      { ...doc, rules: next },
      index < 0
        ? t('{name}을(를) 추가했습니다', { name: ruleName(rule, at) })
        : t('{name}을(를) 변경했습니다', { name: ruleName(rule, at) }),
    );
    if (ok) setSelected(at);
    return ok;
  };

  const remove = (index: number) => {
    const r = doc?.rules[index];
    if (!doc || !r) return;
    modals.openConfirmModal({
      title: t('삭제'),
      children: <Text size="sm">{t('이벤트 알림 "{name}"을(를) 삭제합니다.', { name: ruleName(r, index) })}</Text>,
      labels: { confirm: t('삭제'), cancel: t('취소') },
      confirmProps: { color: 'red' },
      onConfirm: async () => {
        if (await save({ ...doc, rules: doc.rules.filter((_, i) => i !== index) }, t('{name}을(를) 삭제했습니다', { name: ruleName(r, index) }))) setSelected(null);
      },
    });
  };

  const setEventBridge = async (on: boolean) => {
    if (!doc) return;
    setSavingEB(true);
    await save({ ...doc, eventBridge: on }, on ? t('EventBridge로 이벤트를 보냅니다') : t('EventBridge로 보내지 않습니다'));
    setSavingEB(false);
  };

  return (
    <>
      <Modal opened onClose={onClose} size="90%" title={<Text fw={600}>{t('이벤트 알림 · {bucket}', { bucket: target.bucket })}</Text>}>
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
              <Button size="xs" leftSection={<IconPlus size={14} />} disabled={!doc} onClick={() => openEditor(-1)}>
                {t('알림 추가')}
              </Button>
              <Button
                size="xs"
                variant="default"
                leftSection={<IconTrash size={14} />}
                disabled={selected === null}
                onClick={() => selected !== null && remove(selected)}
              >
                {t('삭제')}
              </Button>
            </Group>
            <Group gap="md" wrap="nowrap">
              <Switch
                size="sm"
                label={t('Amazon EventBridge로 모든 이벤트 보내기')}
                checked={!!doc?.eventBridge}
                disabled={!doc || savingEB}
                onChange={(e) => void setEventBridge(e.currentTarget.checked)}
              />
              <Button
                size="xs"
                variant="subtle"
                color="gray"
                leftSection={<IconBraces size={14} />}
                onClick={() => {
                  onClose();
                  onEditJson();
                }}
              >
                {t('JSON으로 편집')}
              </Button>
            </Group>
          </Group>

          {loadError && <Alert color="red">{loadError}</Alert>}
          {!doc && !loadError && (
            <Group gap="xs">
              <Loader size="sm" />
              <Text size="sm" c="dimmed">
                {t('알림 설정을 불러오는 중…')}
              </Text>
            </Group>
          )}

          {doc && (
            <ScrollArea.Autosize mah={480}>
              <Table striped highlightOnHover stickyHeader verticalSpacing={6} layout="fixed">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th w={170}>{t('이름')}</Table.Th>
                    <Table.Th w={110}>{t('대상 유형')}</Table.Th>
                    <Table.Th>{t('대상')}</Table.Th>
                    <Table.Th>{t('이벤트')}</Table.Th>
                    <Table.Th w={200}>{t('대상 객체')}</Table.Th>
                    <Table.Th w={80} />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {shown.map(({ r, i }) => (
                    <Table.Tr
                      key={i}
                      onClick={() => setSelected(i)}
                      onDoubleClick={() => openEditor(i)}
                      style={{ cursor: 'pointer' }}
                      bg={selected === i ? 'var(--mantine-primary-color-light)' : undefined}
                    >
                      <Table.Td style={{ wordBreak: 'break-all' }}>
                        {r.id || (
                          <Text span c="dimmed" size="sm">
                            {t('(이름 없음)')}
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td>
                        <Badge size="sm" variant="light">
                          {t(KIND_LABELS[r.kind])}
                        </Badge>
                      </Table.Td>
                      <Table.Td style={{ wordBreak: 'break-all' }}>{r.arn}</Table.Td>
                      <Table.Td>
                        <Tooltip
                          disabled={!r.events.length}
                          label={r.events.map((e) => (
                            <div key={e}>{eventLabel(e)}</div>
                          ))}
                        >
                          <Text size="sm">{eventsText(r.events)}</Text>
                        </Tooltip>
                      </Table.Td>
                      <Table.Td style={{ wordBreak: 'break-all' }}>
                        {r.prefix || r.suffix ? `${r.prefix || ''}*${r.suffix || ''}` : t('(전체)')}
                      </Table.Td>
                      <Table.Td>
                        <Group gap={2} wrap="nowrap">
                          <Tooltip label={t('알림 설정')}>
                            <ActionIcon
                              variant="subtle"
                              color="gray"
                              aria-label={t('알림 설정')}
                              onClick={(e) => {
                                e.stopPropagation();
                                openEditor(i);
                              }}
                            >
                              <IconSettings size={16} />
                            </ActionIcon>
                          </Tooltip>
                          <Tooltip label={t('삭제')}>
                            <ActionIcon
                              variant="subtle"
                              color="red"
                              aria-label={t('알림 삭제')}
                              onClick={(e) => {
                                e.stopPropagation();
                                remove(i);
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
              {doc.rules.length === 0 && (
                <Text size="sm" c="dimmed" ta="center" py="lg">
                  {t('이벤트 알림이 없습니다. [알림 추가]로 만드세요.')}
                </Text>
              )}
            </ScrollArea.Autosize>
          )}
          <Text size="xs" c="dimmed">
            {t('추가·변경·삭제 때마다 바로 버킷에 저장됩니다. AWS는 저장할 때 대상(SNS·SQS·Lambda)에 확인 메시지를 보내므로, 대상의 정책이 이 버킷의 전송을 허용해야 합니다.')}
          </Text>
        </Stack>
      </Modal>

      <NotificationRuleModal open={editing} onClose={() => setEditing(null)} onSubmit={submitRule} />
    </>
  );
}
