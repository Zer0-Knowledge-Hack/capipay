import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { renderSVG } from "uqr";
import { ApiFailure, type Store } from "./api";
import { errorText, type Dict, type Lang } from "./i18n";

export const Text = createContext<{ t: Dict; lang: Lang }>(null!);
export const useText = () => useContext(Text);

const codeOf = (error: unknown) => (error instanceof ApiFailure ? error.code : "other");

/**
 * Runs one action at a time and keeps the reason when it fails. `onUnsure` runs when there was no answer: the change
 * may have been made, so the screen loads again before anybody repeats it.
 */
export function useAction(onUnsure?: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setFailure(null);
    try {
      await action();
      return true;
    } catch (error) {
      setFailure(codeOf(error));
      if (["offline", "internal_error", "stock_changed"].includes(codeOf(error))) await onUnsure?.();
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, failure, setFailure, run };
}

/**
 * Loads something for a screen, and again when `key` changes. What is on the screen stays meanwhile: it is `stale` when
 * it belongs to another key.
 */
export function useLoad<T>(load: () => Promise<T>, key = "") {
  const [loaded, setLoaded] = useState<{ key: string; data: T } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const latest = useRef(0);
  const reload = async () => {
    const mine = ++latest.current;
    const [data, code] = await load().then(
      (value) => [value, null] as const,
      (error: unknown) => [null, codeOf(error)] as const,
    );
    // A slow answer never replaces a newer one.
    if (mine !== latest.current) return;
    if (code === null) setLoaded({ key, data: data as T });
    setFailure(code);
  };
  useEffect(() => void reload(), [key]);
  return { data: loaded?.data ?? null, stale: loaded !== null && loaded.key !== key, failure, reload };
}

export function Failure({ code }: { code: string | null }) {
  const { t } = useText();
  return (
    <p className="failure" role="alert">
      {code && errorText(t, code)}
    </p>
  );
}

/** The screen once it is loaded, or why it is not. */
export function Loaded<T>({ of, children }: { of: ReturnType<typeof useLoad<T>>; children: (data: T) => ReactNode }) {
  const { t } = useText();
  // What belongs to other filters must not look like the answer to these.
  const data = of.stale && of.failure !== null ? null : of.data;
  if (data === null && of.failure === null)
    return (
      <p className="note" role="status">
        {t.loading}
      </p>
    );
  return (
    <>
      {of.failure !== null && (
        <section className="card">
          {data !== null && <p>{t.old}</p>}
          <Failure code={of.failure} />
          <button type="button" className="button" onClick={() => void of.reload()}>
            {t.retry}
          </button>
        </section>
      )}
      {data !== null && children(data)}
    </>
  );
}

export function Form({ onSubmit, children }: { onSubmit: () => void; children: ReactNode }) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };
  return <form onSubmit={submit}>{children}</form>;
}

export function Field(props: { label: string; value: string; onChange: (value: string) => void; hint?: string } & Record<string, unknown>) {
  const { label, value, onChange, hint, ...input } = props;
  return (
    <label className="field">
      <span>{label}</span>
      <input required maxLength={100} autoComplete="off" value={value} onChange={(event) => onChange(event.target.value)} {...input} />
      {hint && <small>{hint}</small>}
    </label>
  );
}

/** For a greeting: Google gives the full name. */
export const firstName = (name: string) => name.trim().split(/\s+/)[0]!;

export const PinField = ({
  label,
  value,
  onChange,
  current = false,
  autoFocus = false,
}: {
  label: string;
  value: string;
  onChange: (pin: string) => void;
  current?: boolean;
  autoFocus?: boolean;
}) => (
  <Field
    label={label}
    value={value}
    onChange={(text) => onChange(text.replace(/\D/g, "").slice(0, 6))}
    type="password"
    inputMode="numeric"
    minLength={6}
    maxLength={6}
    autoComplete={current ? "current-password" : "new-password"}
    className="data pin"
    autoFocus={autoFocus}
  />
);

export function StoreSelect({ stores, value, onChange }: { stores: Store[]; value: string; onChange: (id: string) => void }) {
  const { t } = useText();
  if (stores.length < 2) return null;
  return (
    <label className="field">
      <span>{t.store}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {stores.map((store) => (
          <option key={store.id} value={store.id}>
            {store.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Copy({ text, label }: { text: string; label?: string }) {
  const { t } = useText();
  const [done, setDone] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => (setDone(true), window.setTimeout(() => setDone(false), 2000)),
      () => {},
    );
  return (
    <button type="button" className="small" onClick={copy}>
      {done ? t.copied : (label ?? t.copy)}
    </button>
  );
}

export const Shown = ({ text }: { text: string }) => (
  <div className="shown">
    <code className="data">{text}</code>
    <Copy text={text} />
  </div>
);

export function Qr({ text }: { text: string }) {
  return <img className="qr" alt="" src={`data:image/svg+xml,${encodeURIComponent(renderSVG(text, { border: 2 }))}`} />;
}
