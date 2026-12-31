import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { encode } from "uqr";
import type { FailureReason } from "../src/api";
import { DICTS, LANGS } from "../src/i18n";
import { FailurePage, SessionPage, WalletNotOpened } from "../src/pages";
import type { PublicSession } from "../src/session";
import type { ExtensionStatus } from "../src/attempts";
import { INSTRUCTIONS, NOW, session } from "./fixtures";

const render = (
  s: PublicSession,
  { now = NOW, offline = false, lang = "en" as (typeof LANGS)[number], restart = undefined as string | undefined } = {},
) => renderToStaticMarkup(<SessionPage t={DICTS[lang]} session={s} now={now} offline={offline} restartHref={restart} />);

const PAY_DETAILS = [
  INSTRUCTIONS.muxed_destination,
  INSTRUCTIONS.destination,
  INSTRUCTIONS.asset_issuer,
  INSTRUCTIONS.memo,
  "web+stellar",
  '<svg class="qr"',
];

describe("a session that can be paid", () => {
  for (const lang of LANGS) {
    test(`shows amount, address, memo, network, QR code and time left (${lang})`, () => {
      const html = render(session(), { lang });
      for (const detail of ["4.50 USDC", ...PAY_DETAILS, "Stellar", "testnet", "10:00", DICTS[lang].memoRequired]) expect(html).toContain(detail);
    });
  }

  // Any account can issue an asset called USDC: a buyer paying by hand needs the issuer to pick the right one.
  for (const lang of LANGS) {
    test(`the asset issuer has a label and a copy button (${lang})`, () => {
      const t = DICTS[lang];
      const html = render(session(), { lang });
      expect(html).toContain(`<dt>${t.assetIssuer}</dt>`);
      expect(html).toContain(`aria-label="${t.copyLabel(t.assetIssuer)}"`);
    });
  }

  // In a wallet that preselects XLM, or without the memo, the payment is lost to its session (#70).
  for (const lang of LANGS) {
    test(`copy and paste says what to send and needs no memo (${lang})`, () => {
      const t = DICTS[lang];
      const [byHand, withMemo] = render(session(), { lang }).split(`<h2>${t.manual}</h2>`)[1]!.split("<details");
      expect(byHand).toContain(`<p class="send">${t.sendExactly("4.50 USDC")}</p>`);
      expect(byHand).toContain(t.chooseAsset("USDC"));
      expect(byHand).toContain(INSTRUCTIONS.muxed_destination);
      for (const detail of [INSTRUCTIONS.destination, INSTRUCTIONS.memo]) expect(byHand).not.toContain(detail);
      for (const detail of [t.withMemo, INSTRUCTIONS.destination, INSTRUCTIONS.memo, t.memoRequired]) expect(withMemo).toContain(detail);
      expect(withMemo).not.toContain(INSTRUCTIONS.muxed_destination);
    });
  }

  // Without an app for `web+stellar:`, the button opens nothing and the browser tells the page nothing (#98).
  for (const lang of LANGS) {
    test(`the wallet button comes with what to do if it opens nothing (${lang})`, () => {
      const t = DICTS[lang];
      expect(render(session(), { lang })).toContain(`>${t.openWallet}</a><p class="note computer-only">${t.openWalletHelp}</p>`);
    });
  }

  const withWallets = (status: ExtensionStatus, wallets = ["Varial"], lang: (typeof LANGS)[number] = "en") =>
    renderToStaticMarkup(<SessionPage t={DICTS[lang]} session={session()} now={NOW} offline={false} extension={{ status, wallets, pay() {} }} />);

  for (const lang of LANGS) {
    test(`with a wallet in this browser, its button is above the QR code and the link stays (${lang})`, () => {
      const t = DICTS[lang];
      const html = withWallets("idle", ["Rabet"], lang);
      expect(html).toContain(`<button type="button" class="button">${t.extension.pay}</button>`);
      // The page belongs to no wallet: names are only for choosing between several.
      expect(html).not.toMatch(/Varial|Freighter|Rabet/);
      expect(html).toContain(t.extension.help);
      // The browser inside a wallet app also has one, and its buyer may prefer the link (#98).
      expect(html).toContain(`>${t.openWallet}</a><p class="note computer-only">${t.openWalletHelp}</p>`);
      // Above the QR code, which fills the screen of a laptop.
      expect(html.indexOf(t.extension.pay)).toBeLessThan(html.indexOf(t.scan));
      // Paying by hand stays on the page.
      expect(html).toContain(INSTRUCTIONS.muxed_destination);
    });
  }

  test("with several wallets, the buyer chooses one after pressing the button", () => {
    const wallets = ["Varial", "Rabet"];
    const idle = withWallets("idle", wallets);
    expect(idle).toContain(DICTS.en.extension.helpMany);
    expect(idle).not.toContain(">Rabet<");
    const choosing = withWallets("choosing", wallets);
    expect(choosing).toContain(DICTS.en.extension.choose);
    for (const name of wallets) expect(choosing).toContain(`<button type="button" class="button">${name}</button>`);
    expect(choosing).not.toContain(DICTS.en.extension.pay);
  });

  test("the buyer cannot press again while a payment may be on its way", () => {
    for (const status of ["paying", "sent", "unconfirmed"] as const) {
      const html = withWallets(status);
      expect(html).toContain(`<button type="button" class="button" disabled="">`);
      expect(html).toContain(DICTS.en.extension[status]);
      expect(html).not.toContain(DICTS.en.openWallet);
    }
  });

  test("when nothing was sent, the page says it and the buyer can try again or pay by hand", () => {
    for (const status of ["declined", "wrong_network", "no_funds", "failed"] as const) {
      const html = withWallets(status);
      expect(html).toContain(`<button type="button" class="button">`);
      expect(html).toContain(DICTS.en.extension[status]);
      expect(html).toContain(DICTS.en.openWallet);
      expect(DICTS.en.extension[status]).toContain("copy the address below");
    }
  });

  for (const lang of LANGS) {
    test(`if no wallet opens, says what to send and offers the address (${lang})`, () => {
      const t = DICTS[lang];
      const notice = renderToStaticMarkup(<WalletNotOpened t={t} amount="4.50 USDC" address={INSTRUCTIONS.muxed_destination} />);
      expect(notice).toContain(t.walletNotOpened("4.50 USDC"));
      expect(notice).toContain(`>${t.copyAddress}</button>`);
      // Only after pressing the button, in a region that is already there, so screen readers announce it.
      const html = render(session(), { lang });
      expect(html).not.toContain(t.walletNotOpened("4.50 USDC"));
      expect(html).toContain('<div class="wallet-status" role="status"></div>');
    });
  }

  test("that help is hidden unless the main pointer is a mouse, so phones do not show it", async () => {
    const css = await Bun.file(new URL("../src/app.css", import.meta.url)).text();
    expect(css).toMatch(
      /^\.computer-only \{\s*display: none;\s*\}\s+@media \(hover: hover\) and \(pointer: fine\) \{\s*\.computer-only \{\s*display: block;\s*\}\s*\}/m,
    );
  });

  for (const lang of LANGS) {
    test(`a test payment says so before the amount and the payment details (${lang})`, () => {
      const t = DICTS[lang];
      const html = render(session(), { lang });
      expect(html).toContain(t.testPayment);
      for (const detail of ['class="amount"', INSTRUCTIONS.muxed_destination, 'class="qr"'])
        expect(html.indexOf(t.testPayment)).toBeLessThan(html.indexOf(detail));
      expect(render(session({ instructions: { ...INSTRUCTIONS, network: "mainnet" } }), { lang })).not.toContain(t.testPayment);
    });

    test(`copy and paste is three steps in order: address, asset, amount (${lang})`, () => {
      const t = DICTS[lang];
      const steps = render(session(), { lang }).split('<ol class="steps">')[1]!.split("</ol>")[0]!.split("<li>").slice(1);
      expect(steps).toHaveLength(3);
      expect(steps[0]).toContain(t.stepAddress);
      expect(steps[0]).toContain(INSTRUCTIONS.muxed_destination);
      expect(steps[1]).toContain(t.chooseAsset("USDC"));
      expect(steps[2]).toContain(t.stepAmount);
      expect(steps[2]).toContain(`aria-label="${t.copyLabel(t.amountToSend)}"`);
    });

    test(`the asset issuer is in its own closed section, which says when to use it (${lang})`, () => {
      const t = DICTS[lang];
      const [before, section] = render(session(), { lang }).split(`<details><summary>${t.checkAsset("USDC")}</summary>`);
      // The link of the wallet button has it, but nobody reads that.
      expect(before!.replaceAll(/ href="[^"]*"/g, "")).not.toContain(INSTRUCTIONS.asset_issuer);
      expect(section).toContain(t.checkAssetWhen("USDC"));
      expect(section).toContain(INSTRUCTIONS.asset_issuer);
    });
  }

  test("text sizes are in rem, so they follow the text size the buyer chose in the browser", async () => {
    const css = await Bun.file(new URL("../src/app.css", import.meta.url)).text();
    const sizes = [...css.matchAll(/font(?:-size)?: ([^;]+);/g)].map((m) => m[1]!);
    expect(sizes.length).toBeGreaterThan(10);
    expect(sizes.filter((size) => size.includes("px"))).toEqual([]);
  });

  test("a partly paid one never says to use the memo again: the buyer may have paid without one", () => {
    for (const lang of LANGS) expect(DICTS[lang].views.partial.text("1.25", "4.50 USDC")).not.toMatch(/memo/i);
  });

  test("the QR code holds the SEP-7 URI", () => {
    const { data } = encode(INSTRUCTIONS.sep7_uri, { ecc: "L", border: 0 });
    const path = /<path d="([^"]+)"/.exec(render(session()).split('class="qr"')[1]!)![1]!;
    expect(path.match(/M/g)).toHaveLength(data.flat().filter(Boolean).length);
  });

  test("a partly paid one says what arrived and what is missing", () => {
    const html = render(session({ status: "partially_paid", paid_total: "1.25", instructions: { ...INSTRUCTIONS, amount: "3.25" } }));
    expect(html).toContain("1.25 of 4.50 USDC");
    // The amount that stands out is the one to send now.
    expect(html).toContain('<p class="amount">3.25 USDC</p>');
    for (const detail of PAY_DETAILS) expect(html).toContain(detail);
  });

  test("every state has a heading", () => {
    for (const status of ["pending", "partially_paid", "paid", "expired", "late_payment"] as const)
      expect(render(session({ status }))).toContain("<h1");
  });

  test("says when the connection is lost", () => {
    expect(render(session(), { offline: true })).toContain(DICTS.en.offline);
    expect(render(session())).not.toContain(DICTS.en.offline);
  });
});

describe("a session that cannot be paid shows no payment details", () => {
  const cases: [string, PublicSession, number, string][] = [
    // The last answer still had instructions, but the time ran out on the page.
    ["time is up", session(), NOW + 600_000, DICTS.en.views.checking.title],
    ["expired", session({ status: "expired", instructions: null }), NOW, DICTS.en.views.expired.title],
    ["late payment", session({ status: "late_payment", paid_total: "2.00", instructions: null }), NOW, "2.00 of 4.50 USDC"],
    ["paid", session({ status: "paid", paid_total: "4.50", instructions: null }), NOW, DICTS.en.views.paid.title],
    ["refunded", session({ status: "refunded", instructions: null }), NOW, DICTS.en.views.refunded.title],
  ];
  for (const [name, s, now, text] of cases) {
    test(name, () => {
      const html = render(s, { now });
      expect(html).toContain(text.replace("'", "&#x27;"));
      for (const detail of PAY_DETAILS) expect(html).not.toContain(detail);
    });
  }

  test("an expired one can start again from its link, unless money already arrived", () => {
    const expired = session({ status: "expired", instructions: null });
    expect(render(expired, { restart: "/pay/plink_a" })).toContain('href="/pay/plink_a"');
    expect(render(expired)).not.toContain("/pay/");
    const short = render({ ...expired, paid_total: "1.00" }, { restart: "/pay/plink_a" });
    expect(short).not.toContain("/pay/");
    expect(short).toContain("1.00 USDC");
  });
});

test("each failure has its own message, and only a passing one can be tried again", () => {
  const show = (reason: FailureReason, kind: "link" | "session" = "link") =>
    renderToStaticMarkup(<FailurePage t={DICTS.en} reason={reason} kind={kind} onRetry={() => {}} />);
  const pages = [show("not_found"), show("not_found", "session"), show("link_inactive"), show("rate_limited"), show("unavailable")];
  expect(new Set(pages).size).toBe(5);
  expect(pages.map((html) => html.includes("<button"))).toEqual([false, false, false, true, true]);
});

describe("a failure says what to do next", () => {
  for (const lang of LANGS) {
    const t = DICTS[lang];
    const show = (reason: FailureReason, { kind = "link" as "link" | "session", online = true } = {}) =>
      renderToStaticMarkup(<FailurePage t={t} reason={reason} kind={kind} online={online} onRetry={() => {}} />);

    test(`a cut link and an unknown one are different, and both take the right one (${lang})`, () => {
      expect(show("link_incomplete")).toContain(t.failures.linkIncomplete.title);
      expect(show("not_found")).toContain(t.failures.linkNotFound.title);
      for (const html of [show("link_incomplete"), show("not_found")]) {
        expect(html).toContain(t.pasteLink);
        expect(html).toContain("<input");
        expect(html).toContain(t.sendNothingYet);
      }
    });

    // Someone who lost a session may already have paid: "send nothing yet" or another link would mislead them.
    test(`a lost session and a passing problem do not ask for a link (${lang})`, () => {
      for (const html of [show("not_found", { kind: "session" }), show("rate_limited"), show("unavailable")]) {
        expect(html).not.toContain("<input");
        expect(html).not.toContain(t.sendNothingYet);
      }
    });

    test(`after too many attempts the button waits and says how long (${lang})`, () => {
      const html = show("rate_limited");
      expect(html).toContain("disabled");
      expect(html).toContain(t.retryIn("1:00"));
      expect(show("unavailable")).not.toContain("disabled");
    });

    test(`without internet it says so instead of blaming the payment (${lang})`, () => {
      expect(show("unavailable", { online: false })).toContain(t.failures.noInternet.title);
      expect(show("unavailable")).not.toContain(t.failures.noInternet.title);
    });

    test(`the last two minutes come with a warning (${lang})`, () => {
      const end = Date.parse(session().expires_at);
      expect(render(session(), { lang, now: end - 119_000 })).toContain(t.hurry);
      expect(render(session(), { lang, now: end - 121_000 })).not.toContain(t.hurry);
      expect(render(session(), { lang, now: end })).not.toContain(t.hurry);
    });
  }
});
