import { lineTotal } from "./cart";
import { useEffect, useRef, useState } from "react";
import { encode } from "uqr";
import type { FailureReason } from "./api";
import { isBusy } from "./attempts";
import type { Dict } from "./i18n";
import "./shop.css";
import { StateOrnament } from "./ornaments";
import { findLinkId, linkPath } from "./route";
import { formatRemaining, viewOf, type Instructions, type PublicSession } from "./session";
import type { ExtensionPay } from "./use-extension-pay";
import { watchWalletOpen } from "./wallet";

function QrCode({ text, label }: { text: string; label: string }) {
  const { data, size } = encode(text, { ecc: "L", border: 0 });
  const path = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : []))).join("");
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <path d={path} fill="currentColor" />
    </svg>
  );
}

/** Copies a value and says so for a moment. Without clipboard access it calls `onDenied` instead. */
function useCopy(value: string, onDenied: () => void): [copied: boolean, copy: () => Promise<void>] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      onDenied();
    }
  };
  return [copied, copy];
}

/** One value to send, with a button that copies it. */
function CopyRow({ t, label, value, copyValue = value, note }: { t: Dict; label: string; value: string; copyValue?: string; note?: string }) {
  const valueRef = useRef<HTMLSpanElement>(null);
  // No clipboard access: select the value so the buyer can copy it by hand.
  const [copied, copy] = useCopy(copyValue, () => valueRef.current && getSelection()?.selectAllChildren(valueRef.current));
  return (
    <div className="row">
      <dt>{label}</dt>
      <dd>
        <span ref={valueRef} className="data">
          {value}
        </span>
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
        <p className="note" role="status">
          {t.extension.choose}
        </p>
        {wallets.map((name) => (
          <button key={name} type="button" className="button" onClick={() => pay(name)}>
            {name}
          </button>
        ))}
      </>
    );
  }
  const help = wallets.length > 1 ? t.extension.helpMany : t.extension.help;
  const text = status === "idle" ? help : t.extension[status];
  return (
    <>
      <button type="button" className="button" onClick={() => pay()} disabled={isBusy(status)}>
        {t.extension.pay}
      </button>
      <p className="note" role="status">
        {text}
      </p>
    </>
  );
}

/** Shown when the wallet button seems to have opened nothing: the way to pay that always works. */
export function WalletNotOpened({ t, amount, address }: { t: Dict; amount: string; address: string }) {
  // No clipboard access: the steps below show the address, to copy it by hand.
  const [copied, copy] = useCopy(address, () => document.querySelector(".steps")?.scrollIntoView());
  return (
    <div className="warning not-opened">
      <p>{t.walletNotOpened(amount)}</p>
      <button type="button" className="copy" onClick={copy}>
        {copied ? t.copied : t.copyAddress}
      </button>
    </div>
  );
}

function PayDetails({ t, instructions, extension }: { t: Dict; instructions: Instructions; extension: ExtensionPay | null }) {
  const { amount, asset_code: asset, asset_issuer: issuer, destination, muxed_destination: muxed, memo, network, sep7_uri: uri } = instructions;
  // A payment may be on its way from the wallet of this browser: nothing here may invite to make another one.
  const paying = extension !== null && isBusy(extension.status);
  const [notOpened, setNotOpened] = useState(false);
  const stopWatching = useRef(() => {});
  useEffect(() => () => stopWatching.current(), []);
  // The link opens the wallet by itself: this only watches what happens next.
  const onOpenWallet = () => {
    stopWatching.current();
    setNotOpened(false);
    const timers = { set: (run: () => void, ms: number) => window.setTimeout(run, ms), clear: (id: number) => window.clearTimeout(id) };
    stopWatching.current = watchWalletOpen(window, timers, () => setNotOpened(true));
  };
  return (
    <>
      <section className="card scan">
        {extension && <ExtensionButton t={t} extension={extension} />}
        <h2>{t.scan}</h2>
        <QrCode text={uri} label={t.qrLabel} />
        {/* Not while a payment may be on its way: this would make another one. */}
        {!paying && (
          <>
            <a className="button" href={uri} onClick={onOpenWallet}>
              {t.openWallet}
            </a>
            {!notOpened && <p className="note computer-only">{t.openWalletHelp}</p>}
          </>
        )}
        <div className="wallet-status" role="status">
          {notOpened && !paying && <WalletNotOpened t={t} amount={`${amount} ${asset}`} address={muxed} />}
        </div>
      </section>
      <section className="card">
        <h2>{t.manual}</h2>
        <p className="send">{t.sendExactly(`${amount} ${asset}`)}</p>
        <ol className="steps">
          <li>
            <p>{t.stepAddress}</p>
            <dl>
              <CopyRow t={t} label={t.addressWithMemo} value={muxed} />
            </dl>
          </li>
          <li>
            <p>{t.chooseAsset(asset)}</p>
          </li>
          <li>
            <p>{t.stepAmount}</p>
            <dl>
              <CopyRow t={t} label={t.amountToSend} value={`${amount} ${asset}`} copyValue={amount} />
            </dl>
          </li>
        </ol>
        <p className="warning">{t.networkOnly(asset)}</p>
        <dl>
          <div className="row">
            <dt>{t.network}</dt>
            <dd>
              <span className="data">Stellar ({network})</span>
            </dd>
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
        <details>
          <summary>{t.checkAsset(asset)}</summary>
          <p>{t.checkAssetWhen(asset)}</p>
          <dl>
            <CopyRow t={t} label={t.assetIssuer} value={issuer} />
          </dl>
        </details>
      </section>
    </>
  );
}

/** Too little time to open a wallet and send a payment without a hurry. */
const HURRY_MS = 120_000;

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
      {instructions?.network === "testnet" && <p className="warning notice">{t.testPayment}</p>}
      <section className={instructions ? "card summary summary--payable" : "card summary"}>
        <StateOrnament view={view} />
        {seller && (
          <p className="note seller">
            {t.shop.buyingAt} <strong>{seller}</strong>
          </p>
        )}
        {/* Announced when the state changes. The countdown stays out of it. */}
        <div role="status">
          {copy.title === copy.label ? (
            <h1 className="label">{copy.label}</h1>
          ) : (
            <>
              <p className="label">{copy.label}</p>
              <h1>{copy.title}</h1>
            </>
          )}
          {text && <p>{text}</p>}
        </div>
        <p className="amount">{instructions ? `${instructions.amount} ${instructions.asset_code}` : amount}</p>
        {instructions && (
          <p className="timer">
            <span>{t.timeLeft}</span>
            <span className="data" role="timer">
              {formatRemaining(Date.parse(session.expires_at) - now)}
            </span>
          </p>
        )}
        {instructions && Date.parse(session.expires_at) - now < HURRY_MS && (
          <p className="hurry" role="alert">
            {t.hurry}
          </p>
        )}
        {instructions && <p className="note">{t.keepOpen}</p>}
        {session.items && (
          <ul className="lines" aria-label={t.shop.cart}>
            {session.items.map((item, i) => (
              <li key={i}>
                <span>
                  {item.quantity} × {item.name} {item.variant_name}
                </span>
                <span className="data">{lineTotal(item)}</span>
              </li>
            ))}
          </ul>
        )}
        {offline && (
          <p className="note offline" role="alert">
            {t.offline}
          </p>
        )}
        {view === "expired" && nothingPaid && restartHref && (
          <a className="button" href={restartHref}>
            {t.restart}
          </a>
        )}
        {view === "paid" && fromShop && restartHref && (
          <a className="button" href={restartHref}>
            {t.shop.again}
          </a>
        )}
      </section>
      {instructions && <PayDetails t={t} instructions={instructions} extension={extension} />}
    </>
  );
}

/** Finds the link in what the buyer pastes and opens it. The button is there only when it can work. */
function PasteLink({ t }: { t: Dict }) {
  const [text, setText] = useState("");
  const linkId = findLinkId(text);
  return (
    <form
      className="paste"
      onSubmit={(event) => {
        event.preventDefault();
        if (linkId) location.assign(linkPath(linkId, location.search));
      }}
    >
      <label htmlFor="paste-link">{t.pasteLink}</label>
      <input
        id="paste-link"
        type="text"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={text}
        onChange={(event) => setText(event.target.value)}
        aria-describedby="paste-result"
      />
      <p id="paste-result" className={linkId ? "note good" : "note"} role="status">
        {text.trim() && (linkId ? t.pastedComplete : t.pastedIncomplete)}
      </p>
      {linkId && (
        <button type="submit" className="button">
          {t.openPayment}
        </button>
      )}
    </form>
  );
}

/** The API counts attempts per minute. */
const RATE_LIMIT_MS = 60_000;

function RetryButton({ t, wait, onRetry }: { t: Dict; wait: number; onRetry(): void }) {
  const [left, setLeft] = useState(wait);
  useEffect(() => {
    if (wait === 0) return;
    const end = Date.now() + wait;
    const timer = setInterval(() => {
      const next = Math.max(0, end - Date.now());
      setLeft(next);
      if (next === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [wait]);
  return (
    <button type="button" className="button" disabled={left > 0} onClick={onRetry}>
      {left > 0 ? t.retryIn(formatRemaining(left)) : t.retry}
    </button>
  );
}

export interface Failure {
  reason: FailureReason;
  kind: "link" | "session" | "shop";
  online?: boolean;
}

export function failureCopy(t: Dict, { reason, kind, online = true }: Failure): { title: string; text: string } {
  const { linkIncomplete, linkNotFound, sessionNotFound, shopNotFound, inactive, rateLimited, noInternet, unavailable } = t.failures;
  return {
    link_incomplete: linkIncomplete,
    not_found: { link: linkNotFound, session: sessionNotFound, shop: shopNotFound }[kind],
    link_inactive: inactive,
    rate_limited: rateLimited,
    // These two only happen with a cart, and the shop page explains them.
    price_changed: unavailable,
    out_of_stock: unavailable,
    unavailable: online ? unavailable : noInternet,
  }[reason];
}

export interface FailurePageProps extends Failure {
  t: Dict;
  onRetry(): void;
}

export function FailurePage({ t, reason, kind, online = true, onRetry }: FailurePageProps) {
  const copy = failureCopy(t, { reason, kind, online });
  // Not for a lost session: that buyer may have paid already.
  const wrongLink = reason === "link_incomplete" || (reason === "not_found" && kind === "link");
  return (
    <section className="card summary">
      <StateOrnament view="expired" />
      <div role="alert">
        <h1>{copy.title}</h1>
        <p>{copy.text}</p>
      </div>
      {wrongLink && <p className="warning notice">{t.sendNothingYet}</p>}
      {wrongLink && <PasteLink t={t} />}
      {(reason === "rate_limited" || reason === "unavailable") && (
        <RetryButton key={reason} t={t} wait={reason === "rate_limited" ? RATE_LIMIT_MS : 0} onRetry={onRetry} />
      )}
    </section>
  );
}
