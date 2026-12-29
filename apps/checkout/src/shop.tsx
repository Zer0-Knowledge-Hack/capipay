import { useEffect, useMemo, useState } from "react";
import { ApiFailure, type Api, type FailureReason } from "./api";
import { linesOf, parseCart, toItems, totalOf, type Cart, type Shop } from "./cart";
import type { Dict } from "./i18n";
import { CartLines, ProductPicker } from "./picker";
import type { PublicSession } from "./session";

const key = (shopId: string) => `capipay.cart.${shopId}`;

function saveCart(shopId: string, cart: Cart): void {
  try {
    localStorage.setItem(key(shopId), JSON.stringify(cart));
  } catch {
    // Storage can be blocked: the cart still works on this visit.
  }
}
function savedCart(shopId: string): Cart {
  try {
    return parseCart(localStorage.getItem(key(shopId)));
  } catch {
    return {};
  }
}
export const forgetCart = (shopId: string): void => saveCart(shopId, {});

const reasonOf = (error: unknown): FailureReason => (error instanceof ApiFailure ? error.reason : "unavailable");

export function ShopPage({ t, api, shopId, onSession, onFailure }: {
  t: Dict;
  api: Api;
  shopId: string;
  onSession: (session: PublicSession) => void;
  /** The shop could not be opened at all. */
  onFailure: (reason: FailureReason) => void;
}) {
  const [shop, setShop] = useState<Shop | null>(null);
  const [cart, setCart] = useState<Cart>(() => savedCart(shopId));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<FailureReason | null>(null);

  useEffect(() => {
    let left = false;
    api.getShop(shopId).then((next) => !left && setShop(next), (error: unknown) => !left && onFailure(reasonOf(error)));
    return () => void (left = true);
  }, [shopId]);

  // Without an answer the cart and the shop stay as they are, so trying again finds the payment that may have been opened.
  const key = useMemo(() => crypto.randomUUID(), [cart, shop]);

  if (!shop) return <section className="card summary" role="status"><p>{t.loading}</p></section>;
  const change = (next: Cart) => {
    setCart(next);
    saveCart(shopId, next);
    setProblem(null);
  };
  const lines = linesOf(shop.products, cart);
  const total = totalOf(lines);
  const count = lines.reduce((sum, line) => sum + line.quantity, 0);

  const pay = async () => {
    setBusy(true);
    setProblem(null);
    try {
      onSession(await api.buy(shopId, toItems(lines), total, key));
    } catch (error) {
      const reason = reasonOf(error);
      setProblem(reason);
      setBusy(false);
      // The shop changed since it was opened: show it as it is now, so the buyer decides again.
      if (reason === "price_changed" || reason === "out_of_stock") await api.getShop(shopId).then(setShop, () => {});
    }
  };
  const s = t.shop;
  return (
    <>
      <section className="card summary">
        {shop.store.business !== shop.store.name && <p className="label">{shop.store.business}</p>}
        <h1>{shop.store.name}</h1>
        <p>{shop.products.length === 0 ? s.empty : s.intro}</p>
      </section>
      <ProductPicker t={s} products={shop.products} cart={cart} onChange={change} />
      {problem && <p className="card note offline" role="alert">{s.problems[problem as keyof typeof s.problems] ?? s.problems.unavailable}</p>}
      {count > 0 && (
        <section className="card cart" aria-label={s.cart}>
          <button type="button" className="toggle" aria-expanded={open} onClick={() => setOpen(!open)}><span>{s.cartOf(count)}</span><span>{open ? s.hide : s.see}</span></button>
          {open && <CartLines t={s} lines={lines} cart={cart} onChange={change} />}
          <p className="total"><span>{s.total}</span><span>{total} USDC</span></p>
          <button type="button" className="button" disabled={busy} onClick={() => void pay()}>{s.pay}</button>
        </section>
      )}
    </>
  );
}
