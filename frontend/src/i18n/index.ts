// 화면 문구 다국어 처리.
//
// 한국어 문구 자체를 키로 쓴다. 번역은 ./<언어>/*.json(한국어 → 그 언어)에 둔다(en, ja, zh-CN, zh-TW).
// 번역이 없으면 영어로, 영어도 없으면 한국어로 나온다(한국어 화면은 늘 한국어).
// 언어를 바꾸면 main.tsx가 앱을 다시 그리므로, 컴포넌트는 렌더링할 때 t()를 부르기만 하면 된다.
//
//   t('연결 삭제')
//   t('"{name}" 연결을 삭제합니다', { name: p.name })   // {이름} 자리에 값을 넣는다
//   const LABELS = { a: tk('덮어쓰기') }  ...  t(LABELS.a)  // 모듈 수준 표는 tk로 표시하고 쓸 때 t
//   tc('ACL', '대상')   // 같은 한국어가 곳에 따라 번역이 달라야 할 때: 사전의 "대상@ACL"을 먼저 찾는다
//
// 빠진 번역·감싸지 않은 한국어는 `npm run i18n:check`로 찾는다.
import { create } from 'zustand';

/** 지원 언어. 값은 설정(language)과 Go(SystemService.SetLanguage)에 그대로 쓰인다. */
export const LANGS = ['ko', 'en', 'ja', 'zh-CN', 'zh-TW'] as const;
export type Lang = (typeof LANGS)[number];

/** 언어 선택에 보일 이름(그 언어로 쓴 이름) */
export const LANG_NAMES: Record<Lang, string> = {
  ko: '한국어', // i18n-ignore
  en: 'English',
  ja: '日本語',
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
};

/** 숫자·날짜 형식에 쓸 로캘 */
const LOCALES: Record<Lang, string> = { ko: 'ko-KR', en: 'en-US', ja: 'ja-JP', 'zh-CN': 'zh-CN', 'zh-TW': 'zh-TW' };

/** 번역을 찾는 순서. 한국어는 키 그대로 */
const FALLBACK: Record<Lang, string[]> = {
  ko: [],
  en: ['en'],
  ja: ['ja', 'en'],
  'zh-CN': ['zh-CN', 'en'],
  'zh-TW': ['zh-TW', 'en'],
};

const files = import.meta.glob<Record<string, string>>('./*/*.json', { eager: true, import: 'default' });
const dicts: Record<string, Record<string, string>> = {};
for (const [p, m] of Object.entries(files)) {
  const l = p.split('/')[1];
  Object.assign((dicts[l] ??= {}), m);
}

export function isLang(v: string): v is Lang {
  return (LANGS as readonly string[]).includes(v);
}

/** 시스템(OS·브라우저) 언어. 지원하지 않는 언어면 영어. 중국어는 대만·홍콩·마카오·번체(Hant)면 번체, 그 밖에는 간체 */
export function systemLang(): Lang {
  const l = (navigator.language || '').toLowerCase();
  if (l.startsWith('ko')) return 'ko';
  if (l.startsWith('ja')) return 'ja';
  if (/^zh-(tw|hk|mo|hant)/.test(l)) return 'zh-TW';
  if (l.startsWith('zh')) return 'zh-CN';
  return 'en';
}

interface LangState {
  lang: Lang;
  setLang: (l: Lang) => void;
}

const initial = systemLang();
document.documentElement.lang = initial;

export const useLang = create<LangState>((set) => ({
  lang: initial,
  setLang: (lang) => {
    document.documentElement.lang = lang;
    set({ lang });
  },
}));

/** keys를 차례로 현재 언어의 번역 순서(FALLBACK)대로 찾는다 */
function lookup(keys: string[]): string | undefined {
  for (const l of FALLBACK[useLang.getState().lang]) {
    const d = dicts[l];
    if (!d) continue;
    for (const k of keys) if (d[k]) return d[k];
  }
  return undefined;
}

function fill(s: string, params?: Record<string, string | number>): string {
  if (!params) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

/** 한국어 문구를 현재 언어로 바꾼다. params가 있으면 {이름} 자리를 값으로 채운다. */
export function t(ko: string, params?: Record<string, string | number>): string {
  return fill(lookup([ko]) ?? ko, params);
}

/** 문맥별 번역. 사전에 "한국어@문맥"이 있으면 그것을, 없으면 "한국어"의 번역을 쓴다(언어마다 이 순서). 한국어 화면에는 한국어 그대로. */
export function tc(ctx: string, ko: string, params?: Record<string, string | number>): string {
  return fill(lookup([`${ko}@${ctx}`, ko]) ?? ko, params);
}

/** 번역할 문구임을 표시만 한다(그대로 반환). 모듈 수준 표 등에 쓰고, 화면에 보일 때 t()로 바꾼다. */
export function tk<T extends string>(ko: T): T {
  return ko;
}

/** 숫자·날짜 형식에 쓸 로캘 */
export function locale(): string {
  return LOCALES[useLang.getState().lang];
}
