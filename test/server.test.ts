import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { io as connect, type ManagerOptions } from "socket.io-client";
import { afterAll, beforeAll, expect, onTestFinished, test, vi } from "vitest";
import { app } from "../src/server/app.ts";
import type { LobbyState } from "../src/server/networking/lobbyState.ts";
import { createSocketServer } from "../src/server/networking/socketServer.ts";

const httpServer = createServer(app);
const RECONNECT_MS = 400;
const io = createSocketServer(httpServer, RECONNECT_MS);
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

async function player(token?: string) {
  const socket = connect(base, {
    forceNew: true,
    reconnection: false,
    auth: { token },
  });
  const seen: {
    lobby?: LobbyState;
    closed?: string;
    token?: string;
    left?: boolean;
    notice?: string;
  } = {};
  socket.on("lobby:session", (t: string) => (seen.token = t));
  socket.on("lobby:left", () => (seen.left = true));
  socket.on("lobby:notice", (text: string) => (seen.notice = text));
  socket.on("lobby", (state: LobbyState) => (seen.lobby = state));
  socket.on("lobby:closed", (reason: string) => (seen.closed = reason));
  onTestFinished(() => void socket.disconnect());
  await new Promise<void>((r) => socket.on("connect", r));
  const sync = () => socket.emitWithAck("lobby:join", null);
  const ready = () => seen.lobby?.players.map((p) => p.ready);
  const missing = () => seen.lobby?.players.map((p) => p.reconnectMs !== null);
  const drop = () => socket.io.engine.close();
  return { socket, seen, sync, ready, missing, drop };
}

async function fullLobby() {
  const host = await player();
  const guest = await player();
  expect(await host.socket.emitWithAck("lobby:create")).toBeNull();
  const code = host.seen.lobby!.code;
  expect(await guest.socket.emitWithAck("lobby:join", code)).toBeNull();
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
  for (const bad of [` ${code} `, `${code}\n`, `${code}0`, `${code}a`])
    expect(await third.socket.emitWithAck("lobby:join", bad)).toBe(
      "Wrong password",
    );
  expect(await third.socket.emitWithAck("lobby:join", code)).toBe(
    "Lobby is full",
  );
  host.socket.emit("lobby:kick");
  await vi.waitFor(() =>
    expect(guest.seen.closed).toBe("You have been kicked from the room."),
  );
  expect(await third.socket.emitWithAck("lobby:join", code)).toBeNull();
});

test("a guest who leaves frees the slot", async () => {
  const { host, guest, code } = await fullLobby();
  guest.socket.disconnect();
  await vi.waitFor(() => expect(host.seen.left).toBe(true));
  expect(host.ready()).toEqual([false]);
  expect(host.seen.notice).toBeUndefined();

  const next = await player();
  expect(await next.socket.emitWithAck("lobby:join", code)).toBeNull();
});

test("a host who leaves hands the room to the guest", async () => {
  const { host, guest, code } = await fullLobby();
  guest.socket.emit("lobby:ready");
  await vi.waitFor(() => expect(host.ready()).toEqual([false, true]));
  host.socket.emit("lobby:leave");
  await vi.waitFor(() => expect(guest.seen.left).toBe(true));
  expect(guest.seen.notice).toBe("The host left. You are now the host.");
  expect(guest.ready()).toEqual([false]);
  expect(guest.seen.closed).toBeUndefined();
  expect(host.seen.closed).toBe("");
  expect(host.seen.left).toBeUndefined();

  expect(await host.socket.emitWithAck("lobby:join", code)).toBeNull();
  const ids = [guest.socket.id, host.socket.id];
  await vi.waitFor(() =>
    expect(guest.seen.lobby!.players.map((p) => p.id)).toEqual(ids),
  );
  host.socket.emit("lobby:kick");
  host.socket.emit("lobby:ready");
  guest.socket.emit("lobby:ready");
  await vi.waitFor(() => expect(guest.ready()).toEqual([true, true]));
  host.socket.emit("lobby:start");
  await host.sync();
  expect(guest.seen.lobby!.starting).toBe(false);
  guest.socket.emit("lobby:start");
  await vi.waitFor(() => expect(host.seen.lobby!.starting).toBe(true));
  guest.socket.emit("lobby:kick");
  await vi.waitFor(() =>
    expect(host.seen.closed).toBe("You have been kicked from the room."),
  );
});

test("an empty room is deleted", async () => {
  const { host, guest, code } = await fullLobby();
  host.socket.emit("lobby:leave");
  await vi.waitFor(() => expect(guest.ready()).toEqual([false]));
  guest.socket.emit("lobby:leave");
  await vi.waitFor(() => expect(guest.seen.closed).toBe(""));
  expect(await host.socket.emitWithAck("lobby:join", code)).toBe(
    "Wrong password",
  );
});

test("malformed lobby messages do not crash the server", async () => {
  const { socket } = await player();
  socket.emit("lobby:create");
  socket.emit("lobby:create", { not: "a function" });
  socket.emit("lobby:join");
  socket.emit("lobby:join", "048213", 1);
  for (const code of [null, 5, {}, "__proto__"])
    expect(await socket.emitWithAck("lobby:join", code)).toBe("Wrong password");
});

test.each(["host", "guest"] as const)(
  "a dropped %s returns to the same place, with nobody ready",
  async (role) => {
    const players = await fullLobby();
    const [gone, stays] =
      role === "host"
        ? [players.host, players.guest]
        : [players.guest, players.host];
    players.host.socket.emit("lobby:ready");
    players.guest.socket.emit("lobby:ready");
    await vi.waitFor(() => expect(stays.ready()).toEqual([true, true]));
    players.host.socket.emit("lobby:start");
    await vi.waitFor(() => expect(stays.seen.lobby!.starting).toBe(true));

    gone.drop();
    const isMissing = [role === "host", role === "guest"];
    await vi.waitFor(() => expect(stays.missing()).toEqual(isMissing));
    expect(stays.ready()).toEqual([false, false]);
    expect(stays.seen.lobby!.starting).toBe(false);

    const back = await player(gone.seen.token);
    await vi.waitFor(() => expect(stays.missing()).toEqual([false, false]));
    expect(back.seen.lobby).toEqual(stays.seen.lobby);
    expect(back.seen.lobby!.code).toBe(players.code);
    const index = role === "host" ? 0 : 1;
    expect(back.seen.lobby!.players[index]!.id).toBe(back.socket.id);

    await new Promise((r) => setTimeout(r, RECONNECT_MS + 100));
    expect(stays.seen.lobby!.players).toHaveLength(2);
    expect(stays.seen.closed).toBeUndefined();
  },
);

test("a guest who stays away frees the slot without a left event", async () => {
  const { host, guest } = await fullLobby();
  guest.drop();
  await vi.waitFor(() => expect(host.missing()).toEqual([false, true]));
  await vi.waitFor(() => expect(host.ready()).toEqual([false]));
  expect(host.seen.left).toBeUndefined();
  const late = await player(guest.seen.token);
  await vi.waitFor(() =>
    expect(late.seen.closed).toBe("Your place in the room has expired"),
  );
  expect(late.seen.lobby).toBeUndefined();
});

test("a host who stays away hands the room to the guest", async () => {
  const { host, guest, code } = await fullLobby();
  host.drop();
  await vi.waitFor(() =>
    expect(guest.seen.notice).toBe(
      "The host did not reconnect. You are now the host.",
    ),
  );
  expect(guest.seen.left).toBeUndefined();
  expect(guest.seen.lobby!.players.map((p) => p.id)).toEqual([guest.socket.id]);

  const late = await player(host.seen.token);
  await vi.waitFor(() =>
    expect(late.seen.closed).toBe("Your place in the room has expired"),
  );
  expect(await late.socket.emitWithAck("lobby:join", code)).toBeNull();
  await vi.waitFor(() =>
    expect(guest.seen.lobby!.players[1]!.id).toBe(late.socket.id),
  );
});

test("a missing guest inherits the room, which ends if nobody returns", async () => {
  const { host, guest, code } = await fullLobby();
  guest.drop();
  await vi.waitFor(() => expect(host.missing()).toEqual([false, true]));
  host.socket.emit("lobby:leave");
  await vi.waitFor(() => expect(host.seen.closed).toBe(""));
  const back = await player(guest.seen.token);
  await vi.waitFor(() =>
    expect(back.seen.lobby!.players.map((p) => p.id)).toEqual([back.socket.id]),
  );
  back.drop();
  await new Promise((r) => setTimeout(r, RECONNECT_MS + 100));
  expect(await host.socket.emitWithAck("lobby:join", code)).toBe(
    "Wrong password",
  );
});

test("only a guest who chose to leave is announced to the host", async () => {
  const { host, guest, code } = await fullLobby();
  host.socket.emit("lobby:kick");
  await vi.waitFor(() => expect(guest.seen.closed).toBeDefined());
  await host.sync();
  expect(host.seen.left).toBeUndefined();

  expect(await guest.socket.emitWithAck("lobby:join", code)).toBeNull();
  guest.socket.emit("lobby:leave");
  await vi.waitFor(() => expect(host.seen.left).toBe(true));
});

test("a host can remove a missing guest at once", async () => {
  const { host, guest } = await fullLobby();
  guest.drop();
  await vi.waitFor(() => expect(host.missing()).toEqual([false, true]));
  host.socket.emit("lobby:kick");
  await vi.waitFor(() => expect(host.ready()).toEqual([false]));
});

test("tokens stay private, and a second tab replaces the first", async () => {
  const { host, guest } = await fullLobby();
  expect(host.seen.token).not.toBe(guest.seen.token);
  for (const p of guest.seen.lobby!.players)
    expect(Object.keys(p).sort()).toEqual(["id", "ready", "reconnectMs"]);

  const tab = await player(guest.seen.token);
  await vi.waitFor(() =>
    expect(guest.seen.closed).toBe("This game was opened in another tab"),
  );
  guest.socket.disconnect();
  await tab.sync();
  await vi.waitFor(() =>
    expect(host.seen.lobby!.players[1]!.id).toBe(tab.socket.id),
  );
  expect(host.seen.lobby!.players).toHaveLength(2);
  expect(host.seen.left).toBeUndefined();
});
