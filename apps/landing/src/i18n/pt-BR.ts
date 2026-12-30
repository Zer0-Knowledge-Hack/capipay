import type { Dict } from "./en";

// Brazilian Portuguese, "você". Informal but not slangy. See docs/brand/README.md.
export const ptBR: Dict = {
  meta: {
    title: "CapiPay · Pagamentos em USDC verificados na Stellar",
    description:
      "Links de pagamento e API em USDC na Stellar para lojistas da América Latina. Verificados na rede, direto na sua carteira.",
  },
  header: {
    skip: "Pular para o conteúdo",
    nav: { how: "Como funciona", pricing: "Preços", developers: "Desenvolvedores", docs: "Documentação" },
    navLabel: "Principal",
    languageLabel: "Idioma",
    cta: "Testar na testnet",
  },
  hero: {
    eyebrow: "Links de pagamento e API em USDC · Stellar",
    badge: "Ativo na testnet · sem dinheiro real",
    title: "Receba em USDC. Seu negócio segue sozinho.",
    sub: "Compartilhe um link pelo WhatsApp ou Instagram. O pagamento é verificado na rede, não em um print, e o valor líquido é enviado à sua carteira automaticamente.",
    primary: "Testar na testnet",
    secondary: "Ver a API",
    previewLabel: "Prévia do checkout",
    merchant: "Exemplo · Velas de soja",
    timer: "Tempo para pagar",
    pay: "Pagar com carteira",
    paid: "Pago",
    paidSub: "Já na sua carteira",
  },
  why: {
    eyebrow: "Chega de comprovantes falsos",
    title: "Um print não é prova. O status do pagamento, sim.",
    features: [
      {
        title: "Verificado na rede",
        text: "O CapiPay detecta o pagamento na Stellar e o concilia com o memo da sessão. Ninguém consegue mostrar um pagamento que não existe.",
      },
      {
        title: "Seu negócio segue sozinho",
        text: "Quando o pagamento é confirmado, o status muda sozinho. Os webhooks assinados, para o seu sistema também continuar, estão em desenvolvimento.",
      },
      {
        title: "Direto na sua carteira",
        text: "O valor líquido é repassado automaticamente para a sua carteira de recebimento. Só guardamos dinheiro enquanto um problema com um pagamento é resolvido.",
      },
    ],
  },
  how: {
    eyebrow: "Como funciona",
    title: "Do link à sua carteira, em três passos.",
    steps: [
      {
        title: "Crie seu link",
        text: "Defina o valor em USDC e conecte sua carteira de recebimento. O cadastro ainda não está aberto.",
      },
      {
        title: "Compartilhe",
        text: "Envie pelo WhatsApp, Instagram ou pelo seu site. Cada vez que alguém abre o link, é criada uma sessão com o próprio memo.",
      },
      {
        title: "Receba e siga em frente",
        text: "O pagamento é verificado na Stellar e o valor líquido é enviado à sua carteira. Você segue com o seu dia.",
      },
    ],
  },
  states: {
    eyebrow: "Cada pagamento, com seu status",
    title: "Saiba o que aconteceu sem ler a blockchain",
    text: "Pagamentos parciais, a mais ou fora do prazo seguem regras claras. Se faltar dinheiro, o comprador completa com o mesmo memo antes de a sessão expirar.",
    caption: "Pagamentos de exemplo",
    columns: { item: "Produto", amount: "Valor", status: "Status" },
    items: ["Velas de soja", "Kit 3 aromas", "Difusor de bambu", "Vale-presente"],
    status: { paid: "Pago", waiting: "Aguardando", partial: "Parcial", expired: "Expirado" },
  },
  developers: {
    eyebrow: "Para desenvolvedores",
    title: "Uma API. O mesmo motor que os links usam.",
    text: "Crie sessões de checkout no seu SaaS e consulte o status delas. Os links de pagamento usam esta mesma API pública. Os webhooks assinados estão em desenvolvimento.",
    codeLabel: "Exemplo ilustrativo",
    cta: "Ler a documentação",
  },
  pricing: {
    eyebrow: "Preços",
    title: "1% por pagamento aprovado. Sem tarifa fixa.",
    sub: "Sem taxa de adesão, sem mensalidade e sem custo extra para receber na hora. Está prevista uma taxa menor para volumes maiores.",
    tiers: [
      { fee: "1%", range: "Até 10.000 USDC por mês" },
      { fee: "0,8%", range: "De 10.000 a 50.000 USDC por mês" },
      { fee: "0,6%", range: "Acima de 50.000 USDC por mês" },
    ],
    note: "Hoje todos os pagamentos têm a taxa de 1%. As outras faixas ainda não estão ativas.",
  },
  testnet: {
    title: "Veja funcionando na testnet.",
    sub: "Pague um link de teste, encha um carrinho na loja de demonstração ou abra sua própria loja. Tudo funciona na testnet da Stellar, com dinheiro de teste.",
    pay: "Pagar um link de teste",
    shop: "Ver a loja de demonstração",
    app: "Abrir o app para lojistas",
    cta: "Para desenvolvedores: faça um pagamento com um único comando",
  },
  footer: {
    tagline: "Pagamentos em USDC verificados na Stellar · Feito na América Latina",
    source: "Código-fonte",
    copyright: "© 2026 CapiPay",
  },
};
