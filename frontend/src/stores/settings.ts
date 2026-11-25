import { create } from 'zustand';

import { Conflict, DetailPosition, SettingsService, type Settings } from '../api';

interface SettingsState {
  settings: Settings;
  load: () => Promise<void>;
  save: (s: Settings) => Promise<Settings>;
}

const DEFAULTS: Settings = {
  fileConcurrency: 8,
  partConcurrency: 4,
  partSizeMiB: 16,
  defaultConflict: Conflict.ConflictOverwrite,
  lastDownloadDir: '',
  detailPosition: DetailPosition.DetailRight,
};

export const useSettings = create<SettingsState>((set) => ({
  settings: DEFAULTS,
  load: async () => {
    set({ settings: await SettingsService.Get() });
  },
  save: async (s) => {
    const saved = await SettingsService.Save(s);
    set({ settings: saved });
    return saved;
  },
}));
