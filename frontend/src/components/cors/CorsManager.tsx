import { useEffect, useMemo, useState } from 'react';
import { ActionIcon, Alert, Button, Group, Loader, Modal, ScrollArea, Stack, Table, Text, TextInput, Tooltip } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconArrowDown, IconArrowUp, IconBraces, IconPlus, IconRefresh, IconSearch, IconSettings, IconTrash } from '@tabler/icons-react';

import { ConfigKind, ObjectService } from '../../api';
import { errorMessage, isCancelError } from '../../lib/errors';
import { listText, parseRule, toRaw, type CorsRule } from './model';
import { CorsRuleModal } from './CorsRuleModal';
import { t } from '../../i18n';

export interface CorsTarget {
  profileId: string;
  bucket: string;
}

interface Props {
  target: CorsTarget | null;
  onClose: () => void;
  onChanged: () => void;
  onEditJson: () => void;
}

const ruleName = (r: CorsRule, i: number) => r.id || t('규칙 {n}', { n: i + 1 });

/** CORS 규칙 목록. 추가·변경·삭제·순서 변경 때마다 버킷 CORS 설정 전체를 저장한다(실패하면 목록 유지). */
export function CorsManager({ target, onClose, onChanged, onEditJson }: Props) {
  const [rules, setRules] = useState<CorsRule[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  // index: 변경할 규칙 위치, -1이면 새 규칙
  const [editing, setEditing] = useState<{ rule: CorsRule | null; index: number } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!target) return;
    setRules(null);
    setLoadError(null);
    setSelected(null);
    const call = ObjectService.GetBucketConfig(target.profileId, target.bucket, ConfigKind.ConfigCORS);
    call
      .then((text) => {
        const doc = text ? JSON.parse(text) : {};
        setRules((Array.isArray(doc.CORSRules) ? doc.CORSRules : []).map(parseRule));
      })
      .catch((err) => {
        if (!isCancelError(err)) setLoadError(errorMessage(err));
      });
    return () => {
      void call.cancel();
    };
  }, [target, reloadKey]);

  // 검색해도 원래 위치(index)를 유지한다
  const shown = useMemo(() => {
    const all = (rules ?? []).map((r, i) => ({ r, i }));
    const q = search.trim().toLowerCase();
    if (!q) return all;
    return all.filter(({ r, i }) =>
      [ruleName(r, i), ...r.origins, ...r.methods, ...r.allowedHeaders, ...r.exposeHeaders].some((s) => s.toLowerCase().includes(q)),
    );
  }, [rules, search]);

  if (!target) return null;

  const save = async (next: CorsRule[], message: string): Promise<boolean> => {
    const text = next.length ? JSON.stringify({ CORSRules: next.map(toRaw) }, null, 2) : '';
    try {
      await ObjectService.PutBucketConfig(target.profileId, target.bucket, ConfigKind.ConfigCORS, text);
      setRules(next);
      notifications.show({ color: 'green', message });
      onChanged();
      return true;
    } catch (err) {
      notifications.show({ color: 'red', title: t('저장하지 못했습니다'), message: errorMessage(err), autoClose: 10000 });
      return false;
    }
  };

  const submitRule = async (rule: CorsRule) => {
    const list = rules ?? [];
    const index = editing?.index ?? -1;
    const next = index < 0 ? [...list, rule] : list.map((r, i) => (i === index ? rule : r));
    const at = index < 0 ? next.length - 1 : index;
    const name = ruleName(rule, at);
    const ok = await save(next, index < 0 ? t('{name}을(를) 추가했습니다', { name }) : t('{name}을(를) 변경했습니다', { name }));
    if (ok) setSelected(at);
    return ok;
  };

  const remove = (index: number) => {
    const r = (rules ?? [])[index];
    if (!r) return;
    modals.openConfirmModal({
      title: t('삭제'),
      children: <Text size="sm">{t('CORS 규칙 "{name}"을(를) 삭제합니다.', { name: ruleName(r, index) })}</Text>,
      labels: { confirm: t('삭제'), cancel: t('취소') },
      confirmProps: { color: 'red' },
      onConfirm: async () => {
        if (await save((rules ?? []).filter((_, i) => i !== index), t('{name}을(를) 삭제했습니다', { name: ruleName(r, index) }))) setSelected(null);
      },
    });
  };

  const move = async (index: number, step: number) => {
    const list = [...(rules ?? [])];
    const to = index + step;
    if (to < 0 || to >= list.length) return;
    [list[index], list[to]] = [list[to], list[index]];
    if (await save(list, t('규칙 순서를 바꿨습니다'))) setSelected(to);
  };

  return (
    <>
      <Modal opened onClose={onClose} size="90%" title={<Text fw={600}>{t('CORS 규칙 · {bucket}', { bucket: target.bucket })}</Text>}>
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
              <Button size="xs" leftSection={<IconPlus size={14} />} disabled={!rules} onClick={() => setEditing({ rule: null, index: -1 })}>
                {t('규칙 추가')}
              </Button>
              <Button size="xs" variant="default" leftSection={<IconTrash size={14} />} disabled={selected === null} onClick={() => selected !== null && remove(selected)}>
                {t('삭제')}
              </Button>
            </Group>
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
                    <Table.Th w={50}>{t('순서')}</Table.Th>
                    <Table.Th w={150}>{t('규칙')}</Table.Th>
                    <Table.Th>{t('허용 Origin')}</Table.Th>
                    <Table.Th w={200}>{t('허용 메서드')}</Table.Th>
                    <Table.Th>{t('허용 헤더')}</Table.Th>
                    <Table.Th>{t('노출 헤더')}</Table.Th>
                    <Table.Th w={90}>{t('캐시 시간')}</Table.Th>
                    <Table.Th w={140} />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {shown.map(({ r, i }) => (
                    <Table.Tr
                      key={i}
                      onClick={() => setSelected(i)}
                      onDoubleClick={() => setEditing({ rule: r, index: i })}
                      style={{ cursor: 'pointer' }}
                      bg={selected === i ? 'var(--mantine-primary-color-light)' : undefined}
                    >
                      <Table.Td>{i + 1}</Table.Td>
                      <Table.Td style={{ wordBreak: 'break-all' }}>{r.id || <Text span c="dimmed" size="sm">{t('(이름 없음)')}</Text>}</Table.Td>
                      <Table.Td style={{ wordBreak: 'break-all' }}>{listText(r.origins)}</Table.Td>
                      <Table.Td>{r.methods.join(', ')}</Table.Td>
                      <Table.Td style={{ wordBreak: 'break-all' }}>{listText(r.allowedHeaders)}</Table.Td>
                      <Table.Td style={{ wordBreak: 'break-all' }}>{listText(r.exposeHeaders)}</Table.Td>
                      <Table.Td>{r.maxAge === '' ? '-' : t('{sec}초', { sec: r.maxAge })}</Table.Td>
                      <Table.Td>
                        <Group gap={2} wrap="nowrap">
                          <Tooltip label={t('위로')}>
                            <ActionIcon
                              variant="subtle"
                              color="gray"
                              aria-label={t('위로')}
                              disabled={i === 0 || !!search}
                              onClick={(e) => {
                                e.stopPropagation();
                                void move(i, -1);
                              }}
                            >
                              <IconArrowUp size={16} />
                            </ActionIcon>
                          </Tooltip>
                          <Tooltip label={t('아래로')}>
                            <ActionIcon
                              variant="subtle"
                              color="gray"
                              aria-label={t('아래로')}
                              disabled={i === rules.length - 1 || !!search}
                              onClick={(e) => {
                                e.stopPropagation();
                                void move(i, 1);
                              }}
                            >
                              <IconArrowDown size={16} />
                            </ActionIcon>
                          </Tooltip>
                          <Tooltip label={t('규칙 설정')}>
                            <ActionIcon
                              variant="subtle"
                              color="gray"
                              aria-label={t('규칙 설정')}
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditing({ rule: r, index: i });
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
              {rules.length === 0 && (
                <Text size="sm" c="dimmed" ta="center" py="lg">
                  {t('CORS 규칙이 없습니다. [규칙 추가]로 만드세요.')}
                </Text>
              )}
            </ScrollArea.Autosize>
          )}
          <Text size="xs" c="dimmed">
            {t('추가·변경·삭제·순서 변경 때마다 바로 버킷에 저장됩니다. 요청은 위에서부터 처음 맞는 규칙이 적용됩니다.')}
          </Text>
        </Stack>
      </Modal>

      <CorsRuleModal open={editing} onClose={() => setEditing(null)} onSubmit={submitRule} />
    </>
  );
}
