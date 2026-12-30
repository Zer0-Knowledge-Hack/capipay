import type { DocsDict } from "./en";

const APP = "https://capipay-app.pages.dev";
const DEMO = "https://capipay-checkout.pages.dev/pay/plink_wastndwklmg3dohbnddees7hwa";
const REPOSITORY = "https://github.com/Zer0-Knowledge-Hack/capipay";

// Neutral Latin American Spanish, "tú". The IDs are the ones of en.ts.
export const es: DocsDict = {
  title: "Documentación · CapiPay",
  description: "Cobra en USDC en Stellar con CapiPay: sin código, con un link o desde tu propio sistema con la API.",
  intro: "Cobra en USDC en Stellar: sin código, con un link o desde tu propio sistema. Todo funciona en la testnet de Stellar, sin dinero real.",
  contents: "Contenido",
  copy: "Copiar",
  copied: "Copiado",
  groups: [
    {
      title: "Primeros pasos",
      sections: [
        {
          id: "overview",
          title: "Cómo funciona CapiPay",
          blocks: [
            "Cada venta abre una **sesión de pago**: un solo pago, con su monto, su propia referencia y un tiempo límite. El comprador paga desde cualquier wallet de Stellar. CapiPay ve el pago en la red, marca la sesión como `paid` y te envía el monto menos la comisión del 1%.",
            {
              head: ["Quieres", "Usa"],
              rows: [
                ["Vender varios productos", "Una tienda pública con carrito, desde la app para comercios"],
                ["Cobrar un precio por WhatsApp o Instagram", "Un link de pago"],
                ["Cobrar en persona", "La app para comercios: muestra un código QR"],
                ["Cobrar desde tu sitio web o sistema", "La API"],
              ],
            },
          ],
        },
        {
          id: "sell",
          title: "Vender sin código",
          blocks: [
            {
              steps: [
                `Abre la [app para comercios](${APP}) y entra con Google.`,
                "En **Ajustes → Tus cobros**, agrega la dirección de Stellar donde quieres recibir tu dinero. Si no tienes una, la app te crea una wallet de prueba.",
                "En **Productos**, agrega lo que vendes, con su precio en USDC.",
                "En **Ajustes → Tiendas**, abre tu tienda al público y copia su link.",
                "Comparte el link. Cada venta aparece en **Ventas**, con sus transacciones en Stellar.",
              ],
            },
            "Para cobrar un solo precio, crea un link en **Cobrar → Links de pago**. Tu equipo también puede cobrar: invítalo en **Ajustes → Equipo**.",
          ],
        },
        {
          id: "pay",
          title: "Hacer un pago de prueba",
          blocks: [
            "Necesitas una wallet de Stellar en modo **testnet**. Prepárala antes de abrir el pago, porque la sesión vence.",
            {
              steps: [
                "Consigue XLM de prueba para tu cuenta en [Friendbot](https://lab.stellar.org/account/fund).",
                "Agrega USDC a la wallet. El emisor es `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`.",
                "Consigue USDC de prueba en el [faucet de Circle](https://faucet.circle.com), con la testnet de Stellar elegida.",
                `Abre el [pago de prueba](${DEMO}) y págalo. La página cambia a pagado sola.`,
              ],
            },
            { note: `¿No tienes wallet? Clona el [repositorio](${REPOSITORY}#how-to-run) y ejecuta \`bun run demo\`: hace un pago real en testnet con un solo comando.` },
          ],
        },
      ],
    },
    {
      title: "Integrar la API",
      sections: [
        {
          id: "try",
          title: "Probar sin una clave",
          blocks: [
            "Cualquiera puede abrir un link de pago, así que esto funciona ahora mismo. Abre una sesión de 0.50 USDC de prueba:",
            { code: "open", label: "Abrir una sesión" },
            { code: "opened", label: "Respuesta, resumida" },
            "Consulta su estado cada 3 a 5 segundos como máximo:",
            { code: "follow", label: "Seguir la sesión" },
          ],
        },
        {
          id: "keys",
          title: "Autenticación",
          blocks: [
            "El resto de la API necesita una clave. Envíala en el encabezado `Authorization`, siempre desde tu servidor:",
            { code: "auth", label: "Solicitud con clave" },
            {
              note: `Todavía no puedes crear una clave por tu cuenta. Para tener una de testnet, pídela con una [pregunta en GitHub](${REPOSITORY}/issues/new/choose). También puedes [ejecutar la API en tu computadora](${REPOSITORY}#run-the-api-locally) y crear la tuya. Nunca publiques una clave.`,
            },
          ],
        },
        {
          id: "sessions",
          title: "Cobrar desde tu sistema",
          blocks: [
            "**1. Crea una sesión** cuando el comprador está listo para pagar:",
            { code: "create", label: "Crear una sesión" },
            {
              list: [
                "`amount` es un texto, nunca un número: `\"25.00\"`. El mínimo es 0.10 USDC.",
                "`session_ttl_seconds` es opcional: de 300 a 86400. Sin él, una sesión dura 10 minutos.",
                "`Idempotency-Key` permite reintentar sin riesgo. Durante 24 horas, la misma clave con la misma solicitud devuelve la misma sesión.",
                "`store_id` es opcional. Sin él, la venta pertenece a tu tienda principal.",
              ],
            },
            "**2. Envía al comprador** a la página de pago de la sesión:",
            { code: "server", label: "Node.js" },
            "**3. Revisa el estado** antes de entregar. Confía en la API, nunca en una captura:",
            { code: "status", label: "Leer la sesión" },
          ],
        },
        {
          id: "statuses",
          title: "Estados",
          blocks: [
            {
              head: ["Estado", "Qué pasó", "Qué hacer"],
              rows: [
                ["`created`", "La sesión existe y nadie la abrió", "Esperar"],
                ["`pending`", "El comprador tiene los datos del pago", "Esperar"],
                ["`partially_paid`", "Llegó menos que el monto", "Esperar: el comprador puede enviar el resto antes de que venza"],
                ["`paid`", "Llegó el monto completo", "Entregar"],
                ["`expired`", "Se acabó el tiempo", "Abrir otra sesión"],
                ["`late_payment`", "Llegó dinero después del límite", "Esperar: si completa el monto dentro de 24 horas, pasa a `paid`"],
              ],
            },
            "`refunded` y `partially_refunded` están reservados: los reembolsos todavía no están disponibles.",
          ],
        },
        {
          id: "webhooks",
          title: "Webhooks",
          blocks: [
            { note: "Los webhooks están escritos y probados, pero el despliegue de testnet todavía no los envía. Mientras tanto, consulta el estado de la sesión." },
            "Registra una dirección `https` pública con `POST /v1/webhook_endpoints`. La respuesta trae el secreto para verificar la firma, y se muestra una sola vez. Cada cambio de estado llega como una solicitud firmada:",
            { code: "event", label: "Cuerpo de un evento" },
            "Verifica la firma antes de confiar en él. El formato es [Standard Webhooks](https://www.standardwebhooks.com), así que sus librerías también sirven:",
            { code: "verify", label: "Node.js" },
            {
              list: [
                "Responde con cualquier `2xx` en menos de 10 segundos. Si no, se envía de nuevo, hasta 8 veces en unas 45 horas.",
                "El mismo evento puede llegar dos veces: ignora un `webhook-id` que ya procesaste.",
                "Los eventos pueden llegar desordenados: usa su `timestamp`.",
              ],
            },
          ],
        },
      ],
    },
    {
      title: "Referencia",
      sections: [
        {
          id: "endpoints",
          title: "Endpoints",
          blocks: [
            "La dirección de la API en testnet es `https://capipay-testnet.pages.dev`. Las solicitudes y las respuestas son JSON.",
            {
              head: ["Endpoint", "Qué hace"],
              rows: [
                ["`GET /v1/account`", "Tu cuenta y la dirección donde cobras"],
                ["`PUT /v1/account/payout_address`", "Cambia dónde recibes tu dinero"],
                ["`POST /v1/checkout_sessions`", "Crea una sesión, por un monto o por productos"],
                ["`GET /v1/checkout_sessions/{id}`", "Una sesión"],
                ["`GET /v1/checkout_sessions/{id}/events`", "Sus cambios de estado"],
                ["`POST /v1/payment_links`", "Crea un link de pago"],
                ["`GET /v1/payment_links`", "Tus links"],
                ["`POST /v1/payment_links/{id}/deactivate`", "Desactiva un link para siempre"],
                ["`GET /v1/payouts`", "Lo que se te envió, con cada transacción"],
                ["`GET` y `POST /v1/stores`", "Tus tiendas"],
                ["`GET` y `POST /v1/products`", "Tus productos"],
                ["`GET` y `POST /v1/webhook_endpoints`", "Tus direcciones de webhooks"],
              ],
            },
          ],
        },
        {
          id: "errors",
          title: "Errores",
          blocks: [
            "Cada error tiene un `code` estable para tu programa y un `message` para las personas:",
            { code: "error", label: "Un error" },
            {
              head: ["HTTP", "Código", "Por qué"],
              rows: [
                ["400", "`invalid_request`", "El cuerpo o un parámetro no es válido"],
                ["401", "`unauthorized`", "Falta la clave o es incorrecta"],
                ["404", "`not_found`", "No existe, o no es tuyo"],
                ["410", "`link_inactive`", "El link de pago está desactivado"],
                ["422", "`invalid_amount`", "No es un monto, o es menor que 0.10 USDC"],
                ["422", "`payout_address_required`", "Tu cuenta todavía no tiene dónde cobrar"],
                ["422", "`idempotency_key_reused`", "Esa clave se usó con una solicitud diferente"],
                ["429", "`rate_limited`", "Demasiadas solicitudes: espera un minuto"],
              ],
            },
          ],
        },
        {
          id: "limits",
          title: "Comisiones y límites",
          blocks: [
            {
              list: [
                "**Comisión:** 1% de cada pago exitoso, sin parte fija. El comercio recibe el resto.",
                "**Pago mínimo:** 0.10 USDC.",
                "**Pagos de más:** recibes el monto de la sesión. El excedente se guarda para el comprador.",
                "**Custodia:** CapiPay reenvía el neto de un pago exitoso. Solo retiene dinero mientras se resuelve una excepción.",
                "**Redes:** USDC en la testnet de Stellar. La red principal no está abierta.",
              ],
            },
            `¿Falta algo o hay un error? [Cuéntanos en GitHub](${REPOSITORY}/issues/new/choose).`,
          ],
        },
      ],
    },
  ],
};
