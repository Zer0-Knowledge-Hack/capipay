import { useEffect, useState } from "react";
import { createAttempts, type ExtensionStatus } from "./attempts";
import type { PublicSession } from "./session";
import type { BrowserWallet } from "./wallets";

export interface ExtensionPay {
  status: ExtensionStatus;
  /** The names of the wallets of this browser that can pay. Never empty. */
  wallets: string[];
  /** Pays with the wallet of that name. Without one, with the only wallet there is, or lets the buyer choose. */
  pay(name?: string): void;
}

/** Some extensions add themselves to the page a moment after it loads. */
const LOOK_AGAIN_MS = 1000;

/**
 * Paying `session` from a wallet extension, or null if this browser has none that can. The Stellar code is only
 * loaded when the buyer presses the button.
 */
export function useExtensionPay(session: PublicSession | null, now: () => number): ExtensionPay | null {
  const [wallets, setWallets] = useState<BrowserWallet[]>([]);
  const [status, setStatus] = useState<ExtensionStatus>("idle");
  const [attempts] = useState(() => createAttempts<BrowserWallet>(setStatus));
  const instructions = session?.instructions ?? null;
  const due = instructions?.amount;

  useEffect(() => {
    const look = () => void import("./wallets").then(({ findWallets, knownWallets }) => findWallets(knownWallets())).then(setWallets, () => {});
    look();
    const again = setTimeout(look, LOOK_AGAIN_MS);
    return () => clearTimeout(again);
  }, []);
  useEffect(() => attempts.dueChanged(), [attempts, due]);

  if (wallets.length === 0 || session === null || instructions === null) return null;
  return {
    status,
    wallets: wallets.map((w) => w.name),
    pay: (name) =>
      attempts.pay(wallets, name, async ({ wallet }) => {
        const { payWithExtension } = await import("./extension");
        return payWithExtension(
          { instructions, expiresAt: Date.parse(session.expires_at) },
          { wallet, now, fetch: (url, init) => fetch(url, init) },
        );
      }),
  };
}
