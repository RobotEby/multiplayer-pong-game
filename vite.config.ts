import { defineConfig } from "vitest/config";

const backend = `http://localhost:${process.env.PORT ?? 3000}`;

export default defineConfig({
  build: { outDir: "dist/client" },
  server: {
    proxy: {
      "/health": backend,
      "/socket.io": { target: backend, ws: true },
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "client",
          environment: "jsdom",
          include: ["test/{client,main}.test.ts"],
        },
      },
      {
        extends: true,
        test: { name: "server", include: ["test/{server,pong}.test.ts"] },
      },
    ],
  },
});
