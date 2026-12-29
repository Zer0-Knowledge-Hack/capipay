import { useEffect, useMemo, useState } from "react";
import { linesOf, toItems, totalOf, type Cart, type Product } from "../../checkout/src/cart";
import { DICTS as CHECKOUT_TEXT } from "../../checkout/src/i18n";
import { ProductPicker } from "../../checkout/src/picker";
import { api, ApiFailure, type PaymentLink, type Sale, type Store } from "./api";
import { nextCheck } from "./follow";
import { Copy, Failure, Field, Form, Loaded, Qr, StoreSelect, useAction, useLoad, useText } from "./ui";

export const CHECKOUT = (import.meta.env.VITE_CHECKOUT_ORIGIN as string | undefined) ?? "https://capipay-checkout.pages.dev";

const AmountField = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => {
  const { t } = useText();
  // Some keyboards only offer a comma.
  return <Field label={t.amount} value={value} onChange={(text) => onChange(text.replace(",", "."))} inputMode="decimal" // Two decimals at most: "1.000" is a thousand for many people, and must never be read as one.
    pattern="\d+(\.\d{1,2})?" placeholder="0.00" className="data amount" />;
};

interface ChargeProps {
  /** The sale in progress, from the URL. */
  sale: string | null;
  go: (path: string) => void;
  lastStore: string | null;
  onStore: (id: string) => void;
}

export function Charge({ sale, ...props }: ChargeProps) {
  return sale === null ? <StartCharge {...props} /> : <FollowCharge id={sale} onAgain={() => props.go("/charge")} />;
}

function FollowCharge({ id, onAgain }: { id: string; onAgain: () => void }) {
  const sale = useLoad(() => api.sale(id));
  return <Loaded of={sale}>{(first) => <Waiting first={first} onAgain={onAgain} />}</Loaded>;
}

function StartCharge({ go, lastStore, onStore }: Omit<ChargeProps, "sale">) {
  const { t } = useText();
  const stores = useLoad(api.stores);
  return (
    <>
      <h1>{t.chargeTitle}</h1>
      <Loaded of={stores}>{(all) => <NewCharge stores={all} lastStore={lastStore} onStore={onStore} onSale={(sale) => go(`/charge/${sale.id}`)} />}</Loaded>
    </>
  );
}

function NewCharge(props: { stores: Store[]; lastStore: string | null; onStore: (id: string) => void; onSale: (sale: Sale) => void }) {
  const { stores, lastStore, onStore, onSale } = props;
  const [store, setStore] = useState(stores.find((s) => s.id === lastStore)?.id ?? stores[0]!.id);
  const choose = (id: string) => {
    setStore(id);
    onStore(id);
  };
  return (
    <>
      <StoreSelect stores={stores} value={store} onChange={choose} />
      <ChargeAt key={store} store={store} onSale={onSale} />
    </>
  );
}

function ChargeAt({ store, onSale }: { store: string; onSale: (sale: Sale) => void }) {
  const { t } = useText();
  const offers = useLoad(() => api.offers(store));
  const [byAmount, setByAmount] = useState(false);
  const products = offers.data;
  if (products === null && offers.failure === null) return <Loaded of={offers}>{() => null}</Loaded>;
  // Charging an amount needs no products, so it works when they do not load.
  const amount = byAmount || !products?.length;
  // Whoever is typing an amount stays there when the products arrive.
  const retry = () => {
    if (amount) setByAmount(true);
    return offers.reload();
  };
  return (
    <>
      {offers.failure !== null && <section className="card"><Failure code={offers.failure} /><button type="button" className="button button--quiet" onClick={() => void retry()}>{t.retry}</button></section>}
      {products !== null && products.length > 0 && (
        <div className="tabs">
          <button type="button" aria-pressed={!amount} onClick={() => setByAmount(false)}>{t.nav.products}</button>
          <button type="button" aria-pressed={amount} onClick={() => setByAmount(true)}>{t.anAmount}</button>
        </div>
      )}
      {amount ? <ChargeAmount store={store} onSale={onSale} /> : <ChargeCart store={store} products={products!} reload={offers.reload} onSale={onSale} />}
    </>
  );
}

function ChargeAmount({ store, onSale }: { store: string; onSale: (sale: Sale) => void }) {
  const { t } = useText();
  const [amount, setAmount] = useState("");
  const { busy, failure, run } = useAction();
  const key = useMemo(() => crypto.randomUUID(), [amount]);
  return (
    <section className="card">
      <Form onSubmit={() => void run(async () => onSale(await api.charge({ amount }, store, key)))}>
        <AmountField value={amount} onChange={setAmount} />
        <Failure code={failure} />
        <button className="button" disabled={busy || !amount}>{t.chargeNow}</button>
      </Form>
    </section>
  );
}

function ChargeCart({ store, products, reload, onSale }: { store: string; products: Product[]; reload: () => Promise<void>; onSale: (sale: Sale) => void }) {
  const { t, lang } = useText();
  const [cart, setCart] = useState<Cart>({});
  const { busy, failure, run } = useAction();
  // Without an answer nothing changes here, so trying again repeats the same request and finds the same sale.
  const key = useMemo(() => crypto.randomUUID(), [cart, products]);
  const lines = linesOf(products, cart);
  const charge = () => run(async () => {
    try {
      onSale(await api.charge({ items: toItems(lines) }, store, key));
    } catch (error) {
      // Show what there is now.
      if (error instanceof ApiFailure && ["out_of_stock", "item_unavailable"].includes(error.code)) await reload();
      throw error;
    }
  });
  return (
    <>
      <ProductPicker t={CHECKOUT_TEXT[lang].shop} products={products} cart={cart} onChange={setCart} />
      <Failure code={failure} />
      {lines.length > 0 && (
        <section className="card cart">
          <p className="total"><span>{t.total}</span><span>{totalOf(lines)} USDC</span></p>
          <button type="button" className="button" disabled={busy} onClick={() => void charge()}>{t.chargeNow}</button>
        </section>
      )}
    </>
  );
}

function Waiting({ first, onAgain }: { first: Sale; onAgain: () => void }) {
  const { t } = useText();
  const [sale, setSale] = useState(first);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    let timer = 0;
    let left = false;
    const later = (status: Sale["status"]) => {
      const wait = nextCheck(status);
      if (wait !== null) timer = window.setTimeout(ask, wait);
    };
    let last = first.status;
    const ask = async () => {
      const next = await api.sale(first.id).catch(() => null);
      if (left) return;
      setOffline(next === null);
      if (next) {
        setSale(next);
        last = next.status;
      }
      later(last);
    };
    later(last);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [first.id]);

  const url = `${CHECKOUT}/session/${sale.id}`;
  const open = ["created", "pending", "partially_paid"].includes(sale.status);
  const status =
    sale.status === "paid" ? t.chargePaid
    : sale.status === "partially_paid" ? t.chargePartial(sale.paid_total)
    : sale.status === "expired" ? t.chargeExpired
    : open ? t.chargeWaiting : t.chargeOther;
  return (
    <section className={`card center ${sale.status === "paid" ? "card--paid" : ""}`}>
      <p className="data amount">{sale.amount} USDC</p>
      <p role="status"><strong>{status}</strong></p>
      {offline && <p className="failure">{t.chargeOffline}</p>}
      {open && (
        <>
          <Qr text={url} />
          <p className="note">{t.chargeScan}</p>
          <a className="text" href={url} target="_blank" rel="noreferrer">{t.openCheckout}</a>
        </>
      )}
      <button type="button" className={open ? "text" : "button"} onClick={onAgain}>{t.chargeAgain}</button>
    </section>
  );
}

export function Links() {
  const { t } = useText();
  const data = useLoad(async () => {
    const [links, stores] = await Promise.all([api.links(), api.stores()]);
    return { links, stores };
  });
  return (
    <>
      <h1>{t.nav.links}</h1>
      <p>{t.linksIntro}</p>
      <Loaded of={data}>
        {({ links, stores }) => (
          <>
            <NewLink stores={stores} onDone={data.reload} />
            {links.length === 0 && <p className="note">{t.noLinks}</p>}
            {links.map((link) => <LinkCard key={link.id} link={link} store={stores.length > 1 ? stores.find((s) => s.id === link.store_id)?.name : undefined} onChange={data.reload} />)}
          </>
        )}
      </Loaded>
    </>
  );
}

function NewLink({ stores, onDone }: { stores: Store[]; onDone: () => Promise<void> }) {
  const { t } = useText();
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [store, setStore] = useState(stores[0]!.id);
  const { busy, failure, run } = useAction(onDone);
  const create = () =>
    run(async () => {
      await api.createLink(name.trim(), amount, store);
      setName("");
      setAmount("");
      await onDone();
    });
  return (
    <section className="card">
      <Form onSubmit={() => void create()}>
        <Field label={t.linkName} value={name} onChange={setName} />
        <AmountField value={amount} onChange={setAmount} />
        <StoreSelect stores={stores} value={store} onChange={setStore} />
        <Failure code={failure} />
        <button className="button" disabled={busy || !name.trim() || !amount}>{t.createLink}</button>
      </Form>
    </section>
  );
}

function LinkCard({ link, store, onChange }: { link: PaymentLink; store: string | undefined; onChange: () => Promise<void> }) {
  const { t } = useText();
  const { busy, failure, run } = useAction(onChange);
  const url = `${CHECKOUT}/pay/${link.id}`;
  const turnOff = () => window.confirm(t.turnOffSure(link.name)) && void run(async () => (await api.deactivateLink(link.id), await onChange()));
  return (
    <section className="card">
      <div className="split"><h2>{link.name}</h2><span className="data">{link.amount} USDC</span></div>
      {store && <p className="note">{store}</p>}
      {link.active ? (
        <div className="actions">
          <Copy text={url} />
          <a className="small" href={url} target="_blank" rel="noreferrer">{t.openCheckout}</a>
          <button type="button" className="small" disabled={busy} onClick={turnOff}>{t.turnOff}</button>
        </div>
      ) : <p className="note">{t.inactive}</p>}
      <Failure code={failure} />
    </section>
  );
}
