import { en, type Dict } from "./en";
import { es } from "./es";
import { ptBR } from "./pt-BR";

export type { Dict };
export const LANGS = ["en", "es", "pt-BR"] as const;
export type Lang = (typeof LANGS)[number];
export const DICTS: Record<Lang, Dict> = { en, es, "pt-BR": ptBR };
export const LANG_NAMES: Record<Lang, string> = { en: "English", es: "Español", "pt-BR": "Português" };

const STORAGE_KEY = "capipay.lang";
const isLang = (value: string | null): value is Lang => (LANGS as readonly (string | null)[]).includes(value);

/** `?lang=`, then the saved choice, then the browser, then English: the same order as the landing. */
export function pickLang(search: string, saved: string | null, browser: readonly string[]): Lang {
  const asked = new URLSearchParams(search).get("lang");
  if (isLang(asked)) return asked;
  if (isLang(saved)) return saved;
  for (const pref of browser) {
    const match = LANGS.find((lang) => lang.slice(0, 2) === pref.slice(0, 2).toLowerCase());
    if (match) return match;
  }
  return "en";
}

/** The query with its `lang` replaced, if it has one: it wins over the saved choice. */
export function searchWithLang(search: string, lang: Lang): string {
  const params = new URLSearchParams(search);
  if (!params.has("lang")) return search;
  params.set("lang", lang);
  return `?${params}`;
}

export function initialLang(): Lang {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage can be blocked: use the browser's language.
  }
  return pickLang(location.search, saved, navigator.languages);
}

export function saveLang(lang: Lang): void {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // The choice still applies to this visit.
  }
}
