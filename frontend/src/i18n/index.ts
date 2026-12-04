// 화면 문구 다국어 처리.
//
// 한국어 문구 자체를 키로 쓴다. 영어 번역은 ./en/*.json(한국어 → 영어)에 두고, 번역이 없으면 한국어가 그대로 나온다.
// 언어를 바꾸면 main.tsx가 앱을 다시 그리므로, 컴포넌트는 렌더링할 때 t()를 부르기만 하면 된다.
//
//   t('연결 삭제')
//   t('"{name}" 연결을 삭제합니다', { name: p.name })   // {이름} 자리에 값을 넣는다
//   const LABELS = { a: tk('덮어쓰기') }  ...  t(LABELS.a)  // 모듈 수준 표는 tk로 표시하고 쓸 때 t
//   tc('ACL', '대상')   // 같은 한국어가 곳에 따라 영어가 달라야 할 때: 사전의 "대상@ACL"을 먼저 찾는다
//
// 빠진 번역·감싸지 않은 한국어는 `npm run i18n:check`로 찾는다.
import { create } from 'zustand';

export type Lang = 'ko' | 'en';

const files = import.meta.glob<Record<string, string>>('./en/*.json', { eager: true, import: 'default' });
const en: Record<string, string> = Object.assign({}, ...Object.values(files));

interface LangState {
  lang: Lang;
  setLang: (l: Lang) => void;
}

/** 시스템(OS·브라우저) 언어. 한국어가 아니면 영어 */
export function systemLang(): Lang {
  return (navigator.language || '').toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

export const useLang = create<LangState>((set) => ({
  lang: systemLang(),
  setLang: (lang) => {
    document.documentElement.lang = lang;
    set({ lang });
  },
}));

/** 한국어 문구를 현재 언어로 바꾼다. params가 있으면 {이름} 자리를 값으로 채운다. */
export function t(ko: string, params?: Record<string, string | number>): string {
  const s = useLang.getState().lang === 'en' ? en[ko] || ko : ko;
  if (!params) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

/** 문맥별 번역. 사전에 "한국어@문맥"이 있으면 그것을, 없으면 "한국어"의 번역을 쓴다. 한국어 화면에는 한국어 그대로. */
export function tc(ctx: string, ko: string, params?: Record<string, string | number>): string {
  const k = `${ko}@${ctx}`;
  return t(useLang.getState().lang === 'en' && en[k] ? en[k] : ko, params);
}

/** 번역할 문구임을 표시만 한다(그대로 반환). 모듈 수준 표 등에 쓰고, 화면에 보일 때 t()로 바꾼다. */
export function tk<T extends string>(ko: T): T {
  return ko;
}

/** 숫자·날짜 형식에 쓸 로캘 */
export function locale(): string {
  return useLang.getState().lang === 'en' ? 'en-US' : 'ko-KR';
}
