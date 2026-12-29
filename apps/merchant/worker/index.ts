/** The API Worker, reached through a service binding. */
export interface Env {
  API: { fetch(request: Request): Promise<Response> };
}

/** What the page uses. The rest of the API, such as creating accounts with the admin token, is not served here. */
const SERVED = /^\/v1\/(auth|members|account|stores|products|reports|sales|brand|payment_links|checkout_sessions|public\/product_photos)(\/|$)/;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (SERVED.test(new URL(request.url).pathname)) return env.API.fetch(request);
    return new Response("Not found", { status: 404 });
  },
};
