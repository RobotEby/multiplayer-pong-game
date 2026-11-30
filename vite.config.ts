import { defineConfig } from "vite";

const backend = `http://localhost:${process.env.PORT ?? 3000}`;

export default defineConfig({
  build: { outDir: "dist/client" },
  server: {
    proxy: {
      "/health": backend,
      "/socket.io": { target: backend, ws: true },
    },
  },
});
