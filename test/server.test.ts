import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { io as connect, type ManagerOptions } from "socket.io-client";
import { afterAll, beforeAll, expect, onTestFinished, test, vi } from "vitest";
import { app } from "../src/server/app.ts";
import type { LobbyState } from "../src/server/networking/lobbyState.ts";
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

async function player() {
  const socket = connect(base, { forceNew: true, reconnection: false });
  const seen: { lobby?: LobbyState; closed?: string } = {};
  socket.on("lobby", (state: LobbyState) => (seen.lobby = state));
  socket.on("lobby:closed", (reason: string) => (seen.closed = reason));
  onTestFinished(() => void socket.disconnect());
  await new Promise<void>((r) => socket.on("connect", r));
  const sync = () => socket.emitWithAck("lobby:join", null);
  const ready = () => seen.lobby?.players.map((p) => p.ready);
  return { socket, seen, sync, ready };
}

async function fullLobby() {
  const host = await player();
  const guest = await player();
  expect(await host.socket.emitWithAck("lobby:create")).toBeNull();
  const code = host.seen.lobby!.code;
  expect(await guest.socket.emitWithAck("lobby:join", ` ${code} `)).toBeNull();
  await vi.waitFor(() => expect(host.ready()).toEqual([false, false]));
  return { host, guest, code };
}

test("start needs the host and both players ready", async () => {
  const { host, guest } = await fullLobby();
  expect(host.seen.lobby!.players[0]!.id).toBe(host.socket.id);

  host.socket.emit("lobby:ready");
  host.socket.emit("lobby:start");
  await vi.waitFor(() => expect(guest.ready()).toEqual([true, false]));
  guest.socket.emit("lobby:ready");
  guest.socket.emit("lobby:start");
  guest.socket.emit("lobby:kick");
  await guest.sync();
  await vi.waitFor(() => expect(host.ready()).toEqual([true, true]));
  expect(host.seen.lobby!.starting).toBe(false);

  guest.socket.emit("lobby:ready");
  await vi.waitFor(() => expect(host.ready()).toEqual([true, false]));
  guest.socket.emit("lobby:ready");
  await vi.waitFor(() => expect(host.ready()).toEqual([true, true]));

  host.socket.emit("lobby:start");
  await vi.waitFor(() => expect(guest.seen.lobby!.starting).toBe(true));
});

test("a third player is refused until the guest is kicked", async () => {
  const { host, guest, code } = await fullLobby();
  const third = await player();
  expect(await third.socket.emitWithAck("lobby:join", code)).toBe(
    "Lobby is full",
  );
  host.socket.emit("lobby:kick");
  await vi.waitFor(() =>
    expect(guest.seen.closed).toBe("You were removed by the host"),
  );
  expect(await third.socket.emitWithAck("lobby:join", code)).toBeNull();
});

test("a disconnecting guest frees the slot, a leaving host closes the lobby", async () => {
  const { host, guest, code } = await fullLobby();
  guest.socket.disconnect();
  await vi.waitFor(() => expect(host.ready()).toEqual([false]));

  const next = await player();
  expect(await next.socket.emitWithAck("lobby:join", code)).toBeNull();
  host.socket.emit("lobby:leave");
  await vi.waitFor(() => expect(next.seen.closed).toBe("The host left"));
  await vi.waitFor(() => expect(host.seen.closed).toBe(""));
  expect(await next.socket.emitWithAck("lobby:join", code)).toBe(
    "Lobby not found",
  );

  expect(await host.socket.emitWithAck("lobby:create")).toBeNull();
  expect(host.seen.lobby!.code).toMatch(/^\d{6}$/);
  expect(host.seen.lobby!.code).not.toBe(code);
});

test("malformed lobby messages do not crash the server", async () => {
  const { socket } = await player();
  socket.emit("lobby:create");
  socket.emit("lobby:create", { not: "a function" });
  socket.emit("lobby:join");
  socket.emit("lobby:join", "048213", 1);
  for (const code of [null, 5, {}, "__proto__"])
    expect(await socket.emitWithAck("lobby:join", code)).toBe(
      "Lobby not found",
    );
});
