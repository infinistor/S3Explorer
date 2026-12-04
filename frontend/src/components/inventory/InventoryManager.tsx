import { useEffect, useMemo, useState } from 'react';
import { ActionIcon, Alert, Badge, Button, Group, Loader, Modal, ScrollArea, Stack, Table, Text, TextInput, Tooltip } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconBraces, IconFolderSearch, IconPlus, IconRefresh, IconSearch, IconSettings, IconTrash } from '@tabler/icons-react';

import { ConfigKind, ObjectService } from '../../api';
import { errorMessage, isCancelError } from '../../lib/errors';
import { useAppStore } from '../../stores/app';
import { parseRule, resultPrefix, scopeText, targetText, toRaw, type InvRule } from './model';
import { InventoryRuleModal } from './InventoryRuleModal';
import { t } from '../../i18n';

export interface InventoryTarget {
  profileId: string;
  bucket: string;
}

interface Props {
  target: InventoryTarget | null;
  onClose: () => void;
  onChanged: () => void;
  onEditJson: () => void;
}

/** 인벤토리 설정 목록. 추가·변경·삭제할 때마다 바로 저장한다(실패하면 목록 유지). */
export function InventoryManager({ target, onClose, onChanged, onEditJson }: Props) {
  const [rules, setRules] = useState<InvRule[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<{ rule: InvRule | null } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!target) return;
    setRules(null);
    setLoadError(null);
    setSelected(null);
    const call = ObjectService.GetBucketConfig(target.profileId, target.bucket, ConfigKind.ConfigInventory);
    call
      .then((text) => {
        const doc = text ? JSON.parse(text) : {};
        setRules((Array.isArray(doc.InventoryConfigurations) ? doc.InventoryConfigurations : []).map(parseRule));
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
      [r.id, r.enabled ? t('활성화') : t('비활성화'), scopeText(r), targetText(r), r.frequency, r.format].some((s) => s.toLowerCase().includes(q)),
    );
  }, [rules, search]);

  if (!target) return null;

  const save = async (next: InvRule[], message: string): Promise<boolean> => {
    const text = next.length ? JSON.stringify({ InventoryConfigurations: next.map(toRaw) }, null, 2) : '';
    try {
      await ObjectService.PutBucketConfig(target.profileId, target.bucket, ConfigKind.ConfigInventory, text);
      setRules(next);
      notifications.show({ color: 'green', message });
      onChanged();
      return true;
    } catch (err) {
      notifications.show({ color: 'red', title: t('저장하지 못했습니다'), message: errorMessage(err), autoClose: 10000 });
      return false;
    }
  };

  const submitRule = async (rule: InvRule) => {
    const list = rules ?? [];
    const isNew = editing?.rule === null;
    const next = isNew ? [...list, rule] : list.map((r) => (r.id === rule.id ? rule : r));
    const ok = await save(next, isNew ? t('인벤토리 "{id}"을(를) 추가했습니다', { id: rule.id }) : t('인벤토리 "{id}"을(를) 변경했습니다', { id: rule.id }));
    if (ok) setSelected(rule.id);
    return ok;
  };

  const remove = (id: string) =>
    modals.openConfirmModal({
      title: t('삭제'),
      children: <Text size="sm">
          {t('인벤토리 설정 "{id}"을(를) 삭제합니다. 이미 만들어진 인벤토리 파일은 대상 버킷에 그대로 남습니다.', { id })}
        </Text>,
      labels: { confirm: t('삭제'), cancel: t('취소') },
      confirmProps: { color: 'red' },
      onConfirm: async () => {
        if (await save((rules ?? []).filter((r) => r.id !== id), t('인벤토리 "{id}"을(를) 삭제했습니다', { id }))) setSelected(null);
      },
    });

  // 결과 폴더를 새 탭으로 연다 (대상 버킷이 같은 연결에 있을 때)
  const openResults = (r: InvRule) => {
    onClose();
    useAppStore.getState().newTab({ profileId: target.profileId, bucket: r.targetBucket, prefix: resultPrefix(r, target.bucket) });
  };

  return (
    <>
      <Modal opened onClose={onClose} size="90%" title={<Text fw={600}>{t('인벤토리 · {bucket}', { bucket: target.bucket })}</Text>}>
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
                {t('설정 추가')}
              </Button>
              <Button size="xs" variant="default" leftSection={<IconTrash size={14} />} disabled={!selected} onClick={() => selected && remove(selected)}>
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
                {t('설정을 불러오는 중…')}
              </Text>
            </Group>
          )}

          {rules && (
            <ScrollArea.Autosize mah={480}>
              <Table striped highlightOnHover stickyHeader verticalSpacing={6} layout="fixed">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{t('이름')}</Table.Th>
                    <Table.Th w={90}>{t('상태')}</Table.Th>
                    <Table.Th w={100}>{t('범위')}</Table.Th>
                    <Table.Th>{t('대상')}</Table.Th>
                    <Table.Th w={80}>{t('빈도')}</Table.Th>
                    <Table.Th w={80}>{t('형식')}</Table.Th>
                    <Table.Th w={110} />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {shown.map((r) => {
                    const canOpen = !!r.targetBucket && !r.targetBucket.includes(':');
                    return (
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
                        <Table.Td>{scopeText(r)}</Table.Td>
                        <Table.Td style={{ wordBreak: 'break-all' }}>{targetText(r)}</Table.Td>
                        <Table.Td>{r.frequency === 'Weekly' ? t('매주') : t('매일')}</Table.Td>
                        <Table.Td>{r.format}</Table.Td>
                        <Table.Td>
                          <Group gap={2} wrap="nowrap">
                            <Tooltip label={canOpen ? t('결과 보기 (새 탭에서 결과 폴더 열기)') : t('대상이 다른 계정 ARN이라 열 수 없습니다')}>
                              <ActionIcon
                                variant="subtle"
                                color="gray"
                                aria-label={t('결과 보기')}
                                disabled={!canOpen}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openResults(r);
                                }}
                              >
                                <IconFolderSearch size={16} />
                              </ActionIcon>
                            </Tooltip>
                            <Tooltip label={t('설정')}>
                              <ActionIcon
                                variant="subtle"
                                color="gray"
                                aria-label={t('설정')}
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
                                aria-label={t('설정 삭제')}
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
                    );
                  })}
                </Table.Tbody>
              </Table>
              {rules.length === 0 && (
                <Text size="sm" c="dimmed" ta="center" py="lg">
                  {t('인벤토리 설정이 없습니다. [설정 추가]로 만드세요.')}
                </Text>
              )}
            </ScrollArea.Autosize>
          )}
          <Text size="xs" c="dimmed">
            {t('추가·변경·삭제하면 바로 버킷에 저장됩니다. 인벤토리 파일은 설정한 빈도에 맞춰 스토리지가 대상 버킷에 만듭니다.')}
          </Text>
        </Stack>
      </Modal>

      <InventoryRuleModal
        open={editing}
        otherIds={(rules ?? []).filter((r) => r.id !== editing?.rule?.id).map((r) => r.id)}
        onClose={() => setEditing(null)}
        onSubmit={submitRule}
      />
    </>
  );
}
