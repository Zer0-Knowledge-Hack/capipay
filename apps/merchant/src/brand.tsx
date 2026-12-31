import { useState } from "react";
import { api, type Brand } from "./api";
import { Failure, Loaded, Shown, useAction, useLoad, useText } from "./ui";

/** A franchise keeps its own account and money: its brand only sees the totals. */
export function BrandCard() {
  const { t } = useText();
  const data = useLoad(api.brand);
  return (
    <details className="card">
      <summary>{t.brandTitle}</summary>
      <div className="stack">
        <Loaded of={data}>{(brand) => <Links brand={brand} onChange={data.reload} />}</Loaded>
      </div>
    </details>
  );
}

function Links({ brand: { brand, franchises }, onChange }: { brand: Brand; onChange: () => Promise<void> }) {
  const { t } = useText();
  const [link, setLink] = useState<string | null>(null);
  const { busy, failure, run } = useAction(onChange);
  const invite = () => run(async () => setLink(`${location.origin}/brand#${(await api.inviteFranchise()).token}`));
  const leave = () => window.confirm(t.brandLeaveSure(brand!.name)) && void run(async () => (await api.leaveBrand(), await onChange()));
  const remove = (id: string, name: string) =>
    window.confirm(t.franchiseRemoveSure(name)) && void run(async () => (await api.removeFranchise(id), await onChange()));
  return (
    <>
      <p>{t.brandIntro}</p>
      {brand && (
        <div className="split">
          <p>{t.brandOf(brand.name)}</p>
          <button type="button" className="small" disabled={busy} onClick={leave}>
            {t.brandLeave}
          </button>
        </div>
      )}
      {franchises.map((f) => (
        <div key={f.id} className="split">
          <p>{f.name}</p>
          <button type="button" className="small" disabled={busy} onClick={() => remove(f.id, f.name)}>
            {t.remove}
          </button>
        </div>
      ))}
      {link && (
        <>
          <p className="note">{t.franchiseLink}</p>
          <Shown text={link} />
        </>
      )}
      <Failure code={failure} />
      <button type="button" className="button button--quiet" disabled={busy} onClick={() => void invite()}>
        {t.franchiseInvite}
      </button>
    </>
  );
}

export function JoinBrand({ token, onDone }: { token: string; onDone: () => void }) {
  const { t } = useText();
  const invitation = useLoad(() => api.brandInvitation(token));
  const { busy, failure, run } = useAction();
  return (
    <section className="card">
      <Loaded of={invitation}>
        {({ brand }) => (
          <>
            <h1>{t.brandJoinTitle(brand.name)}</h1>
            <p>{t.brandJoinIntro(brand.name)}</p>
            <Failure code={failure} />
            <button type="button" className="button" disabled={busy} onClick={() => void run(async () => (await api.joinBrand(token), onDone()))}>
              {t.brandAccept}
            </button>
          </>
        )}
      </Loaded>
      <button type="button" className="text" onClick={onDone}>
        {t.cancel}
      </button>
    </section>
  );
}
