import { useEffect, useRef, useState } from "react";
import type { PayOutcome } from "./extension";
import type { PublicSession } from "./session";
import type { BrowserWallet } from "./wallets";

/** `choosing`: the browser has several wallets and the buyer is picking one. */
export type ExtensionStatus = "idle" | "choosing" | "paying" | PayOutcome;

export interface ExtensionPay {
  status: ExtensionStatus;
  /** The names of the wallets of this browser that can pay. Never empty. */
  wallets: string[];
  /** Pays with the wallet of that name. Without one, with the only wallet there is, or lets the buyer choose. */
  pay(name?: string): void;
}

/** Paying again while one of these holds could pay twice. */
export const isBusy = (status: ExtensionStatus): boolean => status === "paying" || status === "sent" || status === "unconfirmed";

/** Some extensions add themselves to the page a moment after it loads. */
const LOOK_AGAIN_MS = 1000;

/**
 * Paying `session` from a wallet extension, or null if this browser has none that can. The Stellar code is only
 * loaded when the buyer presses the button.
 */
export function useExtensionPay(session: PublicSession | null, now: () => number): ExtensionPay | null {
  const [wallets, setWallets] = useState<BrowserWallet[]>([]);
  const [status, setStatus] = useState<ExtensionStatus>("idle");
  const running = useRef(false);
  const instructions = session?.instructions ?? null;
  const due = instructions?.amount;

  useEffect(() => {
    const look = () => void import("./wallets").then(({ findWallets, knownWallets }) => findWallets(knownWallets())).then(setWallets, () => {});
    look();
    const again = setTimeout(look, LOOK_AGAIN_MS);
    return () => clearTimeout(again);
  }, []);
  // What is due changes when a payment is recorded: what is left can then be paid too.
  useEffect(() => {
    if (!running.current) setStatus("idle");
  }, [due]);

  const [first] = wallets;
  if (!first || session === null || instructions === null) return null;
  return {
    status,
    wallets: wallets.map((w) => w.name),
    pay: (name) => {
      if (running.current || isBusy(status)) return;
      const selected = name === undefined && wallets.length === 1 ? first : wallets.find((w) => w.name === name);
      if (!selected) return setStatus("choosing");
      running.current = true;
      setStatus("paying");
      import("./extension")
        .then(({ payWithExtension }) =>
          payWithExtension(
            { instructions, expiresAt: Date.parse(session.expires_at) },
            { wallet: selected.wallet, now, fetch: (url, init) => fetch(url, init) },
          ),
        )
        .catch((): PayOutcome => "failed")
        .then((outcome) => {
          running.current = false;
          setStatus(outcome);
        });
    },
  };
}
