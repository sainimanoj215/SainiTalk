import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Every build gets its own id. The app compares it with /version.json to pick up updates by itself.
const build = new Date().toISOString();

export default defineConfig({
  define: { __BUILD__: JSON.stringify(build) },
  plugins: [
    react(),
    {
      name: "version-file",
      apply: "build",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ build }) });
      },
    },
  ],
  build: { target: "es2022", chunkSizeWarningLimit: 900 },
});
