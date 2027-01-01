import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import desktopConfig from "./desktop/tauri.conf.json";
import { browserCore } from "./dev/vite-core";

const previewHeaders = { "Content-Security-Policy": desktopConfig.app.security.csp };

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), browserCore(previewHeaders)],
  preview: { headers: previewHeaders },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./app"),
    },
  },
});
