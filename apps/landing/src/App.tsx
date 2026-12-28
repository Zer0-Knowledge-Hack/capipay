import { Header } from "./components/Header";
import { Developers, Footer, Hero, HowItWorks, PaymentStates, Pricing, Testnet, Why } from "./components/Sections";

export function App() {
  return (
    <div id="top">
      <Header />
      <main id="main">
        <Hero />
        <Why />
        <HowItWorks />
        <PaymentStates />
        <Developers />
        <Pricing />
        <Testnet />
      </main>
      <Footer />
    </div>
  );
}
