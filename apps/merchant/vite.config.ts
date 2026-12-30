import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The same setup as the checkout: `vite dev` takes the API from `wrangler dev` in apps/api, and the build
// includes the Worker, which reaches it through a service binding.
export default defineConfig(({ command }) => ({
  plugins: [react(), command === "build" && cloudflare()],
  // The port is one of the authorized origins of the Google client.
  server: { port: 5174, strictPort: true, proxy: { "/v1/": process.env.API_ORIGIN ?? "http://localhost:8787" } },
}));
