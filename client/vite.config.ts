import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Dev: the client runs on :5199 and talks to the server on :3019 (proxied).
export default defineConfig({
  // Relative asset URLs, so the built page works at the root and under a prefix (/houseitems/;
  // the server injects <base href="/houseitems/">).
  base: "./",
  plugins: [react()],
  server: {
    host: true,
    port: 5199,
    proxy: {
      "/api": "http://localhost:3019",
      "/__bargames": "http://localhost:3019",
    },
  },
});
