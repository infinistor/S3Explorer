import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import wails from "@wailsio/runtime/plugins/vite";

// https://vitejs.dev/config/
export default defineConfig({
  server: {
    host: "127.0.0.1",
    port: Number(process.env.WAILS_VITE_PORT) || 9245,
    strictPort: true,
  },
  plugins: [react(), wails("./bindings")],
  build: {
    // 데스크톱 앱이라 번들 크기 경고 기준을 높인다 (네트워크로 내려받지 않음)
    chunkSizeWarningLimit: 2000,
  },
});
