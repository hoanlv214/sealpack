import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  envDir: "..",
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    port: 5175,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4100",
        changeOrigin: true,
      },
    },
  },
  build: {
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("@reown") || id.includes("@walletconnect")) return "vendor_reown";
          if (id.includes("viem") || id.includes("wagmi") || id.includes("@tanstack")) return "vendor_web3";
          if (id.includes("lucide-react")) return "vendor_icons";
          if (id.includes("react-dom") || id.includes("/react/")) return "vendor_react";
          return undefined;
        },
      },
    },
  },
});
