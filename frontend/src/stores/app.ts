import { create } from 'zustand';

import { ProfileService, type Folder, type ProfileView } from '../api';

// 탐색 위치. bucket이 비어 있으면 버킷 목록 화면이다.
export interface Location {
  profileId: string;
  bucket: string;
  prefix: string; // "" 또는 "/"로 끝나는 문자열
}

export function sameLocation(a: Location | null, b: Location | null): boolean {
  return !!a && !!b && a.profileId === b.profileId && a.bucket === b.bucket && a.prefix === b.prefix;
}

// prefix의 상위 폴더. 루트면 null.
export function parentPrefix(prefix: string): string | null {
  if (!prefix) return null;
  const trimmed = prefix.slice(0, -1);
  const i = trimmed.lastIndexOf('/');
  return i < 0 ? '' : trimmed.slice(0, i + 1);
}

// 탭 하나의 탐색 상태
export interface Tab {
  id: string;
  location: Location | null;
  back: Location[];
  forward: Location[];
}

let tabSeq = 0;
const newTabId = () => `tab-${++tabSeq}`;

// 사이드바 표시 순서: 폴더 순서대로 각 폴더의 연결, 그다음 폴더 밖 연결 (Go의 Store.List와 같은 규칙)
export function displayOrder(profiles: ProfileView[], folders: Folder[]): ProfileView[] {
  const known = new Set(folders.map((f) => f.name));
  return [
    ...folders.flatMap((f) => profiles.filter((p) => p.folder === f.name)),
    ...profiles.filter((p) => !p.folder || !known.has(p.folder)),
  ];
}

interface AppState {
  profiles: ProfileView[]; // 표시 순서
  folders: Folder[];
  profilesLoaded: boolean;
  // 현재 탭의 위치와 기록. 화면은 이 값만 본다.
  location: Location | null;
  back: Location[];
  forward: Location[];
  // 모든 탭. 현재 탭의 항목은 탭을 바꿀 때 위 값으로 갱신된다(그 전에는 오래된 값일 수 있음).
  tabs: Tab[];
  activeTab: string;
  // 같은 위치를 다시 불러오고 싶을 때 증가시킨다.
  reloadKey: number;

  loadProfiles: () => Promise<void>;
  /** 폴더 목록과 연결 순서·소속을 바꾼다. 화면에 먼저 반영하고, 실패하면 다시 불러온 뒤 오류를 던진다. */
  setLayout: (folders: Folder[], profiles: ProfileView[]) => Promise<void>;
  navigate: (loc: Location) => void;
  goBack: () => void;
  goForward: () => void;
  goUp: () => void;
  reload: () => void;
  bumpBuckets: () => void;
  clearProfile: (profileId: string) => void;

  /** 새 탭을 열고 그 탭으로 바꾼다. loc이 없으면 현재 위치를 복제한다. */
  newTab: (loc?: Location | null) => void;
  closeTab: (id: string) => void;
  switchTab: (id: string) => void;
  /** 현재 탭 기준으로 앞(+1)·뒤(-1) 탭으로 바꾼다 */
  cycleTab: (step: number) => void;
}

const firstTab: Tab = { id: newTabId(), location: null, back: [], forward: [] };

export const useAppStore = create<AppState>((set, get) => ({
  profiles: [],
  folders: [],
  profilesLoaded: false,
  location: null,
  back: [],
  forward: [],
  tabs: [firstTab],
  activeTab: firstTab.id,
  reloadKey: 0,

  loadProfiles: async () => {
    const [profiles, folders] = await Promise.all([ProfileService.List(), ProfileService.Folders()]);
    set({ profiles: profiles ?? [], folders: folders ?? [], profilesLoaded: true });
  },

  setLayout: async (folders, profiles) => {
    set({ folders, profiles: displayOrder(profiles, folders) });
    try {
      await ProfileService.SetLayout({ folders, items: profiles.map((p) => ({ id: p.id, folder: p.folder })) });
    } catch (err) {
      await get().loadProfiles().catch(() => {});
      throw err;
    }
  },

  navigate: (loc) => {
    const { location, back } = get();
    if (sameLocation(location, loc)) return;
    set({
      location: loc,
      back: location ? [...back, location] : back,
      forward: [],
    });
  },

  goBack: () => {
    const { location, back, forward } = get();
    const prev = back[back.length - 1];
    if (!prev) return;
    set({
      location: prev,
      back: back.slice(0, -1),
      forward: location ? [location, ...forward] : forward,
    });
  },

  goForward: () => {
    const { location, back, forward } = get();
    const next = forward[0];
    if (!next) return;
    set({
      location: next,
      back: location ? [...back, location] : back,
      forward: forward.slice(1),
    });
  },

  goUp: () => {
    const { location, navigate } = get();
    if (!location || !location.bucket) return;
    const parent = parentPrefix(location.prefix);
    if (parent === null) {
      navigate({ ...location, bucket: '', prefix: '' });
    } else {
      navigate({ ...location, prefix: parent });
    }
  },

  reload: () => set((s) => ({ reloadKey: s.reloadKey + 1 })),
  // 버킷을 만들거나 지웠을 때 버킷 목록을 다시 불러온다.
  bumpBuckets: () => set((s) => ({ reloadKey: s.reloadKey + 1 })),

  // 프로필이 삭제되면 모든 탭에서 해당 프로필의 위치와 탐색 기록을 지운다.
  clearProfile: (profileId) => {
    const keep = (l: Location) => l.profileId !== profileId;
    const clean = (t: Tab): Tab => ({
      ...t,
      location: t.location && keep(t.location) ? t.location : null,
      back: t.back.filter(keep),
      forward: t.forward.filter(keep),
    });
    const tabs = snapshot(get()).map(clean);
    const active = tabs.find((t) => t.id === get().activeTab)!;
    set({ tabs, location: active.location, back: active.back, forward: active.forward });
  },

  newTab: (loc) => {
    const s = get();
    const tab: Tab = { id: newTabId(), location: loc === undefined ? s.location : loc, back: [], forward: [] };
    const tabs = snapshot(s);
    const i = tabs.findIndex((t) => t.id === s.activeTab);
    tabs.splice(i + 1, 0, tab); // 현재 탭 바로 오른쪽에 연다
    set({ tabs, activeTab: tab.id, location: tab.location, back: tab.back, forward: tab.forward });
  },

  closeTab: (id) => {
    const s = get();
    const tabs = snapshot(s);
    if (tabs.length <= 1) return; // 마지막 탭은 닫지 않는다
    const i = tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    tabs.splice(i, 1);
    if (id !== s.activeTab) {
      set({ tabs });
      return;
    }
    const next = tabs[Math.min(i, tabs.length - 1)];
    set({ tabs, activeTab: next.id, location: next.location, back: next.back, forward: next.forward });
  },

  switchTab: (id) => {
    const s = get();
    if (id === s.activeTab) return;
    const tabs = snapshot(s);
    const next = tabs.find((t) => t.id === id);
    if (!next) return;
    set({ tabs, activeTab: id, location: next.location, back: next.back, forward: next.forward });
  },

  cycleTab: (step) => {
    const { tabs, activeTab, switchTab } = get();
    if (tabs.length < 2) return;
    const i = tabs.findIndex((t) => t.id === activeTab);
    switchTab(tabs[(i + step + tabs.length) % tabs.length].id);
  },
}));

// 현재 탭의 최신 상태를 탭 목록에 반영한 복사본
function snapshot(s: AppState): Tab[] {
  return s.tabs.map((t) => (t.id === s.activeTab ? { ...t, location: s.location, back: s.back, forward: s.forward } : t));
}
