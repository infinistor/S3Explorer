// 버킷·객체 권한(ACL) 편집 창. 버킷은 객체 소유권(Object Ownership)도 함께 바꾼다.
import { useState } from 'react';
import { ActionIcon, Alert, Badge, Button, Fieldset, Group, Radio, SegmentedControl, Select, Stack, Table, Text, TextInput } from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';

import { ObjectService, type Grant } from '../../api';
import { SettingModal, type BucketTarget } from './SettingsDialogs';
import { t, tk, tc } from '../../i18n';

export const OWNERSHIP_LABELS: Record<string, { label: string; note: string }> = {
  BucketOwnerEnforced: {
    label: tk('ACL 사용 안 함 (버킷 소유자 적용, 권장)'),
    note: tk('모든 객체를 버킷 소유자가 소유하고 ACL은 무시합니다. 권한은 버킷 정책으로만 관리합니다.'),
  },
  BucketOwnerPreferred: {
    label: tk('ACL 사용 · 버킷 소유자 선호'),
    note: tk('다른 계정이 bucket-owner-full-control ACL로 올린 객체는 버킷 소유자가 소유합니다.'),
  },
  ObjectWriter: {
    label: tk('ACL 사용 · 객체 작성자'),
    note: tk('객체를 올린 계정이 객체를 소유합니다.'),
  },
};

const GROUPS: { value: string; label: string }[] = [
  { value: 'http://acs.amazonaws.com/groups/global/AllUsers', label: tk('모든 사용자 (AllUsers, 공개)') },
  { value: 'http://acs.amazonaws.com/groups/global/AuthenticatedUsers', label: tk('인증된 모든 AWS 사용자 (AuthenticatedUsers)') },
  { value: 'http://acs.amazonaws.com/groups/s3/LogDelivery', label: tk('로그 전달 그룹 (LogDelivery)') },
];

const TYPES = [
  { value: 'CanonicalUser', label: tk('사용자 ID') },
  { value: 'Group', label: tk('그룹') },
  { value: 'AmazonCustomerByEmail', label: tk('이메일') },
];

const PERMISSIONS = [
  { value: 'FULL_CONTROL', label: tk('모든 권한 (FULL_CONTROL)') },
  { value: 'READ', label: tk('읽기 (READ)') },
  { value: 'WRITE', label: tk('쓰기 (WRITE)') },
  { value: 'READ_ACP', label: tk('ACL 읽기 (READ_ACP)') },
  { value: 'WRITE_ACP', label: tk('ACL 쓰기 (WRITE_ACP)') },
];

const BUCKET_CANNED: { value: string; note: string }[] = [
  { value: 'private', note: tk('소유자만 모든 권한 (기본)') },
  { value: 'public-read', note: tk('모든 사람이 객체 목록을 볼 수 있음') },
  { value: 'public-read-write', note: tk('모든 사람이 목록 보기·업로드·삭제 가능 (권장하지 않음)') },
  { value: 'authenticated-read', note: tk('인증된 모든 AWS 사용자가 목록을 볼 수 있음') },
  { value: 'log-delivery-write', note: tk('로그 전달 그룹이 로그를 쓸 수 있음 (서버 액세스 로그 대상 버킷용)') },
];

const OBJECT_CANNED: { value: string; note: string }[] = [
  { value: 'private', note: tk('소유자만 모든 권한 (기본)') },
  { value: 'public-read', note: tk('모든 사람이 읽기 가능') },
  { value: 'public-read-write', note: tk('모든 사람이 읽기·쓰기 가능 (권장하지 않음)') },
  { value: 'authenticated-read', note: tk('인증된 모든 AWS 사용자가 읽기 가능') },
  { value: 'aws-exec-read', note: tk('EC2가 AMI 번들을 읽을 수 있음') },
  { value: 'bucket-owner-read', note: tk('버킷 소유자가 읽기 가능') },
  { value: 'bucket-owner-full-control', note: tk('버킷 소유자도 모든 권한') },
];

interface Props {
  target: BucketTarget & { key?: string };
  ownerId: string;
  grants: Grant[];
  /** 버킷만: 현재 객체 소유권. undefined면 이 스토리지는 소유권 설정을 지원하지 않음 */
  ownership?: string;
  onClose: () => void;
  onSaved: () => void;
}

type Row = { type: string; value: string; permission: string };

const toRow = (g: Grant): Row => ({
  type: g.type || 'CanonicalUser',
  value: g.type === 'Group' ? g.uri : g.type === 'AmazonCustomerByEmail' ? g.email : g.id,
  permission: g.permission,
});

const toGrant = (r: Row): Grant => ({
  grantee: '',
  type: r.type,
  id: r.type === 'CanonicalUser' ? r.value.trim() : '',
  uri: r.type === 'Group' ? r.value : '',
  email: r.type === 'AmazonCustomerByEmail' ? r.value.trim() : '',
  permission: r.permission,
});

export function AclModal({ target, ownerId, grants, ownership, onClose, onSaved }: Props) {
  const isObject = !!target.key;
  const [rows, setRows] = useState<Row[]>(() => grants.map(toRow));
  const [mode, setMode] = useState<'grants' | 'canned'>('grants');
  const [canned, setCanned] = useState('private');
  const [aclDirty, setAclDirty] = useState(false);
  const [owner, setOwner] = useState(ownership ?? '');

  const ownershipChanged = ownership !== undefined && owner !== ownership;
  const aclDisabled = owner === 'BucketOwnerEnforced';
  // ACL을 끄려면(버킷 소유자 적용) 버킷 ACL에 소유자 외 권한이 없어야 한다. 남아 있으면 먼저 private로 바꾼다.
  const extraGrants = grants.filter((g) => !(g.type === 'CanonicalUser' && g.id === ownerId && g.permission === 'FULL_CONTROL'));
  const resetBeforeDisable = !isObject && ownershipChanged && aclDisabled && extraGrants.length > 0;
  const perms = (isObject ? PERMISSIONS.filter((p) => p.value !== 'WRITE') : PERMISSIONS).map((p) => ({ ...p, label: t(p.label) })); // 객체에는 WRITE가 없다
  const types = TYPES.map((ty) => ({ ...ty, label: t(ty.label) }));
  const groups = GROUPS.map((g) => ({ ...g, label: t(g.label) }));
  const name = isObject ? target.key!.slice(target.key!.lastIndexOf('/') + 1) : target.bucket;

  const edit = (i: number, patch: Partial<Row>) => {
    setRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    setAclDirty(true);
  };

  const save = async (): Promise<string> => {
    const applyAcl = async () => {
      const input = mode === 'canned' ? { canned, ownerId, grants: [] } : { canned: '', ownerId, grants: rows.map(toGrant) };
      if (isObject) await ObjectService.SetObjectACL(target.profileId, target.bucket, target.key!, input);
      else await ObjectService.SetBucketACL(target.profileId, target.bucket, input);
    };
    const doAcl = aclDirty && !aclDisabled;
    if (!doAcl && !ownershipChanged) return t('바꾼 내용이 없습니다');
    // ACL을 끄는 경우는 권한을 먼저 private로 정리하고, 켜는 경우는 소유권을 먼저 바꾼 뒤 권한을 바꾼다
    if (resetBeforeDisable) await ObjectService.SetBucketACL(target.profileId, target.bucket, { canned: 'private', ownerId, grants: [] });
    if (ownershipChanged) await ObjectService.SetBucketOwnership(target.profileId, target.bucket, owner);
    if (doAcl) await applyAcl();
    onSaved();
    if (resetBeforeDisable) return t('권한을 private(소유자만)로 바꾸고 ACL을 껐습니다');
    return ownershipChanged && doAcl ? t('객체 소유권과 권한을 바꿨습니다') : ownershipChanged ? t('객체 소유권을 바꿨습니다') : t('권한을 바꿨습니다');
  };

  return (
    <SettingModal title={isObject ? t('객체 권한 (ACL) · {name}', { name }) : t('버킷 권한 (ACL) · {name}', { name })} size="xl" onClose={onClose} onSave={save}>
      {ownership !== undefined && (
        <Fieldset legend={t('객체 소유권')}>
          <Radio.Group value={owner} onChange={setOwner}>
            <Stack gap={6}>
              {Object.entries(OWNERSHIP_LABELS).map(([v, o]) => (
                <Radio key={v} value={v} label={t(o.label)} description={t(o.note)} />
              ))}
              {ownership === '' && <Radio value="" label={t('설정 안 됨')} description={t('스토리지 기본값을 따릅니다.')} />}
            </Stack>
          </Radio.Group>
        </Fieldset>
      )}

      <Fieldset legend={t('권한 (ACL)')} disabled={aclDisabled}>
        <Stack gap="sm">
          {aclDisabled && !resetBeforeDisable && (
            <Alert color="gray" p="xs">
              {t('객체 소유권이 "ACL 사용 안 함"이라 ACL을 바꿀 수 없습니다. 권한은 버킷 정책으로 관리하세요.')}
            </Alert>
          )}
          {resetBeforeDisable && (
            <Alert color="yellow" p="xs">
              {t('ACL을 끄려면 소유자 외의 권한이 없어야 합니다. 저장하면 소유자 외의 권한 {count}개를 지우고(private, 소유자만) ACL을 끕니다. 그 뒤 권한은 버킷 정책으로 관리하세요.', { count: extraGrants.length })}
            </Alert>
          )}
          <SegmentedControl
            value={mode}
            onChange={(v) => {
              setMode(v as 'grants' | 'canned');
              setAclDirty(true);
            }}
            data={[
              { value: 'grants', label: t('직접 지정') },
              { value: 'canned', label: t('미리 정의된 ACL') },
            ]}
            w={260}
          />

          {mode === 'grants' ? (
            <>
              <Table withTableBorder verticalSpacing={4} layout="fixed">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th w={110}>{tc('acl', '대상 유형')}</Table.Th>
                    <Table.Th>{tc('acl', '대상')}</Table.Th>
                    <Table.Th w={230}>{t('권한')}</Table.Th>
                    <Table.Th w={40} />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {rows.map((r, i) => (
                    <Table.Tr key={i}>
                      <Table.Td>
                        <Select
                          size="xs"
                          data={types}
                          value={r.type}
                          allowDeselect={false}
                          onChange={(v) => v && edit(i, { type: v, value: v === 'Group' ? GROUPS[0].value : '' })}
                        />
                      </Table.Td>
                      <Table.Td>
                        {r.type === 'Group' ? (
                          <Select size="xs" data={groups} value={r.value} allowDeselect={false} onChange={(v) => v && edit(i, { value: v })} />
                        ) : (
                          <TextInput
                            size="xs"
                            placeholder={r.type === 'CanonicalUser' ? t('정식 사용자 ID (64자리 16진수)') : 'user@example.com'}
                            value={r.value}
                            onChange={(e) => edit(i, { value: e.currentTarget.value })}
                            rightSectionWidth={56}
                            rightSection={
                              r.type === 'CanonicalUser' && r.value && r.value === ownerId ? (
                                <Badge size="xs" variant="light">
                                  {t('소유자')}
                                </Badge>
                              ) : null
                            }
                          />
                        )}
                      </Table.Td>
                      <Table.Td>
                        <Select size="xs" data={perms} value={r.permission} allowDeselect={false} onChange={(v) => v && edit(i, { permission: v })} />
                      </Table.Td>
                      <Table.Td>
                        <ActionIcon
                          variant="subtle"
                          color="red"
                          aria-label={t('권한 삭제')}
                          onClick={() => {
                            setRows((prev) => prev.filter((_, j) => j !== i));
                            setAclDirty(true);
                          }}
                        >
                          <IconTrash size={16} />
                        </ActionIcon>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
              {rows.length === 0 && (
                <Text size="xs" c="orange">
                  {t('권한이 하나도 없으면 소유자도 ACL로는 접근할 수 없습니다(소유자는 ACL 변경은 계속 할 수 있음).')}
                </Text>
              )}
              <Group gap="xs">
                <Button
                  size="compact-sm"
                  variant="light"
                  leftSection={<IconPlus size={14} />}
                  onClick={() => {
                    setRows((prev) => [...prev, { type: 'Group', value: GROUPS[0].value, permission: 'READ' }]);
                    setAclDirty(true);
                  }}
                >
                  {t('권한 추가')}
                </Button>
              </Group>
              <Text size="xs" c="dimmed">
                {t('저장하면 목록 전체로 권한을 바꿉니다. 이메일 대상은 일부 AWS 리전에서만 쓸 수 있습니다.')}
              </Text>
            </>
          ) : (
            <Radio.Group
              value={canned}
              onChange={(v) => {
                setCanned(v);
                setAclDirty(true);
              }}
            >
              <Stack gap={6}>
                {(isObject ? OBJECT_CANNED : BUCKET_CANNED).map((a) => (
                  <Radio key={a.value} value={a.value} label={a.value} description={t(a.note)} />
                ))}
              </Stack>
            </Radio.Group>
          )}
        </Stack>
      </Fieldset>
    </SettingModal>
  );
}
