import { ActionIcon, Group, ScrollArea, Text, Tooltip, UnstyledButton } from '@mantine/core';
import { useHotkeys } from '@mantine/hooks';
import { IconBucket, IconFolder, IconPlus, IconServer, IconX } from '@tabler/icons-react';

import type { ProfileView } from '../api';
import { useAppStore, type Location } from '../stores/app';
import classes from './TabBar.module.css';
import { t } from '../i18n';

function tabTitle(loc: Location | null, profiles: ProfileView[]): string {
  if (!loc) return t('새 탭');
  if (!loc.bucket) return profiles.find((p) => p.id === loc.profileId)?.name ?? t('버킷 목록');
  if (!loc.prefix) return loc.bucket;
  const parts = loc.prefix.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? loc.bucket;
}

function tabPath(loc: Location | null, profiles: ProfileView[]): string {
  if (!loc) return t('위치를 선택하지 않음');
  const profile = profiles.find((p) => p.id === loc.profileId)?.name ?? '';
  return loc.bucket ? `${profile} / ${loc.bucket}/${loc.prefix}` : `${profile} / ${t('버킷 목록')}`;
}

/** 탐색 탭 목록. Ctrl+T 새 탭, Ctrl+W 닫기, Ctrl+Tab·Ctrl+Shift+Tab 이동 */
export function TabBar() {
  const tabs = useAppStore((s) => s.tabs);
  const activeTab = useAppStore((s) => s.activeTab);
  const location = useAppStore((s) => s.location);
  const profiles = useAppStore((s) => s.profiles);
  const { newTab, closeTab, switchTab, cycleTab } = useAppStore.getState();

  useHotkeys(
    [
      ['mod+T', () => newTab()],
      ['mod+W', () => closeTab(useAppStore.getState().activeTab)],
      ['ctrl+Tab', () => cycleTab(1)],
      ['ctrl+shift+Tab', () => cycleTab(-1)],
    ],
    [], // 입력 칸에서도 동작
  );

  const canClose = tabs.length > 1;
  return (
    <Group gap={0} wrap="nowrap" className={classes.bar}>
      <ScrollArea type="never" style={{ flex: 1, minWidth: 0 }}>
        <Group gap={2} wrap="nowrap">
          {tabs.map((tab) => {
            const active = tab.id === activeTab;
            const loc = active ? location : tab.location; // 현재 탭은 탭 목록보다 최신 값을 쓴다
            const Icon = !loc ? IconPlus : !loc.bucket ? IconServer : loc.prefix ? IconFolder : IconBucket;
            return (
              <Tooltip key={tab.id} label={tabPath(loc, profiles)} openDelay={500}>
                <UnstyledButton
                  className={classes.tab}
                  data-active={active || undefined}
                  onClick={() => switchTab(tab.id)}
                  onAuxClick={(e) => {
                    if (e.button === 1 && canClose) closeTab(tab.id); // 가운데 버튼으로 닫기
                  }}
                  aria-label={t('탭: {title}', { title: tabTitle(loc, profiles) })}
                >
                  <Icon size={14} className={classes.icon} />
                  <Text size="xs" truncate className={classes.title}>
                    {tabTitle(loc, profiles)}
                  </Text>
                  {canClose && (
                    <ActionIcon
                      component="span"
                      size={16}
                      variant="subtle"
                      color="gray"
                      className={classes.close}
                      aria-label={t('탭 닫기')}
                      onClick={(e) => {
                        e.stopPropagation();
                        closeTab(tab.id);
                      }}
                    >
                      <IconX size={12} />
                    </ActionIcon>
                  )}
                </UnstyledButton>
              </Tooltip>
            );
          })}
        </Group>
      </ScrollArea>
      <Tooltip label={t('새 탭 (Ctrl+T)')}>
        <ActionIcon variant="subtle" color="gray" size="sm" ml={4} aria-label={t('새 탭')} onClick={() => newTab()}>
          <IconPlus size={14} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}
