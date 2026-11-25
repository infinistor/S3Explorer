import { ActionIcon, Button, Group, Menu, NavLink, ScrollArea, Stack, Text } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconCloud, IconDots, IconEdit, IconPlus, IconServer, IconTrash } from '@tabler/icons-react';

import { Kind, ProfileService, type ProfileView } from '../api';
import { errorMessage } from '../lib/errors';
import { useAppStore } from '../stores/app';

interface Props {
  onCreate: () => void;
  onEdit: (p: ProfileView) => void;
}

export function Sidebar({ onCreate, onEdit }: Props) {
  const profiles = useAppStore((s) => s.profiles);
  const profilesLoaded = useAppStore((s) => s.profilesLoaded);

  return (
    <Stack gap="xs" h="100%">
      <Group justify="space-between" px={4}>
        <Text size="sm" fw={600}>
          연결
        </Text>
        <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={onCreate}>
          새 연결
        </Button>
      </Group>
      <ScrollArea style={{ flex: 1 }} type="auto">
        {profilesLoaded && profiles.length === 0 && (
          <Text size="sm" c="dimmed" px={4}>
            등록된 연결이 없습니다. [새 연결]로 추가하세요.
          </Text>
        )}
        {profiles.map((p) => (
          <ProfileNode key={p.id} profile={p} onEdit={() => onEdit(p)} />
        ))}
      </ScrollArea>
    </Stack>
  );
}

// 연결 하나. 누르면 오른쪽에 버킷 목록을 연다 (버킷은 사이드바에 펼치지 않는다).
function ProfileNode({ profile, onEdit }: { profile: ProfileView; onEdit: () => void }) {
  const location = useAppStore((s) => s.location);
  const navigate = useAppStore((s) => s.navigate);
  const loadProfiles = useAppStore((s) => s.loadProfiles);
  const clearProfile = useAppStore((s) => s.clearProfile);

  const isCurrent = location?.profileId === profile.id;

  const confirmDelete = () =>
    modals.openConfirmModal({
      title: '연결 삭제',
      children: (
        <Text size="sm">
          "{profile.name}" 연결을 삭제합니다. 저장된 Secret Key도 함께 삭제됩니다. S3의 데이터는 삭제되지 않습니다.
        </Text>
      ),
      labels: { confirm: '삭제', cancel: '취소' },
      confirmProps: { color: 'red' },
      onConfirm: async () => {
        try {
          await ProfileService.Delete(profile.id);
          clearProfile(profile.id);
          await loadProfiles();
        } catch (err) {
          notifications.show({ color: 'red', title: '삭제 실패', message: errorMessage(err) });
        }
      },
    });

  const Icon = profile.kind === Kind.KindAWS ? IconCloud : IconServer;

  return (
    <NavLink
      label={profile.name}
      description={profile.endpoint || 'AWS S3'}
      leftSection={<Icon size={18} />}
      active={isCurrent}
      onClick={() => navigate({ profileId: profile.id, bucket: '', prefix: '' })}
      onAuxClick={(e) => {
        if (e.button === 1) useAppStore.getState().newTab({ profileId: profile.id, bucket: '', prefix: '' }); // 가운데 버튼: 새 탭
      }}
      rightSection={
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              aria-label="연결 메뉴"
              onClick={(e) => e.stopPropagation()}
            >
              <IconDots size={16} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
            <Menu.Item leftSection={<IconEdit size={14} />} onClick={onEdit}>
              편집
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={confirmDelete}>
              삭제
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      }
    />
  );
}
