import { lineTotal } from "./cart";
import { useEffect, useRef, useState } from "react";
import { encode } from "uqr";
import type { FailureReason } from "./api";
import { isBusy } from "./attempts";
import type { Dict } from "./i18n";
import "./shop.css";
import { StateOrnament } from "./ornaments";
import { formatRemaining, viewOf, type Instructions, type PublicSession } from "./session";
import type { ExtensionPay } from "./use-extension-pay";

function QrCode({ text, label }: { text: string; label: string }) {
  const { data, size } = encode(text, { ecc: "L", border: 0 });
  const path = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : []))).join("");
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <path d={path} fill="currentColor" />
    </svg>
  );
}

/** One value to send, with a button that copies it. */
function CopyRow({ t, label, value, copyValue = value, note }: { t: Dict; label: string; value: string; copyValue?: string; note?: string }) {
  const [copied, setCopied] = useState(false);
  const valueRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(copyValue);
      setCopied(true);
    } catch {
      // No clipboard access: select the value so the buyer can copy it by hand.
      if (valueRef.current) getSelection()?.selectAllChildren(valueRef.current);
    }
  };
  return (
    <div className="row">
      <dt>{label}</dt>
      <dd>
        <span ref={valueRef} className="data">{value}</span>
        <button type="button" className="copy" onClick={copy} aria-label={copied ? t.copied : t.copyLabel(label)}>
          {copied ? t.copied : t.copy}
        </button>
        {note && <p className="note">{note}</p>}
      </dd>
    </div>
  );
}

/** Pays from a wallet extension of this browser, which opens on its own with the payment ready to approve. */
function ExtensionButton({ t, extension: { status, wallets, pay } }: { t: Dict; extension: ExtensionPay }) {
  if (status === "choosing") {
    return (
      <>
        <p className="note" role="status">{t.extension.choose}</p>
        {wallets.map((name) => <button key={name} type="button" className="button" onClick={() => pay(name)}>{name}</button>)}
      </>
    );
  }
  const help = wallets.length > 1 ? t.extension.helpMany : t.extension.help;
  const text = status === "idle" ? help : t.extension[status];
  return (
    <>
      <button type="button" className="button" onClick={() => pay()} disabled={isBusy(status)}>{t.extension.pay}</button>
      <p className="note" role="status">{text}</p>
    </>
  );
}

function PayDetails({ t, instructions, extension }: { t: Dict; instructions: Instructions; extension: ExtensionPay | null }) {
  const { amount, asset_code: asset, asset_issuer: issuer, destination, muxed_destination: muxed, memo, network, sep7_uri: uri } = instructions;
  return (
    <>
      <section className="card scan">
        {extension && <ExtensionButton t={t} extension={extension} />}
        <h2>{t.scan}</h2>
        <QrCode text={uri} label={t.qrLabel} />
        {/* Not while a payment may be on its way: this would make another one. */}
        {!(extension && isBusy(extension.status)) && (
          <>
            <a className="button" href={uri}>{t.openWallet}</a>
            <p className="note computer-only">{t.openWalletHelp}</p>
          </>
        )}
      </section>
      <section className="card">
        <h2>{t.manual}</h2>
        <p className="send">{t.sendExactly(`${amount} ${asset}`)}</p>
        <p className="warning">{t.chooseAsset(asset)} {t.networkOnly(asset)}</p>
        <dl>
          <CopyRow t={t} label={t.addressWithMemo} value={muxed} />
          <CopyRow t={t} label={t.amountToSend} value={`${amount} ${asset}`} copyValue={amount} />
          <CopyRow t={t} label={t.assetIssuer} value={issuer} />
          <div className="row">
            <dt>{t.network}</dt>
            <dd><span className="data">Stellar ({network})</span></dd>
          </div>
        </dl>
        {/* Closed at first: this address without its memo is a payment we cannot match. */}
        <details>
          <summary>{t.withMemo}</summary>
          <p>{t.withMemoWhen}</p>
          <dl>
            <CopyRow t={t} label={t.address} value={destination} />
            <CopyRow t={t} label={t.memo} value={memo} note={t.memoRequired} />
          </dl>
        </details>
      </section>
    </>
  );
}

export interface SessionPageProps {
  t: Dict;
  session: PublicSession;
  now: number;
  offline: boolean;
  /** The payment link this session came from, if the page knows it. */
  restartHref?: string | undefined;
  fromShop?: boolean;
  /** The shop of the cart. The API never tells a buyer who a payment is for. */
  seller?: string | undefined;
  /** Paying from a wallet extension of this browser, if it has one that can. */
  extension?: ExtensionPay | null;
}

export function SessionPage({ t, session, now, offline, restartHref, fromShop = false, seller, extension = null }: SessionPageProps) {
  const view = viewOf(session, now);
  const amount = `${session.amount} ${session.currency}`;
  const paid = `${session.paid_total} ${session.currency}`;
  const copy = t.views[view];
  const instructions = view === "waiting" || view === "partial" ? session.instructions : null;
  const nothingPaid = !/[1-9]/.test(session.paid_total);
  const text = view === "expired" && !nothingPaid ? t.expiredShort(paid) : copy.text(session.paid_total, amount);

  return (
    <>
      <section className="card summary">
        <StateOrnament view={view} />
        {seller && <p className="note seller">{t.shop.buyingAt} <strong>{seller}</strong></p>}
        {/* Announced when the state changes. The countdown stays out of it. */}
        <div role="status">
          {copy.title === copy.label ? <h1 className="label">{copy.label}</h1> : <><p className="label">{copy.label}</p><h1>{copy.title}</h1></>}
          {text && <p>{text}</p>}
        </div>
        <p className="amount">{instructions ? `${instructions.amount} ${instructions.asset_code}` : amount}</p>
        {instructions && (
          <p className="timer">
            <span>{t.timeLeft}</span>
            <span className="data" role="timer">{formatRemaining(Date.parse(session.expires_at) - now)}</span>
          </p>
        )}
        {instructions && <p className="note">{t.keepOpen}</p>}
        {session.items && (
          <ul className="lines" aria-label={t.shop.cart}>
            {session.items.map((item, i) => (
              <li key={i}><span>{item.quantity} × {item.name} {item.variant_name}</span><span className="data">{lineTotal(item)}</span></li>
            ))}
          </ul>
        )}
        {offline && <p className="note offline" role="alert">{t.offline}</p>}
        {view === "expired" && nothingPaid && restartHref && <a className="button" href={restartHref}>{t.restart}</a>}
        {view === "paid" && fromShop && restartHref && <a className="button" href={restartHref}>{t.shop.again}</a>}
      </section>
      {instructions && <PayDetails t={t} instructions={instructions} extension={extension} />}
    </>
  );
}

export interface FailurePageProps {
  t: Dict;
  reason: FailureReason;
  kind: "link" | "session" | "shop";
  onRetry(): void;
}

export function FailurePage({ t, reason, kind, onRetry }: FailurePageProps) {
  const { linkNotFound, sessionNotFound, shopNotFound, inactive, rateLimited, unavailable } = t.failures;
  const copy = {
    not_found: { link: linkNotFound, session: sessionNotFound, shop: shopNotFound }[kind],
    link_inactive: inactive,
    rate_limited: rateLimited,
    // These two only happen with a cart, and the shop page explains them.
    price_changed: unavailable,
    out_of_stock: unavailable,
    unavailable,
  }[reason];
  return (
    <section className="card summary" role="alert">
      <h1>{copy.title}</h1>
      <p>{copy.text}</p>
      {(reason === "rate_limited" || reason === "unavailable") && <button type="button" className="button" onClick={onRetry}>{t.retry}</button>}
    </section>
  );
}
