import { create } from 'zustand';

import { Conflict, DetailPosition, Language, PreviewMode, SettingsService, SystemService, type Settings } from '../api';
import { systemLang, useLang, type Lang } from '../i18n';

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
  previewMode: PreviewMode.PreviewAuto,
  previewLimitMiB: 20,
  language: Language.LanguageSystem,
};

/** 설정의 언어(비어 있으면 시스템 언어)를 화면과 Go 메시지에 적용한다 */
export function applyLanguage(setting: Language) {
  const lang: Lang = setting === Language.LanguageKorean ? 'ko' : setting === Language.LanguageEnglish ? 'en' : systemLang();
  SystemService.SetLanguage(lang).catch(() => {});
  if (useLang.getState().lang !== lang) useLang.getState().setLang(lang);
}

export const useSettings = create<SettingsState>((set) => ({
  settings: DEFAULTS,
  load: async () => {
    const s = await SettingsService.Get();
    set({ settings: s });
    applyLanguage(s.language);
  },
  save: async (s) => {
    const saved = await SettingsService.Save(s);
    set({ settings: saved });
    applyLanguage(saved.language);
    return saved;
  },
}));
