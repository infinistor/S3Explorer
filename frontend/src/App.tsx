import { useEffect, useState } from 'react';
import {
  ActionIcon,
  AppShell,
  Group,
  Text,
  Tooltip,
  useComputedColorScheme,
  useMantineColorScheme,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconListDetails, IconMoon, IconSettings, IconSun } from '@tabler/icons-react';

import { ProfileService, SystemService, type ProfileView } from './api';
import { Explorer } from './components/Explorer';
import { ProfileModal } from './components/ProfileModal';
import { RequestLogModal } from './components/RequestLogModal';
import { SettingsModal } from './components/SettingsModal';
import { AppLogo } from './components/AppLogo';
import { Sidebar } from './components/Sidebar';
import { TabBar } from './components/TabBar';
import { TransferPanel } from './components/TransferPanel';
import { errorMessage } from './lib/errors';
import { useAppStore } from './stores/app';
import { useSettings } from './stores/settings';
import { startTransferSync } from './stores/transfers';
import { t } from './i18n';

function ColorSchemeToggle() {
  const { setColorScheme } = useMantineColorScheme();
  const computed = useComputedColorScheme('light');
  const next = computed === 'dark' ? 'light' : 'dark';

  return (
    <Tooltip label={next === 'dark' ? t('다크 모드') : t('라이트 모드')}>
      <ActionIcon variant="default" size="lg" aria-label={t('테마 전환')} onClick={() => setColorScheme(next)}>
        {computed === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
      </ActionIcon>
    </Tooltip>
  );
}

export default function App() {
  const loadProfiles = useAppStore((s) => s.loadProfiles);
  const navigate = useAppStore((s) => s.navigate);

  const [version, setVersion] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [modal, setModal] = useState<{ opened: boolean; editing: ProfileView | null; folder?: string }>({
    opened: false,
    editing: null,
  });

  useEffect(() => {
    startTransferSync();
    useSettings
      .getState()
      .load()
      .catch(() => {});
    loadProfiles().catch((err) =>
      notifications.show({ color: 'red', title: t('연결 목록을 불러오지 못했습니다'), message: errorMessage(err) }),
    );
    SystemService.Info()
      .then((i) => setVersion(i.version))
      .catch(() => {});
    ProfileService.SecretStorage()
      .then((s) => {
        if (!s.persistent) {
          notifications.show({
            color: 'yellow',
            autoClose: false,
            title: t('OS 키체인을 사용할 수 없습니다'),
            message: t('Secret Key는 앱을 종료하면 사라집니다. 다시 실행하면 연결 편집에서 다시 입력해야 합니다.'),
          });
        }
      })
      .catch(() => {});
  }, [loadProfiles]);

  const onSaved = async (p: ProfileView) => {
    const isNew = !modal.editing;
    setModal({ opened: false, editing: null });
    await loadProfiles();
    if (isNew) navigate({ profileId: p.id, bucket: '', prefix: '' });
  };

  return (
    <AppShell header={{ height: 48 }} navbar={{ width: 280, breakpoint: 0 }} padding="sm">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Group gap="xs">
            <AppLogo size={24} />
            <Text fw={600}>S3 Explorer</Text>
            {version && (
              <Text size="xs" c="dimmed">
                {version}
              </Text>
            )}
          </Group>
          <Group gap="xs">
            <Tooltip label={t('요청 로그')}>
              <ActionIcon variant="default" size="lg" aria-label={t('요청 로그')} onClick={() => setLogOpen(true)}>
                <IconListDetails size={18} />
              </ActionIcon>
            </Tooltip>
            <Tooltip label={t('설정')}>
              <ActionIcon variant="default" size="lg" aria-label={t('설정')} onClick={() => setSettingsOpen(true)}>
                <IconSettings size={18} />
              </ActionIcon>
            </Tooltip>
            <ColorSchemeToggle />
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar p="xs">
        <Sidebar
          onCreate={(folder) => setModal({ opened: true, editing: null, folder })}
          onEdit={(p) => setModal({ opened: true, editing: p })}
        />
      </AppShell.Navbar>

      <AppShell.Main h="100dvh" style={{ display: 'flex', flexDirection: 'column' }}>
        <TabBar />
        <div style={{ flex: 1, minHeight: 0 }}>
          <Explorer />
        </div>
        <TransferPanel />
      </AppShell.Main>

      <SettingsModal opened={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <RequestLogModal opened={logOpen} onClose={() => setLogOpen(false)} />
      <ProfileModal
        opened={modal.opened}
        editing={modal.editing}
        initialFolder={modal.folder}
        onClose={() => setModal({ opened: false, editing: null })}
        onSaved={onSaved}
      />
    </AppShell>
  );
}
