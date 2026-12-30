import type { Lang } from "../../../checkout/src/i18n";
import { en, type Dict, type ErrorText } from "./en";
import { es } from "./es";
import { ptBR } from "./pt-BR";

// The language itself (the list, the saved choice) is the one of the checkout.
export { initialLang, LANG_NAMES, LANGS, saveLang, type Lang } from "../../../checkout/src/i18n";
export type { Dict };
export const DICTS: Record<Lang, Dict> = { en, es, "pt-BR": ptBR };

export const errorText = (t: Dict, code: string): string => (Object.hasOwn(t.errors, code) ? t.errors[code as ErrorText] : t.errors.other);
