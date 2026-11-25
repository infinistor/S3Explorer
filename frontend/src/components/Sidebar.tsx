import { useCallback, useEffect, useState } from 'react';
import {
  ActionIcon,
  Alert,
  Button,
  Group,
  Loader,
  Menu,
  NavLink,
  ScrollArea,
  Stack,
  Text,
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import {
  IconBucket,
  IconCloud,
  IconDots,
  IconEdit,
  IconPlus,
  IconRefresh,
  IconServer,
  IconTrash,
} from '@tabler/icons-react';

import { BrowserService, Kind, ProfileService, type Bucket, type ProfileView } from '../api';
import { errorMessage, isCancelError } from '../lib/errors';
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

function ProfileNode({ profile, onEdit }: { profile: ProfileView; onEdit: () => void }) {
  const location = useAppStore((s) => s.location);
  const navigate = useAppStore((s) => s.navigate);
  const loadProfiles = useAppStore((s) => s.loadProfiles);
  const clearProfile = useAppStore((s) => s.clearProfile);

  const [opened, setOpened] = useState(false);
  const [buckets, setBuckets] = useState<Bucket[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isCurrent = location?.profileId === profile.id;

  const loadBuckets = useCallback(() => {
    setLoading(true);
    setError(null);
    const call = BrowserService.ListBuckets(profile.id);
    call
      .then((bs) => setBuckets(bs ?? []))
      .catch((err) => {
        if (!isCancelError(err)) setError(errorMessage(err));
      })
      .finally(() => setLoading(false));
    return () => {
      void call.cancel();
    };
  }, [profile.id]);

  // 펼칠 때 한 번 불러오고, 프로필 설정이 바뀌거나 버킷이 생기거나 지워지면 다시 불러온다.
  const bucketsVersion = useAppStore((s) => s.bucketsVersion);
  useEffect(() => {
    setBuckets(null);
  }, [profile, bucketsVersion]);
  useEffect(() => {
    if (opened && buckets === null) return loadBuckets();
  }, [opened, buckets, loadBuckets]);

  // 다른 곳(버킷 목록 화면 등)에서 이 프로필로 이동하면 자동으로 펼친다.
  useEffect(() => {
    if (isCurrent) setOpened(true);
  }, [isCurrent]);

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
      opened={opened}
      onChange={setOpened}
      active={isCurrent && !location?.bucket}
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
            <Menu.Item leftSection={<IconRefresh size={14} />} onClick={() => setBuckets(null)}>
              버킷 목록 새로고침
            </Menu.Item>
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
      childrenOffset={18}
    >
      {loading && (
        <Group gap="xs" px="sm" py={6}>
          <Loader size="xs" />
          <Text size="xs" c="dimmed">
            버킷 목록 불러오는 중…
          </Text>
        </Group>
      )}
      {error && (
        <Alert color="red" p="xs" my={4} title="버킷 목록 조회 실패">
          <Text size="xs">{error}</Text>
        </Alert>
      )}
      {buckets?.length === 0 && !loading && (
        <Text size="xs" c="dimmed" px="sm" py={6}>
          버킷이 없습니다
        </Text>
      )}
      {buckets?.map((b) => (
        <NavLink
          key={b.name}
          label={b.name}
          leftSection={<IconBucket size={16} />}
          active={isCurrent && location?.bucket === b.name}
          onClick={() => navigate({ profileId: profile.id, bucket: b.name, prefix: '' })}
          onAuxClick={(e) => {
            if (e.button === 1) useAppStore.getState().newTab({ profileId: profile.id, bucket: b.name, prefix: '' }); // 가운데 버튼: 새 탭
          }}
        />
      ))}
    </NavLink>
  );
}
