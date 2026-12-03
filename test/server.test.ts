import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { io as connect, type ManagerOptions } from "socket.io-client";
import { afterAll, beforeAll, expect, test } from "vitest";
import { app } from "../src/server/app.ts";
import { createSocketServer } from "../src/server/networking/socketServer.ts";

const httpServer = createServer(app);
const io = createSocketServer(httpServer);
let base = "";

beforeAll(async () => {
  await new Promise<void>((r) => httpServer.listen(0, r));
  base = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => io.close(() => r())));

test("GET /health returns status ok", async () => {
  const res = await fetch(`${base}/health`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: "ok" });
});

test("GET / serves the built interface and its assets", async () => {
  const res = await fetch(`${base}/`);
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).toContain('class="screen"');

  const refs = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map(
    (m) => m[1]!,
  );
  expect(refs).toContain("/assets/fonts/Silkscreen-Regular.ttf");
  expect(refs.some((r) => r.endsWith(".js"))).toBe(true);
  for (const ref of refs)
    expect((await fetch(base + ref)).status, ref).toBe(200);
});

test("unknown routes stay 404", async () => {
  expect((await fetch(`${base}/nope`)).status).toBe(404);
  expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404);
});

test.each<[string, Partial<ManagerOptions>]>([
  ["default options", {}],
  ["websocket only", { transports: ["websocket"] }],
])("Socket.IO client connects with %s", async (_, opts) => {
  const socket = connect(base, { ...opts, reconnection: false });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.on("connect", resolve);
      socket.on("connect_error", reject);
    });
    expect(socket.connected).toBe(true);
  } finally {
    socket.disconnect();
  }
});
