import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `vite dev` serves the page alone and takes the public API from `wrangler dev` in apps/api. The Cloudflare
// plugin builds the Worker, which does the same through its service binding: `bun run preview` runs that one.
export default defineConfig(({ command }) => ({
  plugins: [react(), command === "build" && cloudflare()],
  server: { proxy: { "/v1/public/": process.env.API_ORIGIN ?? "http://localhost:8787" } },
}));
