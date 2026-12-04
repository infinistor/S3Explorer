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
import { PLACEHOLDER_ROLE, parseRule, scopeText, toRaw, type RpRule } from './model';
import { ReplicationRuleModal } from './ReplicationRuleModal';
import { t } from '../../i18n';

export interface ReplicationTarget {
  profileId: string;
  bucket: string;
  /** 버킷 버전 관리 상태 (Enabled가 아니면 규칙을 추가할 수 없음) */
  versioning: string;
}

interface Props {
  target: ReplicationTarget | null;
  onClose: () => void;
  onChanged: () => void;
  onEditJson: () => void;
}

/** 복제 규칙 목록. 추가·변경·삭제할 때마다 버킷 복제 설정 전체를 저장한다(실패하면 목록 유지). */
export function ReplicationManager({ target, onClose, onChanged, onEditJson }: Props) {
  const [rules, setRules] = useState<RpRule[] | null>(null);
  const [role, setRole] = useState('');
  const [savedRole, setSavedRole] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<{ rule: RpRule | null } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [savingRole, setSavingRole] = useState(false);

  useEffect(() => {
    if (!target) return;
    setRules(null);
    setLoadError(null);
    setSelected(null);
    const call = ObjectService.GetBucketConfig(target.profileId, target.bucket, ConfigKind.ConfigReplication);
    call
      .then((text) => {
        const doc = text ? JSON.parse(text) : {};
        const r = typeof doc.Role === 'string' && doc.Role ? doc.Role : '';
        setRole(r || PLACEHOLDER_ROLE);
        setSavedRole(r);
        setRules((Array.isArray(doc.Rules) ? doc.Rules : []).map(parseRule));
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
      [r.id, r.enabled ? t('활성화') : t('비활성화'), scopeText(r), String(r.priority), r.targetBucket, r.targetRegion].some((s) =>
        s.toLowerCase().includes(q),
      ),
    );
  }, [rules, search]);

  if (!target) return null;
  const versioningOn = target.versioning === 'Enabled';
  const nextPriority = Math.max(0, ...(rules ?? []).map((r) => (r.priority === '' ? 0 : r.priority))) + 1;

  const save = async (next: RpRule[], message: string): Promise<boolean> => {
    const text = next.length ? JSON.stringify({ Role: role.trim(), Rules: next.map(toRaw) }, null, 2) : '';
    try {
      await ObjectService.PutBucketConfig(target.profileId, target.bucket, ConfigKind.ConfigReplication, text);
      setRules(next);
      setSavedRole(next.length ? role.trim() : '');
      notifications.show({ color: 'green', message });
      onChanged();
      return true;
    } catch (err) {
      notifications.show({ color: 'red', title: t('저장하지 못했습니다'), message: errorMessage(err), autoClose: 10000 });
      return false;
    }
  };

  const submitRule = async (rule: RpRule) => {
    const list = rules ?? [];
    const isNew = editing?.rule === null;
    const next = isNew ? [...list, rule] : list.map((r) => (r.id === rule.id ? rule : r));
    const ok = await save(next, isNew ? t('복제 규칙 "{id}"을(를) 추가했습니다', { id: rule.id }) : t('복제 규칙 "{id}"을(를) 변경했습니다', { id: rule.id }));
    if (ok) setSelected(rule.id);
    return ok;
  };

  const remove = (id: string) =>
    modals.openConfirmModal({
      title: t('삭제'),
      children: (
        <Text size="sm">{t('복제 규칙 "{id}"을(를) 삭제합니다. 이미 복제된 객체는 대상 버킷에 그대로 남습니다.', { id })}</Text>
      ),
      labels: { confirm: t('삭제'), cancel: t('취소') },
      confirmProps: { color: 'red' },
      onConfirm: async () => {
        if (await save((rules ?? []).filter((r) => r.id !== id), t('복제 규칙 "{id}"을(를) 삭제했습니다', { id }))) setSelected(null);
      },
    });

  const applyRole = async () => {
    setSavingRole(true);
    try {
      await save(rules ?? [], t('복제 역할을 저장했습니다'));
    } finally {
      setSavingRole(false);
    }
  };

  return (
    <>
      <Modal opened onClose={onClose} size="90%" title={<Text fw={600}>{t('복제 규칙 · {bucket}', { bucket: target.bucket })}</Text>}>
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
              <Tooltip label={t('버전 관리가 활성화되어야 복제 규칙을 추가할 수 있습니다.')} disabled={versioningOn}>
                <span>
                  <Button
                    size="xs"
                    leftSection={<IconPlus size={14} />}
                    disabled={!rules || !versioningOn}
                    onClick={() => setEditing({ rule: null })}
                  >
                    {t('규칙 추가')}
                  </Button>
                </span>
              </Tooltip>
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

          {!versioningOn && (
            <Alert color="yellow">
              {t('이 버킷은 버전 관리가 켜져 있지 않아 복제 규칙을 추가할 수 없습니다. 버킷 정보의 "버전 관리"에서 먼저 켜세요. 대상 버킷도 버전 관리가 켜져 있어야 합니다.')}
            </Alert>
          )}

          <Group gap="xs" align="flex-end" wrap="nowrap">
            <TextInput
              size="xs"
              style={{ flex: 1 }}
              label={t('복제 역할 (IAM Role ARN)')}
              description={t('AWS에서는 복제 권한이 있는 실제 IAM 역할이 필요합니다. 역할을 쓰지 않는 S3 호환 스토리지는 기본값 그대로 두면 됩니다.')}
              value={role}
              onChange={(e) => setRole(e.currentTarget.value)}
            />
            {(rules?.length ?? 0) > 0 && role.trim() !== savedRole && (
              <Button size="xs" variant="light" loading={savingRole} disabled={!role.trim()} onClick={applyRole}>
                {t('역할 저장')}
              </Button>
            )}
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
            <ScrollArea.Autosize mah={440}>
              <Table striped highlightOnHover stickyHeader verticalSpacing={6} layout="fixed">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{t('복제 규칙 이름')}</Table.Th>
                    <Table.Th w={90}>{t('상태')}</Table.Th>
                    <Table.Th w={100}>{t('범위')}</Table.Th>
                    <Table.Th w={90}>{t('우선 순위')}</Table.Th>
                    <Table.Th>{t('대상 버킷')}</Table.Th>
                    <Table.Th w={140}>{t('대상 리전')}</Table.Th>
                    <Table.Th w={100}>{t('삭제 마커')}</Table.Th>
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
                      <Table.Td>{scopeText(r)}</Table.Td>
                      <Table.Td>{r.priority}</Table.Td>
                      <Table.Td style={{ wordBreak: 'break-all' }}>
                        {r.targetBucket}
                        {r.storageClass && (
                          <Text span size="xs" c="dimmed">
                            {' '}
                            ({r.storageClass})
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td>{r.targetRegion || '-'}</Table.Td>
                      <Table.Td>{r.deleteMarker ? t('동기화') : '-'}</Table.Td>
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
                  {versioningOn ? t('복제 규칙이 없습니다. [규칙 추가]로 만드세요.') : t('복제 규칙이 없습니다.')}
                </Text>
              )}
            </ScrollArea.Autosize>
          )}
          <Text size="xs" c="dimmed">
            {t('추가·변경·삭제하면 바로 버킷에 저장됩니다. 규칙을 두 번 누르거나 설정 버튼으로 상세 설정을 엽니다.')}
          </Text>
        </Stack>
      </Modal>

      <ReplicationRuleModal
        open={editing}
        others={(rules ?? []).filter((r) => r.id !== editing?.rule?.id)}
        nextPriority={nextPriority}
        onClose={() => setEditing(null)}
        onSubmit={submitRule}
      />
    </>
  );
}
