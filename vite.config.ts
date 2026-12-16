import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the API runs separately (npm run dev:api) and Vite proxies /api to it.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { "/api": `http://127.0.0.1:${process.env.EVABOARD_PORT ?? 7660}` },
  },
});
