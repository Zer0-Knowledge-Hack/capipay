/** The API Worker, reached through a service binding. */
export interface Env {
  API: { fetch(request: Request): Promise<Response> };
}

/** Passes the public API through, so the page needs no CORS. The rest of the API is not served here. */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname.startsWith("/v1/public/")) return env.API.fetch(request);
    return new Response("Not found", { status: 404 });
  },
};
