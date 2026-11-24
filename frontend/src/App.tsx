import { useEffect, useState } from 'react';
import {
  ActionIcon,
  AppShell,
  Button,
  Card,
  Code,
  Group,
  Stack,
  Table,
  Text,
  Title,
  Tooltip,
  useComputedColorScheme,
  useMantineColorScheme,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconBucket, IconMoon, IconPlus, IconSun } from '@tabler/icons-react';

import { SystemService, type SystemInfo } from '../bindings/s3-explorer/internal/services';

function ColorSchemeToggle() {
  const { setColorScheme } = useMantineColorScheme();
  const computed = useComputedColorScheme('light');
  const next = computed === 'dark' ? 'light' : 'dark';

  return (
    <Tooltip label={next === 'dark' ? '다크 모드' : '라이트 모드'}>
      <ActionIcon
        variant="default"
        size="lg"
        aria-label="테마 전환"
        onClick={() => setColorScheme(next)}
      >
        {computed === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
      </ActionIcon>
    </Tooltip>
  );
}

function SystemInfoCard() {
  const [info, setInfo] = useState<SystemInfo | null>(null);

  useEffect(() => {
    SystemService.Info()
      .then(setInfo)
      .catch((err: unknown) => {
        notifications.show({ color: 'red', title: '앱 정보 조회 실패', message: String(err) });
      });
  }, []);

  const rows: [string, string | undefined][] = [
    ['버전', info?.version],
    ['Go', info?.goVersion],
    ['OS / Arch', info ? `${info.os} / ${info.arch}` : undefined],
  ];

  return (
    <Card withBorder padding="lg" maw={480}>
      <Stack gap="xs">
        <Title order={4}>{info?.appName ?? 'S3 Explorer'}</Title>
        <Text size="sm" c="dimmed">
          Go 백엔드의 <Code>SystemService.Info()</Code> 호출 결과입니다.
        </Text>
        <Table withRowBorders={false} verticalSpacing={4}>
          <Table.Tbody>
            {rows.map(([label, value]) => (
              <Table.Tr key={label}>
                <Table.Td w={100} c="dimmed">
                  {label}
                </Table.Td>
                <Table.Td>{value ?? '…'}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Stack>
    </Card>
  );
}

export default function App() {
  return (
    <AppShell header={{ height: 48 }} navbar={{ width: 260, breakpoint: 0 }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Group gap="xs">
            <IconBucket size={22} />
            <Text fw={600}>S3 Explorer</Text>
          </Group>
          <ColorSchemeToggle />
        </Group>
      </AppShell.Header>

      <AppShell.Navbar p="sm">
        <Stack gap="sm">
          <Group justify="space-between">
            <Text size="sm" fw={600}>
              연결
            </Text>
            <Tooltip label="M1에서 구현 예정">
              <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} disabled>
                새 연결
              </Button>
            </Tooltip>
          </Group>
          <Text size="sm" c="dimmed">
            등록된 연결 프로필이 없습니다.
          </Text>
        </Stack>
      </AppShell.Navbar>

      <AppShell.Main>
        <SystemInfoCard />
      </AppShell.Main>
    </AppShell>
  );
}
