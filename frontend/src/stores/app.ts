import { create } from 'zustand';

import { ProfileService, type ProfileView } from '../api';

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

interface AppState {
  profiles: ProfileView[];
  profilesLoaded: boolean;
  location: Location | null;
  back: Location[];
  forward: Location[];
  // 같은 위치를 다시 불러오고 싶을 때 증가시킨다.
  reloadKey: number;
  // 버킷을 만들거나 지웠을 때 사이드바 버킷 목록을 다시 불러오도록 증가시킨다.
  bucketsVersion: number;

  loadProfiles: () => Promise<void>;
  navigate: (loc: Location) => void;
  goBack: () => void;
  goForward: () => void;
  goUp: () => void;
  reload: () => void;
  bumpBuckets: () => void;
  clearProfile: (profileId: string) => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  profiles: [],
  profilesLoaded: false,
  location: null,
  back: [],
  forward: [],
  reloadKey: 0,
  bucketsVersion: 0,

  loadProfiles: async () => {
    const profiles = await ProfileService.List();
    set({ profiles: profiles ?? [], profilesLoaded: true });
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
  bumpBuckets: () => set((s) => ({ bucketsVersion: s.bucketsVersion + 1, reloadKey: s.reloadKey + 1 })),

  // 프로필이 삭제되면 해당 프로필의 탐색 기록을 지운다.
  clearProfile: (profileId) => {
    const keep = (l: Location) => l.profileId !== profileId;
    const { location, back, forward } = get();
    set({
      location: location && keep(location) ? location : null,
      back: back.filter(keep),
      forward: forward.filter(keep),
    });
  },
}));
