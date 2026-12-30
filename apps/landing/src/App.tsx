import { lazy, Suspense } from "react";
import { Header } from "./components/Header";
import { useI18n, usePageMeta } from "./i18n";
import { Developers, Footer, Hero, HowItWorks, PaymentStates, Pricing, Testnet, Why } from "./components/Sections";

// Its own file: who only visits the landing does not download the documentation.
const Docs = lazy(() => import("./docs/Docs"));
// Cloudflare Pages answers any path without a file with this same page.
const inDocs = /^\/docs\/?$/.test(window.location.pathname);

function Landing() {
  usePageMeta(useI18n().t.meta);
  return (
    <main id="main">
      <Hero />
      <Why />
      <HowItWorks />
      <PaymentStates />
      <Developers />
      <Pricing />
      <Testnet />
    </main>
  );
}

export function App() {
  return (
    <div id="top">
      <Header home={inDocs ? "/" : ""} />
      {inDocs ? (
        <Suspense fallback={<main id="main" style={{ minHeight: "100dvh" }} />}>
          <Docs />
        </Suspense>
      ) : (
        <Landing />
      )}
      <Footer />
    </div>
  );
}
