import type { Cart, CartLine, Product, Variant } from "./cart";
import { withQuantity } from "./cart";
import type { Dict } from "./i18n";
import "./shop.css";

type Text = Dict["shop"];

function Stepper({ t, name, variant, cart, onChange }: { t: Text; name: string; variant: Variant; cart: Cart; onChange: (cart: Cart) => void }) {
  const quantity = Math.min(cart[variant.id] ?? 0, variant.max_quantity);
  const set = (next: number) => onChange(withQuantity(cart, variant, next));
  if (variant.max_quantity === 0) return <span className="sold-out">{t.soldOut}</span>;
  if (quantity === 0)
    return (
      <button type="button" className="add" aria-label={t.addLabel(name)} onClick={() => set(1)}>
        {t.add}
      </button>
    );
  return (
    <span className="stepper">
      <button type="button" aria-label={t.less(name)} onClick={() => set(quantity - 1)}>
        −
      </button>
      <output aria-live="polite">{quantity}</output>
      <button type="button" aria-label={t.more(name)} disabled={quantity >= variant.max_quantity} onClick={() => set(quantity + 1)}>
        +
      </button>
    </span>
  );
}

const Price = ({ variant }: { variant: Variant }) => (
  <span className="price">
    {variant.price !== variant.list_price && <s>{variant.list_price}</s>} <strong>{variant.price}</strong> USDC
  </span>
);

const fullName = (product: Product, variant: Variant) => (variant.name ? `${product.name} ${variant.name}` : product.name);

/** What has no category goes last. */
export const categoriesOf = (products: Product[]): (string | null)[] =>
  [...new Set(products.map((p) => p.category))].sort((a, b) => Number(a === null) - Number(b === null));
export const shelfId = (at: number): string => `shelf-${at}`;

/** Products by category, each with its quantities. */
export function ProductPicker({ t, products, cart, onChange }: { t: Text; products: Product[]; cart: Cart; onChange: (cart: Cart) => void }) {
  const categories = categoriesOf(products);
  return (
    <>
      {categories.map((category, i) => (
        <section key={category ?? ""} id={shelfId(i)} className="shelf">
          {categories.length > 1 && <h2>{category ?? t.otherProducts}</h2>}
          {products
            .filter((p) => p.category === category)
            .map((product) => (
              <article key={product.id} className="card product">
                {product.photo_id && <img src={`/v1/public/product_photos/${product.photo_id}`} alt="" loading="lazy" width="96" height="96" />}
                <div className="about">
                  <h3>{product.name}</h3>
                  {product.discount_percent > 0 && <span className="off">−{product.discount_percent}%</span>}
                  {product.description && <p>{product.description}</p>}
                </div>
                {product.variants.map((variant) => (
                  <div key={variant.id} className="variant">
                    <span>
                      {variant.name && <span className="variant-name">{variant.name}</span>}
                      <Price variant={variant} />
                    </span>
                    <Stepper t={t} name={fullName(product, variant)} variant={variant} cart={cart} onChange={onChange} />
                  </div>
                ))}
              </article>
            ))}
        </section>
      ))}
    </>
  );
}

export function CartLines({ t, lines, cart, onChange }: { t: Text; lines: CartLine[]; cart: Cart; onChange: (cart: Cart) => void }) {
  return (
    <ul className="lines">
      {lines.map(({ product, variant }) => (
        <li key={variant.id}>
          <span>
            {fullName(product, variant)}
            <Price variant={variant} />
          </span>
          <Stepper t={t} name={fullName(product, variant)} variant={variant} cart={cart} onChange={onChange} />
        </li>
      ))}
    </ul>
  );
}
