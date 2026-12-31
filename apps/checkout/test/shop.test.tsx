import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Shop } from "../src/cart";
import { DICTS, LANGS } from "../src/i18n";
import { SessionPage } from "../src/pages";
import { categoriesOf } from "../src/picker";
import { ShopIdentity } from "../src/shop";
import { NOW, session } from "./fixtures";

const shop = (store: Partial<Shop["store"]> = {}): Shop => ({
  store: { id: "store_a", name: "Centro", business: "Cafe Lima", country: "PE", ...store },
  products: [],
});
const identity = (lang: (typeof LANGS)[number], store?: Partial<Shop["store"]>) =>
  renderToStaticMarkup(<ShopIdentity t={DICTS[lang]} lang={lang} shop={shop(store)} />);

test("a shop says whose it is, where it is, what it sells and that it is a test", () => {
  for (const lang of LANGS) {
    const html = identity(lang, { description: "Coffee from Cusco" });
    for (const text of ["<h1>Centro</h1>", "Cafe Lima", "Per", "Coffee from Cusco", DICTS[lang].shop.testnet]) expect(html).toContain(text);
  }
});

test("a store with the name of its business says it once, and an older API without description still works", () => {
  const html = identity("en", { name: "Cafe Lima", country: null });
  expect(html.split("Cafe Lima")).toHaveLength(2);
  expect(html).toContain(DICTS.en.shop.empty);
});

test("what has no category goes last", () => {
  const product = (category: string | null) => ({ id: "p", name: "", description: "", category, photo_id: null, discount_percent: 0, variants: [] });
  expect(categoriesOf([product(null), product("Coffee"), product("Cakes"), product("Coffee")])).toEqual(["Coffee", "Cakes", null]);
});

test("the payment of a cart says which shop it is for, and another payment does not", () => {
  const page = (seller?: string) => renderToStaticMarkup(<SessionPage t={DICTS.en} session={session()} now={NOW} offline={false} seller={seller} />);
  expect(page("Cafe Lima")).toContain("You are buying at <strong>Cafe Lima</strong>");
  expect(page()).not.toContain("You are buying at");
});
