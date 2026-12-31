import { useMemo, useState, type ChangeEvent } from "react";
import { api, type CatalogProduct, type ProductInput, type Role, type Store } from "./api";
import { smallPhoto } from "./photo";
import { dayOf } from "./report";
import { Failure, Field, Form, Loaded, StoreSelect, useAction, useLoad, useText } from "./ui";

export function Products({ role }: { role: Role }) {
  const { t } = useText();
  const data = useLoad(async () => {
    const [products, stores] = await Promise.all([api.products(), api.stores()]);
    return { products, stores };
  });
  const [editing, setEditing] = useState<string | null>(null);
  const done = async () => {
    await data.reload();
    setEditing(null);
  };
  return (
    <>
      <p>{t.productsIntro}</p>
      <Loaded of={data}>
        {({ products, stores }) => {
          const categories = [...new Set(products.flatMap((p) => p.category ?? []))].sort();
          return (
            <>
              <datalist id="categories">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
              {role === "owner" &&
                (editing === "new" ? (
                  <Editor onDone={done} onCancel={() => setEditing(null)} />
                ) : (
                  <button type="button" className="button button--fit" onClick={() => setEditing("new")}>
                    {t.newProduct}
                  </button>
                ))}
              {products.length === 0 && editing !== "new" && <p className="note">{t.noProducts}</p>}
              {[...categories, null].map((category) => {
                const those = products.filter((p) => p.category === category);
                if (those.length === 0) return null;
                return (
                  <section key={category ?? ""} className="stack">
                    {categories.length > 0 && <h2>{category ?? t.noCategory}</h2>}
                    <div className="grid">
                      {those.map((p) =>
                        editing === p.id ? (
                          <Editor key={p.id} product={p} onDone={done} onCancel={() => setEditing(null)} />
                        ) : (
                          <ProductCard
                            key={p.id}
                            product={p}
                            stores={stores}
                            onEdit={role === "owner" ? () => setEditing(p.id) : null}
                            onChange={data.reload}
                          />
                        ),
                      )}
                    </div>
                  </section>
                );
              })}
            </>
          );
        }}
      </Loaded>
    </>
  );
}

function ProductCard({
  product,
  stores,
  onEdit,
  onChange,
}: {
  product: CatalogProduct;
  stores: Store[];
  onEdit: (() => void) | null;
  onChange: () => Promise<void>;
}) {
  const { t } = useText();
  const [open, setOpen] = useState(false);
  return (
    <section className="card">
      <div className="item">
        {product.photo_id && <img src={`/v1/public/product_photos/${product.photo_id}`} alt="" width="64" height="64" />}
        <div>
          <h3>{product.name}</h3>
          {product.variants.map((v) => (
            <p key={v.id}>
              {v.name} <span className="data">{v.price} USDC</span>
            </p>
          ))}
          {product.discount_percent > 0 && <p className="note">{t.discountNow(product.discount_percent)}</p>}
        </div>
      </div>
      <div className="actions">
        {onEdit && (
          <button type="button" className="small" onClick={onEdit}>
            {t.edit}
          </button>
        )}
        <button type="button" className="small" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t.stockAndPrices}
        </button>
      </div>
      {open && <InStore product={product} stores={stores} onChange={onChange} />}
    </section>
  );
}

function InStore({ product, stores, onChange }: { product: CatalogProduct; stores: Store[]; onChange: () => Promise<void> }) {
  const [store, setStore] = useState(stores[0]!.id);
  return (
    <div className="stack">
      <StoreSelect stores={stores} value={store} onChange={setStore} />
      {product.variants.map((v) => {
        const now = product.stores.find((s) => s.store_id === store && s.variant_id === v.id);
        return <VariantInStore key={`${store}-${v.id}`} store={store} variant={v} now={now} onChange={onChange} />;
      })}
    </div>
  );
}

interface VariantProps {
  store: string;
  variant: { id: string; name: string; price: string };
  now: CatalogProduct["stores"][number] | undefined;
  onChange: () => Promise<void>;
}

function VariantInStore(props: VariantProps) {
  // Here, so that the reason of a failure stays when the fields start again.
  const action = useAction(props.onChange);
  const { now } = props;
  return (
    <div className="stack">
      {/* The key brings the fields back to what was saved, also when somebody else changed it. */}
      <VariantForm key={`${now?.price}-${now?.stock}-${now?.available}`} {...props} action={action} />
      <Failure code={action.failure} />
    </div>
  );
}

function VariantForm({ store, variant, now, onChange, action: { busy, run } }: VariantProps & { action: ReturnType<typeof useAction> }) {
  const { t } = useText();
  const saved = { price: now?.price ?? "", stock: now?.stock?.toString() ?? "", available: now?.available ?? true };
  const [price, setPrice] = useState(saved.price);
  const [stock, setStock] = useState(saved.stock);
  const [available, setAvailable] = useState(saved.available);
  const count = (text: string) => (text === "" ? null : Number(text));
  const save = () =>
    run(async () => {
      await api.setInStore(store, variant.id, {
        ...(price !== saved.price && { price: price || null }),
        ...(stock !== saved.stock && { stock: count(stock), expected_stock: count(saved.stock) }),
        ...(available !== saved.available && { available }),
      });
      await onChange();
    });
  const changed = price !== saved.price || stock !== saved.stock || available !== saved.available;
  return (
    <Form onSubmit={() => void save()}>
      {variant.name && <h3>{variant.name}</h3>}
      <div className="pair">
        <Field
          label={t.priceHere}
          value={price}
          onChange={(v) => setPrice(v.replace(",", "."))}
          required={false}
          inputMode="decimal"
          pattern="\d+(\.\d{1,2})?"
          placeholder={variant.price}
          className="data"
        />
        <Field
          label={t.stock}
          value={stock}
          onChange={(v) => setStock(v.replace(/\D/g, "").slice(0, 6))}
          required={false}
          inputMode="numeric"
          placeholder={t.stockFree}
          className="data"
        />
      </div>
      <label className="check">
        <input type="checkbox" checked={available} onChange={() => setAvailable(!available)} />
        {t.soldHere}
      </label>
      {changed && (
        <button type="submit" className="button button--quiet" disabled={busy}>
          {t.save}
        </button>
      )}
    </Form>
  );
}

/** The end of that day where the merchant is. */
const endOfDay = (day: string): string => new Date(`${day}T23:59:59`).toISOString();

function Editor({ product, onDone, onCancel }: { product?: CatalogProduct; onDone: () => Promise<void>; onCancel: () => void }) {
  const { t } = useText();
  const [name, setName] = useState(product?.name ?? "");
  const [category, setCategory] = useState(product?.category ?? "");
  const [description, setDescription] = useState(product?.description ?? "");
  const [discount, setDiscount] = useState(product?.discount_percent ? String(product.discount_percent) : "");
  const [until, setUntil] = useState(product?.discount_ends_at ? dayOf(new Date(product.discount_ends_at)) : "");
  const [variants, setVariants] = useState<ProductInput["variants"]>(product?.variants ?? [{ name: "", price: "" }]);
  const [photo, setPhoto] = useState<File | null>(null);
  // Once created, another try after a photo that failed changes the same product instead of making a second one.
  const [id, setId] = useState(product?.id ?? null);
  const newKey = useMemo(() => crypto.randomUUID(), []);
  const { busy, failure, run } = useAction();
  const change = (at: number, next: Partial<ProductInput["variants"][number]>) =>
    setVariants(variants.map((v, i) => (i === at ? { ...v, ...next } : v)));

  const save = () =>
    run(async () => {
      const input: ProductInput = {
        name: name.trim(),
        category: category.trim() || null,
        description: description.trim(),
        discount_percent: Number(discount || 0),
        discount_ends_at: discount && until ? endOfDay(until) : null,
        variants,
      };
      const saved = id === null ? await api.createProduct(input, newKey) : await api.updateProduct(id, input);
      setId(saved.id);
      setVariants(saved.variants);
      if (photo) await api.setPhoto(saved.id, await smallPhoto(photo));
      await onDone();
    });
  const archive = () => window.confirm(t.archiveSure(product!.name)) && void run(async () => (await api.archiveProduct(product!.id), await onDone()));
  return (
    <section className="card">
      <h2>{product ? t.edit : t.newProduct}</h2>
      <Form onSubmit={() => void save()}>
        <Field label={t.name} value={name} onChange={setName} />
        <Field label={t.category} value={category} onChange={setCategory} required={false} maxLength={50} list="categories" />
        <label className="field">
          <span>{t.description}</span>
          <textarea value={description} maxLength={1000} rows={3} onChange={(event) => setDescription(event.target.value)} />
        </label>
        <label className="field">
          <span>{t.photo}</span>
          <input type="file" accept="image/*" onChange={(event: ChangeEvent<HTMLInputElement>) => setPhoto(event.target.files?.[0] ?? null)} />
        </label>
        <fieldset>
          <legend>{t.variants}</legend>
          <p className="note">{t.variantsHelp}</p>
          {variants.map((v, i) => (
            <div key={v.id ?? `new-${i}`} className="pair pair--row">
              <Field
                label={t.variantName}
                value={v.name}
                onChange={(value) => change(i, { name: value })}
                required={variants.length > 1}
                maxLength={60}
              />
              <Field
                label={t.price}
                value={v.price}
                onChange={(value) => change(i, { price: value.replace(",", ".") })}
                inputMode="decimal"
                pattern="\d+(\.\d{1,2})?"
                placeholder="0.00"
                className="data"
              />
              {variants.length > 1 && (
                <button
                  type="button"
                  className="small"
                  aria-label={t.removeVariant(v.name)}
                  onClick={() => setVariants(variants.filter((_, at) => at !== i))}
                >
                  ×
                </button>
              )}
            </div>
          ))}
          {variants.length < 20 && (
            <button type="button" className="text" onClick={() => setVariants([...variants, { name: "", price: "" }])}>
              {t.addVariant}
            </button>
          )}
        </fieldset>
        <div className="pair">
          <Field
            label={t.discount}
            value={discount}
            onChange={(v) => setDiscount(v.replace(/\D/g, "").slice(0, 2))}
            required={false}
            inputMode="numeric"
            placeholder="0"
            className="data"
          />
          {discount && <Field label={t.until} value={until} onChange={setUntil} type="date" required={false} />}
        </div>
        <Failure code={failure} />
        <button type="submit" className="button" disabled={busy}>
          {t.save}
        </button>
      </Form>
      <button type="button" className="text" disabled={busy} onClick={onCancel}>
        {t.cancel}
      </button>
      {product && (
        <button type="button" className="text" disabled={busy} onClick={archive}>
          {t.archive}
        </button>
      )}
    </section>
  );
}
