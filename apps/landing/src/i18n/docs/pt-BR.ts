import type { DocsDict } from "./en";

const APP = "https://capipay-app.pages.dev";
const DEMO = "https://capipay-checkout.pages.dev/pay/plink_wastndwklmg3dohbnddees7hwa";
const REPOSITORY = "https://github.com/Zer0-Knowledge-Hack/capipay";

// Brazilian Portuguese, "você". The IDs are the ones of en.ts.
export const ptBR: DocsDict = {
  title: "Documentação · CapiPay",
  description: "Receba em USDC na Stellar com o CapiPay: sem código, com um link ou do seu próprio sistema com a API.",
  intro: "Receba em USDC na Stellar: sem código, com um link ou do seu próprio sistema. Tudo funciona na testnet da Stellar, sem dinheiro real.",
  contents: "Conteúdo",
  copy: "Copiar",
  copied: "Copiado",
  groups: [
    {
      title: "Primeiros passos",
      sections: [
        {
          id: "overview",
          title: "Como o CapiPay funciona",
          blocks: [
            "Cada venda abre uma **sessão de pagamento**: um único pagamento, com seu valor, sua própria referência e um tempo limite. O comprador paga de qualquer wallet da Stellar. O CapiPay vê o pagamento na rede, marca a sessão como `paid` e envia a você o valor menos a taxa de 1%.",
            {
              head: ["Você quer", "Use"],
              rows: [
                ["Vender vários produtos", "Uma loja pública com carrinho, no app para lojistas"],
                ["Cobrar um preço pelo WhatsApp ou Instagram", "Um link de pagamento"],
                ["Cobrar pessoalmente", "O app para lojistas: ele mostra um QR code"],
                ["Cobrar do seu site ou sistema", "A API"],
              ],
            },
          ],
        },
        {
          id: "sell",
          title: "Vender sem código",
          blocks: [
            {
              steps: [
                `Abra o [app para lojistas](${APP}) e entre com o Google.`,
                "Em **Ajustes → Recebimentos**, adicione o endereço Stellar onde quer receber seu dinheiro. Se não tiver um, o app cria uma wallet de teste para você.",
                "Em **Produtos**, adicione o que você vende, com o preço em USDC.",
                "Em **Ajustes → Lojas**, abra sua loja ao público e copie o link.",
                "Compartilhe o link. Cada venda aparece em **Vendas**, com suas transações na Stellar.",
              ],
            },
            "Para cobrar um único preço, crie um link em **Cobrar → Links de pagamento**. Sua equipe também pode cobrar: convide-a em **Ajustes → Equipe**.",
          ],
        },
        {
          id: "pay",
          title: "Fazer um pagamento de teste",
          blocks: [
            "Você precisa de uma wallet da Stellar no modo **testnet**. Prepare-a antes de abrir o pagamento, porque a sessão expira.",
            {
              steps: [
                "Consiga XLM de teste para sua conta no [Friendbot](https://lab.stellar.org/account/fund).",
                "Adicione USDC à wallet. O emissor é `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`.",
                "Consiga USDC de teste no [faucet da Circle](https://faucet.circle.com), com a testnet da Stellar selecionada.",
                `Abra o [pagamento de teste](${DEMO}) e pague. A página muda para pago sozinha.`,
              ],
            },
            { note: `Não tem wallet? Clone o [repositório](${REPOSITORY}#how-to-run) e execute \`bun run demo\`: ele faz um pagamento real na testnet com um único comando.` },
          ],
        },
      ],
    },
    {
      title: "Integrar a API",
      sections: [
        {
          id: "try",
          title: "Testar sem uma chave",
          blocks: [
            "Qualquer pessoa pode abrir um link de pagamento, então isto funciona agora mesmo. Abre uma sessão de 0.50 USDC de teste:",
            { code: "open", label: "Abrir uma sessão" },
            { code: "opened", label: "Resposta, resumida" },
            "Consulte o status a cada 3 a 5 segundos, no máximo:",
            { code: "follow", label: "Acompanhar a sessão" },
          ],
        },
        {
          id: "keys",
          title: "Autenticação",
          blocks: [
            "O resto da API precisa de uma chave. Envie-a no cabeçalho `Authorization`, sempre do seu servidor:",
            { code: "auth", label: "Requisição com chave" },
            {
              note: `Ainda não é possível criar uma chave por conta própria. Para ter uma de testnet, peça com uma [pergunta no GitHub](${REPOSITORY}/issues/new/choose). Você também pode [executar a API no seu computador](${REPOSITORY}#run-the-api-locally) e criar a sua. Nunca publique uma chave.`,
            },
          ],
        },
        {
          id: "sessions",
          title: "Cobrar do seu sistema",
          blocks: [
            "**1. Crie uma sessão** quando o comprador estiver pronto para pagar:",
            { code: "create", label: "Criar uma sessão" },
            {
              list: [
                "`amount` é um texto, nunca um número: `\"25.00\"`. O mínimo é 0.10 USDC.",
                "`session_ttl_seconds` é opcional: de 300 a 86400. Sem ele, uma sessão dura 10 minutos.",
                "`Idempotency-Key` permite tentar de novo sem risco. Por 24 horas, a mesma chave com a mesma requisição devolve a mesma sessão.",
                "`store_id` é opcional. Sem ele, a venda pertence à sua loja principal.",
              ],
            },
            "**2. Envie o comprador** para a página de pagamento da sessão:",
            { code: "server", label: "Node.js" },
            "**3. Verifique o status** antes de entregar. Confie na API, nunca em uma captura de tela:",
            { code: "status", label: "Ler a sessão" },
          ],
        },
        {
          id: "statuses",
          title: "Status",
          blocks: [
            {
              head: ["Status", "O que aconteceu", "O que fazer"],
              rows: [
                ["`created`", "A sessão existe e ninguém a abriu", "Esperar"],
                ["`pending`", "O comprador tem os dados do pagamento", "Esperar"],
                ["`partially_paid`", "Chegou menos que o valor", "Esperar: o comprador pode enviar o resto antes de expirar"],
                ["`paid`", "Chegou o valor completo", "Entregar"],
                ["`expired`", "O tempo acabou", "Abrir outra sessão"],
                ["`late_payment`", "Chegou dinheiro depois do limite", "Esperar: se completar o valor em até 24 horas, passa a `paid`"],
              ],
            },
            "`refunded` e `partially_refunded` estão reservados: os reembolsos ainda não estão disponíveis.",
          ],
        },
        {
          id: "webhooks",
          title: "Webhooks",
          blocks: [
            { note: "Os webhooks estão escritos e testados, mas a implantação de testnet ainda não os envia. Enquanto isso, consulte o status da sessão." },
            "Registre um endereço `https` público com `POST /v1/webhook_endpoints`. A resposta traz o segredo para verificar a assinatura, e ele é mostrado uma única vez. Cada mudança de status chega como uma requisição assinada:",
            { code: "event", label: "Corpo de um evento" },
            "Verifique a assinatura antes de confiar nele. O formato é [Standard Webhooks](https://www.standardwebhooks.com), então as bibliotecas dele também servem:",
            { code: "verify", label: "Node.js" },
            {
              list: [
                "Responda com qualquer `2xx` em menos de 10 segundos. Caso contrário, ele é enviado de novo, até 8 vezes em cerca de 45 horas.",
                "O mesmo evento pode chegar duas vezes: ignore um `webhook-id` que você já processou.",
                "Os eventos podem chegar fora de ordem: use o `timestamp` deles.",
              ],
            },
          ],
        },
      ],
    },
    {
      title: "Referência",
      sections: [
        {
          id: "endpoints",
          title: "Endpoints",
          blocks: [
            "O endereço da API na testnet é `https://capipay-testnet.pages.dev`. As requisições e as respostas são JSON.",
            {
              head: ["Endpoint", "O que faz"],
              rows: [
                ["`GET /v1/account`", "Sua conta e o endereço onde você recebe"],
                ["`PUT /v1/account/payout_address`", "Muda onde você recebe seu dinheiro"],
                ["`POST /v1/checkout_sessions`", "Cria uma sessão, por um valor ou por produtos"],
                ["`GET /v1/checkout_sessions/{id}`", "Uma sessão"],
                ["`GET /v1/checkout_sessions/{id}/events`", "Suas mudanças de status"],
                ["`POST /v1/payment_links`", "Cria um link de pagamento"],
                ["`GET /v1/payment_links`", "Seus links"],
                ["`POST /v1/payment_links/{id}/deactivate`", "Desativa um link para sempre"],
                ["`GET /v1/payouts`", "O que foi enviado a você, com cada transação"],
                ["`GET` e `POST /v1/stores`", "Suas lojas"],
                ["`GET` e `POST /v1/products`", "Seus produtos"],
                ["`GET` e `POST /v1/webhook_endpoints`", "Seus endereços de webhooks"],
              ],
            },
          ],
        },
        {
          id: "errors",
          title: "Erros",
          blocks: [
            "Cada erro tem um `code` estável para o seu programa e um `message` para as pessoas:",
            { code: "error", label: "Um erro" },
            {
              head: ["HTTP", "Código", "Por quê"],
              rows: [
                ["400", "`invalid_request`", "O corpo ou um parâmetro não é válido"],
                ["401", "`unauthorized`", "A chave falta ou está errada"],
                ["404", "`not_found`", "Não existe, ou não é seu"],
                ["410", "`link_inactive`", "O link de pagamento está desativado"],
                ["422", "`invalid_amount`", "Não é um valor, ou é menor que 0.10 USDC"],
                ["422", "`payout_address_required`", "Sua conta ainda não tem onde receber"],
                ["422", "`idempotency_key_reused`", "Essa chave foi usada com uma requisição diferente"],
                ["429", "`rate_limited`", "Requisições demais: espere um minuto"],
              ],
            },
          ],
        },
        {
          id: "limits",
          title: "Taxas e limites",
          blocks: [
            {
              list: [
                "**Taxa:** 1% de cada pagamento concluído, sem parte fixa. O lojista recebe o resto.",
                "**Pagamento mínimo:** 0.10 USDC.",
                "**Pagamentos a mais:** você recebe o valor da sessão. O excedente fica guardado para o comprador.",
                "**Custódia:** o CapiPay repassa o valor líquido de um pagamento concluído. Só retém dinheiro enquanto uma exceção é resolvida.",
                "**Redes:** USDC na testnet da Stellar. A rede principal não está aberta.",
              ],
            },
            `Falta algo ou há um erro? [Conte para a gente no GitHub](${REPOSITORY}/issues/new/choose).`,
          ],
        },
      ],
    },
  ],
};
