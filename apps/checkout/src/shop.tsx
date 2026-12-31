import { useEffect, useMemo, useState } from "react";
import { ApiFailure, type Api, type FailureReason } from "./api";
import { linesOf, parseCart, toItems, totalOf, type Cart, type Shop } from "./cart";
import type { Dict, Lang } from "./i18n";
import { CartLines, categoriesOf, ProductPicker, shelfId } from "./picker";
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

/** Who sells: the first thing a buyer needs to know. */
export function ShopIdentity({ t, lang, shop: { store, products } }: { t: Dict; lang: Lang; shop: Shop }) {
  const place = store.country && new Intl.DisplayNames([lang], { type: "region" }).of(store.country);
  const about = [store.business !== store.name && store.business, place].filter(Boolean).join(" · ");
  return (
    <section className="identity">
      <span className="avatar" aria-hidden="true">
        {[...store.name.trim()][0]?.toUpperCase()}
      </span>
      <div>
        <h1>{store.name}</h1>
        {about && <p className="note">{about}</p>}
      </div>
      <p className="about-store">{store.description || (products.length === 0 ? t.shop.empty : t.shop.intro)}</p>
      <p className="tag">{t.shop.testnet}</p>
    </section>
  );
}

export function ShopPage({
  t,
  lang,
  api,
  shopId,
  onOpen,
  onSession,
  onFailure,
}: {
  t: Dict;
  lang: Lang;
  api: Api;
  shopId: string;
  onOpen: (store: Shop["store"]) => void;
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
    api.getShop(shopId).then(
      (next) => {
        if (left) return;
        setShop(next);
        onOpen(next.store);
      },
      (error: unknown) => !left && onFailure(reasonOf(error)),
    );
    return () => {
      left = true;
    };
  }, [shopId]);

  // Without an answer the cart and the shop stay as they are, so trying again finds the payment that may have been opened.
  const key = useMemo(() => crypto.randomUUID(), [cart, shop]);

  if (!shop)
    return (
      <section className="card summary" role="status">
        <p>{t.loading}</p>
      </section>
    );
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
  const categories = categoriesOf(shop.products);
  return (
    <>
      <ShopIdentity t={t} lang={lang} shop={shop} />
      {categories.length > 1 && (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset would change how the category bar is laid out
        <div className="categories" role="group" aria-label={s.categories}>
          {categories.map((category, i) => (
            <button key={category ?? ""} type="button" onClick={() => document.getElementById(shelfId(i))?.scrollIntoView({ behavior: "smooth" })}>
              {category ?? s.otherProducts}
            </button>
          ))}
        </div>
      )}
      <div className="counter">
        <div className="shelves">
          <ProductPicker t={s} products={shop.products} cart={cart} onChange={change} />
        </div>
        {shop.products.length > 0 && (
          <section className={`card cart ${count === 0 ? "cart--empty" : ""} ${open ? "cart--open" : ""}`} aria-label={s.cart}>
            <h2>{s.cartOf(count)}</h2>
            {count === 0 ? (
              <p className="note">{s.emptyCart}</p>
            ) : (
              <>
                <button type="button" className="toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
                  <span>{s.cartOf(count)}</span>
                  <span>{open ? s.hide : s.see}</span>
                </button>
                <CartLines t={s} lines={lines} cart={cart} onChange={change} />
                {problem && (
                  <p className="note offline" role="alert">
                    {s.problems[problem as keyof typeof s.problems] ?? s.problems.unavailable}
                  </p>
                )}
                <p className="total">
                  <span>{s.total}</span>
                  <span>{total} USDC</span>
                </p>
                <button type="button" className="button" disabled={busy} onClick={() => void pay()}>
                  {s.pay}
                </button>
              </>
            )}
          </section>
        )}
      </div>
    </>
  );
}
