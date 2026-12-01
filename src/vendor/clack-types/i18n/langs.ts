/** 모노레포 clack-types/i18n/langs.ts에서 복사한 파일이다. 이 파일을 직접 수정하지 말고
 * `scripts/sync-vendor-types.mjs`로 갱신한다. */
export const SUPPORTED_LANGS = ['ko', 'en', 'ja'] as const;
export type Lang = (typeof SUPPORTED_LANGS)[number];

export const BASE_LANG: Lang = 'ko';
export const DEFAULT_LANG: Lang = 'ko';
export const FALLBACK_LOCALE_LANG: Lang = 'en';

export const LANG_FALLBACK: Record<Lang, readonly Lang[]> = {
  ko: [],
  en: [],
  ja: [],
};

export const LOCALE_TO_LANG: Record<string, Lang> = {
  ko: 'ko',
  en: 'en',
  ja: 'ja',
};

export const LANG_META: Record<Lang, { label: string; nativeLabel: string }> = {
  ko: { label: 'Korean', nativeLabel: '한국어' },
  en: { label: 'English', nativeLabel: 'English' },
  ja: { label: 'Japanese', nativeLabel: '日本語' },
};

export function isSupportedLang(value: string | null | undefined): value is Lang {
  if (!value) return false;
  return (SUPPORTED_LANGS as readonly string[]).includes(value.trim().toLowerCase());
}

export function normalizeLang(value: string | null | undefined): Lang {
  const normalized = value?.trim().toLowerCase();
  return isSupportedLang(normalized) ? normalized : DEFAULT_LANG;
}

export function getTranslationLangs(lang: Lang): Lang[] {
  const chain = [lang, ...(LANG_FALLBACK[lang] ?? [])].filter((item) => item !== BASE_LANG);
  return Array.from(new Set(chain));
}

function normalizeLocalePrimaryCode(value: string) {
  return value.trim().toLowerCase().split(/[-_]/)[0] ?? '';
}

export function getLangForLocale(locale: string | null | undefined): Lang {
  if (!locale) return DEFAULT_LANG;
  const primaryCode = normalizeLocalePrimaryCode(locale);
  return LOCALE_TO_LANG[primaryCode] ?? FALLBACK_LOCALE_LANG;
}

export function getLangForAcceptLanguage(header: string | null | undefined): Lang {
  if (!header) return DEFAULT_LANG;

  const candidates = header
    .split(',')
    .map((part, index) => {
      const [localePart, ...params] = part.trim().split(';');
      const qParam = params.find((param) => param.trim().startsWith('q='));
      const q = qParam ? Number(qParam.trim().slice(2)) : 1;
      return {
        locale: localePart ?? '',
        priority: Number.isFinite(q) ? q : 0,
        index,
      };
    })
    .filter((item) => item.locale && item.priority > 0)
    .sort((a, b) => b.priority - a.priority || a.index - b.index);

  for (const candidate of candidates) {
    const primaryCode = normalizeLocalePrimaryCode(candidate.locale);
    const mapped = LOCALE_TO_LANG[primaryCode];
    if (mapped) return mapped;
  }

  return FALLBACK_LOCALE_LANG;
}
