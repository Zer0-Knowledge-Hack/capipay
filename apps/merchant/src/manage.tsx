import { useEffect, useState } from "react";
import { api, type Account, type Member, type Memo, type Role, type Store, type Team } from "./api";
import { BrandCard } from "./brand";
import { CHECKOUT } from "./sell";
import { Copy, Failure, Field, Form, Loaded, PinField, Shown, useAction, useLoad, useText } from "./ui";
import { checkWallet, createWallet, type WalletState } from "./wallet";

/** Latin America first, then the other countries where Latin Americans sell most. The API accepts every ISO code. */
const COUNTRIES = "AR BO BR CL CO CR CU DO EC SV GT HN MX NI PA PY PE PR UY VE ES US".split(" ");

function CountrySelect({ value, onChange }: { value: string | null; onChange: (code: string | null) => void }) {
  const { t, lang } = useText();
  const names = new Intl.DisplayNames([lang], { type: "region" });
  const codes = value && !COUNTRIES.includes(value) ? [...COUNTRIES, value] : COUNTRIES;
  const options = codes.map((code) => ({ code, name: names.of(code) ?? code })).sort((a, b) => a.name.localeCompare(b.name, lang));
  return (
    <label className="field">
      <span>{t.country}</span>
      <select value={value ?? ""} onChange={(event) => onChange(event.target.value || null)}>
        <option value="">{t.noCountry}</option>
        {options.map(({ code, name }) => (
          <option key={code} value={code}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Stores() {
  const { t } = useText();
  const stores = useLoad(api.stores);
  const [editing, setEditing] = useState<string | null>(null);
  const done = async () => {
    await stores.reload();
    setEditing(null);
  };
  const form = { onDone: done, onUnsure: stores.reload, onCancel: () => setEditing(null) };
  return (
    <>
      <p>{t.storesIntro}</p>
      <Loaded of={stores}>
        {(all) => (
          <>
            {editing === "new" ? (
              <StoreForm {...form} />
            ) : (
              <button type="button" className="button button--fit" onClick={() => setEditing("new")}>
                {t.addStore}
              </button>
            )}
            {all.map((store) =>
              editing === store.id ? (
                <StoreForm key={store.id} store={store} {...form} />
              ) : (
                <StoreCard key={store.id} store={store} onEdit={() => setEditing(store.id)} onChange={stores.reload} />
              ),
            )}
          </>
        )}
      </Loaded>
      <BrandCard />
    </>
  );
}

function StoreCard({ store, onEdit, onChange }: { store: Store; onEdit: () => void; onChange: () => Promise<void> }) {
  const { t, lang } = useText();
  const place = store.country ? new Intl.DisplayNames([lang], { type: "region" }).of(store.country) : t.noCountry;
  return (
    <section className="card">
      <div className="split">
        <div>
          <h2>{store.name}</h2>
          <p className="note">{[place, store.is_default && t.mainStore].filter(Boolean).join(" · ")}</p>
        </div>
        <button type="button" className="small" onClick={onEdit}>
          {t.edit}
        </button>
      </div>
      {store.description && <p>{store.description}</p>}
      <PublicShop store={store} onChange={onChange} />
    </section>
  );
}

function StoreForm({
  store,
  onDone,
  onUnsure,
  onCancel,
}: {
  store?: Store;
  onDone: () => Promise<void>;
  onUnsure: () => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useText();
  const [name, setName] = useState(store?.name ?? "");
  const [country, setCountry] = useState(store?.country ?? null);
  const [description, setDescription] = useState(store?.description ?? "");
  const { busy, failure, run } = useAction(onUnsure);
  const save = () =>
    run(async () => {
      if (store) await api.updateStore(store.id, { name: name.trim(), country, description: description.trim() });
      else await api.createStore(name.trim(), country);
      await onDone();
    });
  return (
    <section className="card">
      <h2>{store ? store.name : t.addStore}</h2>
      <Form onSubmit={() => void save()}>
        <Field label={t.name} value={name} onChange={setName} />
        <CountrySelect value={country} onChange={setCountry} />
        {store && (
          <label className="field">
            <span>{t.storeDescription}</span>
            <textarea value={description} maxLength={200} rows={3} onChange={(event) => setDescription(event.target.value)} />
            <small>{t.storeDescriptionHelp}</small>
          </label>
        )}
        <Failure code={failure} />
        <button type="submit" className="button" disabled={busy || !name.trim()}>
          {store ? t.save : t.addStore}
        </button>
      </Form>
      <button type="button" className="text" disabled={busy} onClick={onCancel}>
        {t.cancel}
      </button>
    </section>
  );
}

function PublicShop({ store, onChange }: { store: Store; onChange: () => Promise<void> }) {
  const { t } = useText();
  const { busy, failure, run } = useAction(onChange);
  const toggle = () => run(async () => (await api.updateStore(store.id, { shop_enabled: !store.shop_enabled }), await onChange()));
  const url = `${CHECKOUT}/shop/${store.id}`;
  return (
    <div className="inset">
      <label className="check">
        <input type="checkbox" checked={store.shop_enabled} disabled={busy} onChange={() => void toggle()} />
        <strong>{t.shopOpen}</strong>
      </label>
      <p className="note">{store.shop_enabled ? t.shopShare : t.shopClosed}</p>
      {store.shop_enabled && (
        <div className="actions">
          <Copy text={url} label={t.copyLink} />
          <a className="small" href={url} target="_blank" rel="noreferrer">
            {t.openShop}
          </a>
        </div>
      )}
      <Failure code={failure} />
    </div>
  );
}

export function People() {
  const { t } = useText();
  const data = useLoad(async () => {
    const [team, stores] = await Promise.all([api.team(), api.stores()]);
    return { team, stores };
  });
  const [link, setLink] = useState<{ name: string; url: string } | null>(null);
  const [inviting, setInviting] = useState(false);
  const show = (name: string, token: string) => (setLink({ name, url: `${location.origin}/join#${token}` }), window.scrollTo(0, 0));
  return (
    <>
      <p>{t.teamIntro}</p>
      {link && (
        <section className="card card--notice" role="status">
          <p>{t.inviteReady(link.name)}</p>
          <Shown text={link.url} />
        </section>
      )}
      <Loaded of={data}>
        {({ team, stores }) => (
          <>
            {inviting ? (
              <Invite
                stores={stores}
                onUnsure={data.reload}
                onInvited={async (name, token) => (show(name, token), setInviting(false), await data.reload())}
                onCancel={() => setInviting(false)}
              />
            ) : (
              <button type="button" className="button button--fit" onClick={() => setInviting(true)}>
                {t.inviteTitle}
              </button>
            )}
            <PeopleList team={team} stores={stores} onChange={data.reload} onLink={show} />
          </>
        )}
      </Loaded>
    </>
  );
}

function Invite({
  stores,
  onUnsure,
  onInvited,
  onCancel,
}: {
  stores: Store[];
  onUnsure: () => Promise<void>;
  onInvited: (name: string, token: string) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useText();
  const [name, setName] = useState("");
  const [role, setRole] = useState<Exclude<Role, "owner">>("cashier");
  const [chosen, setChosen] = useState<string[]>(stores.length === 1 ? [stores[0]!.id] : []);
  const { busy, failure, run } = useAction(onUnsure);
  const invite = () =>
    run(async () => {
      const { token } = await api.invite(name.trim(), role, chosen);
      await onInvited(name.trim(), token);
    });
  const toggle = (id: string) => setChosen(chosen.includes(id) ? chosen.filter((s) => s !== id) : [...chosen, id]);
  return (
    <section className="card">
      <h2>{t.inviteTitle}</h2>
      <Form onSubmit={() => void invite()}>
        <Field label={t.name} value={name} onChange={setName} />
        <label className="field">
          <span>{t.role}</span>
          <select value={role} onChange={(event) => setRole(event.target.value as typeof role)}>
            <option value="cashier">{t.roles.cashier}</option>
            <option value="manager">{t.roles.manager}</option>
          </select>
          <small>{t.roleHelp[role]}</small>
        </label>
        {stores.length > 1 && (
          <fieldset>
            <legend>{t.theirStores}</legend>
            {stores.map((s) => (
              <label key={s.id} className="check">
                <input type="checkbox" checked={chosen.includes(s.id)} onChange={() => toggle(s.id)} />
                {s.name}
              </label>
            ))}
          </fieldset>
        )}
        <Failure code={failure} />
        <button type="submit" className="button" disabled={busy || !name.trim() || chosen.length === 0}>
          {t.invite}
        </button>
      </Form>
      <button type="button" className="text" disabled={busy} onClick={onCancel}>
        {t.cancel}
      </button>
    </section>
  );
}

function PeopleList(props: { team: Team; stores: Store[]; onChange: () => Promise<void>; onLink: (name: string, token: string) => void }) {
  const { t } = useText();
  const { team, stores, onChange, onLink } = props;
  const { busy, failure, run } = useAction(onChange);
  const where = (ids: string[]) =>
    ids
      .map((id) => stores.find((s) => s.id === id)?.name)
      .filter(Boolean)
      .join(", ");
  const remove = (m: Member) => window.confirm(t.removeSure(m.name)) && void run(async () => (await api.removeMember(m.id), await onChange()));
  const reset = (m: Member) =>
    window.confirm(t.resetSure(m.name)) && void run(async () => (onLink(m.name, (await api.resetAccess(m.id)).token), await onChange()));
  return (
    <>
      <Failure code={failure} />
      <section className="card rows">
        {team.members.map((m) => (
          <div key={m.id} className="line">
            <div className="split">
              <h3>{m.name}</h3>
              <span className="note">{t.roles[m.role]}</span>
            </div>
            <p className="note">{m.email ?? where(m.store_ids)}</p>
            {m.role !== "owner" && (
              <div className="actions">
                <button type="button" className="small" disabled={busy} onClick={() => reset(m)}>
                  {t.reset}
                </button>
                <button type="button" className="small" disabled={busy} onClick={() => remove(m)}>
                  {t.remove}
                </button>
              </div>
            )}
          </div>
        ))}
        {team.invitations.map((i) => (
          <div key={i.id} className="line">
            <div className="split">
              <h3>{i.name}</h3>
              <span className="status">{t.pending}</span>
            </div>
            <p className="note">
              {t.roles[i.role]} · {where(i.store_ids)}
            </p>
            <div className="actions">
              <button
                type="button"
                className="small"
                disabled={busy}
                onClick={() => void run(async () => (await api.cancelInvitation(i.id), await onChange()))}
              >
                {t.cancelInvite}
              </button>
            </div>
          </div>
        ))}
      </section>
    </>
  );
}

export function AccountPage({ member, onMember, onLeave }: { member: Member; onMember: (member: Member) => void; onLeave: () => void }) {
  const { t } = useText();
  const { busy, failure, run } = useAction();
  return (
    <>
      <PinCard member={member} onDone={() => onMember({ ...member, has_pin: true })} />
      <section className="card">
        <Failure code={failure} />
        <button type="button" className="button button--quiet" disabled={busy} onClick={() => void run(async () => (await api.signOut(), onLeave()))}>
          {t.signOut}
        </button>
        <button type="button" className="text" disabled={busy} onClick={() => void run(async () => (await api.forgetDevice(), onLeave()))}>
          {t.forgetDevice}
        </button>
      </section>
    </>
  );
}

function PinCard({ member, onDone }: { member: Member; onDone: () => void }) {
  const { t } = useText();
  const [current, setCurrent] = useState("");
  const [pin, setPin] = useState("");
  const [done, setDone] = useState(false);
  const { busy, failure, run } = useAction();
  // After a recent Google sign-in the current PIN is not needed: that is how an owner replaces a forgotten one.
  const save = async () => {
    setDone(false);
    if (await run(() => api.setPin(pin, current))) {
      setCurrent("");
      setPin("");
      setDone(true);
      onDone();
    }
  };
  return (
    <section className="card">
      <h2>{t.pinTitle}</h2>
      <p className="note">{t.pinIntro}</p>
      <Form onSubmit={() => void save()}>
        {member.has_pin && member.role !== "owner" && <PinField label={t.pinCurrent} value={current} onChange={setCurrent} current />}
        <PinField label={t.pinNew} value={pin} onChange={setPin} />
        <Failure
          code={failure === "invalid_request" ? "weak_pin" : member.role === "owner" && failure === "wrong_pin" ? "google_required" : failure}
        />
        {done && <p role="status">{t.pinDone}</p>}
        <button type="submit" className="button" disabled={busy || pin.length < 6}>
          {t.pinSave}
        </button>
      </Form>
    </section>
  );
}

export function Wallet() {
  const { t } = useText();
  const account = useLoad(api.account);
  return (
    <section className="card">
      <h2>{t.walletTitle}</h2>
      <p>{t.walletIntro}</p>
      <p className="tag">{t.testnet}</p>
      <Loaded of={account}>{(a) => <WalletForm key={a.payout_address?.address ?? "none"} account={a} onDone={account.reload} />}</Loaded>
    </section>
  );
}

function WalletForm({ account, onDone }: { account: Account; onDone: () => Promise<void> }) {
  const { t } = useText();
  const current = account.payout_address;
  const [address, setAddress] = useState(current?.address ?? "");
  const [memo, setMemo] = useState(current?.memo?.value ?? "");
  const [chosen, setChosen] = useState<Memo["type"] | null>(current?.memo?.type ?? null);
  // Most exchanges give a number, which is an ID. The person can say that theirs is a text.
  const memoType = chosen ?? (/^\d+$/.test(memo.trim()) ? "id" : "text");
  const [state, setState] = useState<WalletState | null>(null);
  const [made, setMade] = useState<{ address: string; secret: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const [broken, setBroken] = useState(false);
  const { busy, failure, run } = useAction();

  useEffect(() => {
    if (!current) return;
    let left = false;
    void checkWallet(current.address).then((s) => !left && setState(s));
    return () => {
      left = true;
    };
  }, [current?.address]);

  const save = (to: string, note: Memo | null) => run(async () => (await api.setPayout(to, note), setMade(null), await onDone()));
  const create = () =>
    run(async () => {
      setBroken(false);
      setSaved(false);
      await createWallet().then(setMade, () => setBroken(true));
    });

  if (made) {
    return (
      <div className="stack">
        <h3>{t.walletSecretTitle}</h3>
        <p className="warning">{t.walletSecret}</p>
        <Shown text={made.secret} />
        <p className="note">{t.address}</p>
        <Shown text={made.address} />
        <label className="check">
          <input type="checkbox" checked={saved} onChange={() => setSaved(!saved)} />
          {t.walletSaved}
        </label>
        <Failure code={failure} />
        <button type="button" className="button" disabled={busy || !saved} onClick={() => void save(made.address, null)}>
          {t.walletUse}
        </button>
        <button type="button" className="text" disabled={busy} onClick={() => setMade(null)}>
          {t.cancel}
        </button>
      </div>
    );
  }
  const changed =
    address.trim() !== (current?.address ?? "") ||
    memo.trim() !== (current?.memo?.value ?? "") ||
    (memo.trim() !== "" && memoType !== current?.memo?.type);
  return (
    <div className="stack">
      {!current && <p className="warning">{t.walletNone}</p>}
      {current && state && (
        <p className={state === "ready" ? "good" : "warning"} role="status">
          {t.walletStates[state]}
        </p>
      )}
      <Form onSubmit={() => void save(address.trim(), memo.trim() ? { type: memoType, value: memo.trim() } : null)}>
        <Field label={t.address} value={address} onChange={setAddress} className="data" spellCheck={false} placeholder="G..." />
        <Field label={t.memo} value={memo} onChange={(text) => (setMemo(text), setChosen(null))} required={false} className="data" />
        {memo.trim() && (
          <label className="field">
            <span>{t.memoType}</span>
            <select value={memoType} onChange={(event) => setChosen(event.target.value as Memo["type"])}>
              <option value="id">{t.memoTypes.id}</option>
              <option value="text">{t.memoTypes.text}</option>
            </select>
          </label>
        )}
        <Failure code={failure} />
        {changed && (
          <button type="submit" className="button" disabled={busy || !address.trim()}>
            {t.saveWallet}
          </button>
        )}
      </Form>
      {broken && (
        <p className="failure" role="alert">
          {t.walletFailed}
        </p>
      )}
      {!current && (
        <button type="button" className="button button--quiet" disabled={busy} onClick={() => void create()}>
          {busy ? t.walletCreating : t.walletCreate}
        </button>
      )}
    </div>
  );
}
