import type { PayOutcome } from "./extension";

/** `choosing`: the browser has several wallets and the buyer is picking one. */
export type ExtensionStatus = "idle" | "choosing" | "paying" | PayOutcome;

/** Paying again while one of these holds could pay twice. */
export const isBusy = (status: ExtensionStatus): boolean => status === "paying" || status === "sent" || status === "unconfirmed";

export interface Attempts<W> {
  /** Pays with the wallet of that name. Without one, with the only wallet there is, or lets the buyer choose. */
  pay(wallets: W[], name: string | undefined, payWith: (wallet: W) => Promise<PayOutcome>): void;
  /** What is due changes when a payment is recorded: what is left can then be paid too. */
  dueChanged(): void;
}

/**
 * Allows one payment at a time. It keeps the status itself, because two quick presses can both arrive
 * before the page draws the button as disabled.
 */
export function createAttempts<W extends { name: string }>(show: (status: ExtensionStatus) => void): Attempts<W> {
  let status: ExtensionStatus = "idle";
  const set = (next: ExtensionStatus) => {
    status = next;
    show(next);
  };
  return {
    pay(wallets, name, payWith) {
      if (isBusy(status)) return;
      const selected = name === undefined && wallets.length === 1 ? wallets[0] : wallets.find((w) => w.name === name);
      if (!selected) return set("choosing");
      set("paying");
      payWith(selected).then(set, () => set("failed"));
    },
    dueChanged() {
      if (status !== "paying") set("idle");
    },
  };
}
