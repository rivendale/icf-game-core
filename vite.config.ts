import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    lib: {
      entry: resolve(__dirname, "src/index.ts"),
      name: "ICFGameCore",
      formats: ["es"],
      fileName: "icf-game-core",
    },
    rollupOptions: {
      external: ["three", /^three\//],
    },
    sourcemap: true,
    emptyOutDir: true,
  },
});
