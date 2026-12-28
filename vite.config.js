import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    target: "es2022",
    sourcemap: false,
  },
  // Optional HMR workflow: `npm run dev:web` on :5173 proxying /api to `wrangler dev` on :8787.
  server: {
    proxy: {
      "/api": "http://localhost:8787",
    },
  },
});
