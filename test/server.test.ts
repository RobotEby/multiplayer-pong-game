import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { io as connect, type ManagerOptions } from "socket.io-client";
import {
  afterAll,
  beforeAll,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { app } from "../src/server/app.ts";
import { rules } from "../src/server/game/pong.ts";
import type {
  GameState,
  LobbyState,
} from "../src/server/networking/lobbyState.ts";
import { createSocketServer } from "../src/server/networking/socketServer.ts";

const httpServer = createServer(app);
const RECONNECT_MS = 400;
const INTRO_MS = 300;
const io = createSocketServer(httpServer, RECONNECT_MS, INTRO_MS, Infinity);
let base = "";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function listen(server: Server) {
  await new Promise<void>((r) => server.listen(0, r));
  return `http://localhost:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  base = await listen(httpServer);
});
beforeEach(() => {
  Object.assign(rules, { serveWait: 0.2, winScore: 10 });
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

async function player(
  token?: string,
  url = base,
  extraHeaders?: Record<string, string>,
) {
  const socket = connect(url, {
    extraHeaders,
    forceNew: true,
    reconnection: false,
    auth: { token },
  });
  const seen: {
    lobby?: LobbyState;
    game?: GameState;
    closed?: string;
    token?: string;
    left?: boolean;
    notice?: string;
  } = {};
  socket.on("lobby:session", (t: string) => (seen.token = t));
  socket.on("lobby:left", () => (seen.left = true));
  socket.on("lobby:notice", (text: string) => (seen.notice = text));
  socket.on("lobby", (state: LobbyState) => (seen.lobby = state));
  socket.on("game", (state: GameState) => (seen.game = state));
  socket.on("lobby:closed", (reason: string) => (seen.closed = reason));
  onTestFinished(() => void socket.disconnect());
  await new Promise<void>((r) => socket.on("connect", r));
  const create = () => socket.emitWithAck("lobby:create");
  const join = (code: unknown) => socket.emitWithAck("lobby:join", code);
  const sync = () => join(null);
  const ready = () => seen.lobby?.players.map((p) => p.ready);
  const missing = () => seen.lobby?.players.map((p) => p.reconnectMs !== null);
  const drop = () => socket.io.engine.close();
  return { socket, seen, create, join, sync, ready, missing, drop };
}

async function openRoom(url = base) {
  const host = await player(undefined, url);
  expect(await host.create()).toBeNull();
  return { host, code: host.seen.lobby!.code };
}

async function fullLobby() {
  const { host, code } = await openRoom();
  const guest = await player();
  expect(await guest.join(code)).toBeNull();
  await vi.waitFor(() => expect(host.ready()).toEqual([false, false]));
  return { host, guest, code };
}

type Room = Awaited<ReturnType<typeof fullLobby>>;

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
    expect(await third.join(bad)).toBe("Wrong password");
  expect(await third.join(code)).toBe("Lobby is full");
  host.socket.emit("lobby:kick");
  await vi.waitFor(() =>
    expect(guest.seen.closed).toBe("You have been kicked from the room."),
  );
  expect(await third.join(code)).toBeNull();
});

const TOO_MANY = "Invalid code. Please try again in 1 minute.";
const WRONG_CODES_MS = 300;

async function limited() {
  const server = createServer();
  const limitedIo = createSocketServer(
    server,
    RECONNECT_MS,
    INTRO_MS,
    3,
    WRONG_CODES_MS,
  );
  onTestFinished(() => new Promise<void>((r) => limitedIo.close(() => r())));
  const url = await listen(server);
  const enter = (ip?: string) =>
    player(undefined, url, ip ? { "cf-connecting-ip": ip } : undefined);
  const { code } = await openRoom(url);
  const wrong = code === "000000" ? "000001" : "000000";
  return { enter, code, wrong };
}

test("three wrong codes block joining for a while, also on a new connection", async () => {
  const { enter, code, wrong } = await limited();
  const guest = await enter();
  expect(await guest.join(wrong)).toBe("Wrong password");
  expect(await guest.join(wrong)).toBe("Wrong password");
  expect(guest.seen.closed).toBeUndefined();
  expect(await guest.join(wrong)).toBe(TOO_MANY);
  expect(guest.seen.closed).toBe(TOO_MANY);

  const again = await enter();
  expect(await again.join(code)).toBe(TOO_MANY);
  expect(again.seen.closed).toBe(TOO_MANY);
  expect(await again.create()).toBeNull();

  await sleep(WRONG_CODES_MS + 50);
  expect(await guest.join(code)).toBeNull();
});

test.each<[string, string, string | null]>([
  ["counts each player apart on Render", "true", null],
  ["ignores a faked address elsewhere", "", TOO_MANY],
])("the wrong code limit %s", async (_, render, answer) => {
  vi.stubEnv("RENDER", render);
  onTestFinished(() => void vi.unstubAllEnvs());
  const { enter, code, wrong } = await limited();
  const [one, two] = [await enter("203.0.113.1"), await enter("203.0.113.2")];
  for (let i = 0; i < 3; i++) await one.join(wrong);
  expect(one.seen.closed).toBe(TOO_MANY);
  expect(await two.join(code)).toBe(answer);
});

test("a guest who leaves frees the slot", async () => {
  const { host, guest, code } = await fullLobby();
  guest.socket.disconnect();
  await vi.waitFor(() => expect(host.seen.left).toBe(true));
  expect(host.ready()).toEqual([false]);
  expect(host.seen.notice).toBeUndefined();

  const next = await player();
  expect(await next.join(code)).toBeNull();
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

  expect(await host.join(code)).toBeNull();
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
  expect(await host.join(code)).toBe("Wrong password");
});

test("malformed lobby messages do not crash the server", async () => {
  const { socket, join } = await player();
  socket.emit("lobby:create");
  socket.emit("lobby:create", { not: "a function" });
  socket.emit("lobby:join");
  socket.emit("lobby:join", "048213", 1);
  for (const code of [null, 5, {}, "__proto__"])
    expect(await join(code)).toBe("Wrong password");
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

    await sleep(RECONNECT_MS + 100);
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
  expect(await late.join(code)).toBeNull();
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
  await sleep(RECONNECT_MS + 100);
  expect(await host.join(code)).toBe("Wrong password");
});

test("a room stays open while its host is connected, however idle", async () => {
  const { host, code } = await openRoom();
  await sleep(RECONNECT_MS * 2);
  expect(host.seen.closed).toBeUndefined();
  const guest = await player();
  expect(await guest.join(code)).toBeNull();
});

test("a host alone in the room loses it by not reconnecting in time", async () => {
  const { host, code } = await openRoom();
  host.drop();
  await sleep(RECONNECT_MS + 100);
  const guest = await player();
  expect(await guest.join(code)).toBe("Wrong password");
});

test("only a guest who chose to leave is announced to the host", async () => {
  const { host, guest, code } = await fullLobby();
  host.socket.emit("lobby:kick");
  await vi.waitFor(() => expect(guest.seen.closed).toBeDefined());
  await host.sync();
  expect(host.seen.left).toBeUndefined();

  expect(await guest.join(code)).toBeNull();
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

async function bothReady({ host, guest }: Room) {
  host.socket.emit("lobby:ready");
  guest.socket.emit("lobby:ready");
  await vi.waitFor(() => expect(host.ready()).toEqual([true, true]));
}

async function match() {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  onTestFinished(() => void vi.restoreAllMocks());
  const players = await fullLobby();
  const { host, guest } = players;
  await bothReady(players);
  host.socket.emit("lobby:start");
  host.socket.emit("lobby:start");
  await vi.waitFor(() => expect(guest.seen.game).toBeDefined());
  await vi.waitFor(() => expect(host.seen.game).toBeDefined());
  return players;
}

async function expectNoMoreGames({ seen }: { seen: { game?: GameState } }) {
  seen.game = undefined;
  await sleep(100);
  expect(seen.game).toBeUndefined();
}

test("players move only their own paddle, and bad input is ignored", async () => {
  const { host, guest } = await match();
  const targets = () => host.seen.game!.paddles.map((p) => p.target);
  guest.socket.emit("game:move", 100, 0);
  await vi.waitFor(() => expect(targets()).toEqual([400, 100]));
  host.socket.emit("game:move", 700, 0);
  await vi.waitFor(() => expect(targets()).toEqual([700, 100]));

  const outsider = await player();
  outsider.socket.emit("game:move", 5, 0);
  for (const bad of [undefined, null, "5", NaN, Infinity, {}, [5]])
    guest.socket.emit("game:move", bad, 0);
  guest.socket.emit("game:ping");
  guest.socket.emit("game:ping", "not a function");
  await outsider.socket.emitWithAck("game:ping");
  await guest.socket.emitWithAck("game:ping");
  const { time } = host.seen.game!;
  await vi.waitFor(() => expect(host.seen.game!.time).toBeGreaterThan(time));
  expect(targets()).toEqual([700, 100]);
  expect(host.seen.game!.paddles[1].y).toBeLessThan(400);
});

test("a move sent before a goal does not move the paddle after it", async () => {
  const { host, guest } = await match();
  const target = () => host.seen.game!.paddles[1].target;
  guest.socket.emit("game:move", 0, 0);
  await vi.waitFor(
    () => expect(host.seen.game!.scores).toEqual([1, 0]),
    3000,
  );
  for (const stale of [0, undefined, "1"])
    guest.socket.emit("game:move", 0, stale);
  await guest.socket.emitWithAck("game:ping");
  await sleep(50);
  expect(target()).toBe(400);
  guest.socket.emit("game:move", 90, 1);
  await vi.waitFor(() => expect(target()).toBe(90));
});

test("a win reaches both players, asks for a rematch and allows it", async () => {
  rules.winScore = 1;
  const { host, guest } = await match();
  guest.socket.emit("game:move", 0, 0);
  await vi.waitFor(() => expect(guest.seen.lobby!.starting).toBe(false), 3000);
  await host.sync();
  for (const { seen, ready } of [host, guest]) {
    expect(seen.game!.scores).toEqual([1, 0]);
    expect(seen.lobby!.starting).toBe(false);
    expect(ready()).toEqual([false, false]);
    expect(seen.lobby!.rematch).toBe(true);
  }
  await expectNoMoreGames(host);

  host.socket.emit("game:rematch", true);
  guest.socket.emit("game:rematch", true);
  await vi.waitFor(() => expect(host.seen.game?.scores).toEqual([0, 0]));
});

test("a drop holds the ball until the player returns and the countdown ends", async () => {
  const { host, guest } = await match();
  await vi.waitFor(() => expect(host.seen.game!.ball.x).toBeGreaterThan(600));
  guest.drop();
  await vi.waitFor(() => expect(host.missing()).toEqual([false, true]));
  expect(host.seen.lobby!.starting).toBe(true);
  await vi.waitFor(() => expect(host.seen.game!.wait).toBeGreaterThan(0));
  const { ball } = host.seen.game!;
  await sleep(100);
  expect(host.seen.game!.ball).toEqual(ball);

  const back = await player(guest.seen.token);
  await vi.waitFor(() => expect(back.seen.game).toBeDefined());
  expect(back.seen.lobby!.starting).toBe(true);
  expect(back.seen.game!.ball).toEqual(ball);
  await vi.waitFor(() =>
    expect(back.seen.game!.ball.x).toBeGreaterThan(ball.x),
  );
  back.socket.emit("game:move", 90, 0);
  await vi.waitFor(() => expect(host.seen.game!.paddles[1].target).toBe(90));
});

test("a page refreshed before its drop is seen also gets the countdown", async () => {
  const { host, guest } = await match();
  await vi.waitFor(() => expect(host.seen.game!.wait).toBe(0));
  const back = await player(guest.seen.token);
  await vi.waitFor(() => expect(back.seen.game!.wait).toBeGreaterThan(0));
  expect(back.seen.lobby!.starting).toBe(true);
});

test.each<[string, (room: Room) => void]>([
  ["leaves", ({ guest }) => guest.socket.emit("lobby:leave")],
  ["is kicked", ({ host }) => host.socket.emit("lobby:kick")],
  ["never reconnects", ({ guest }) => guest.drop()],
])("the match stops when the guest %s", async (_, end) => {
  const players = await match();
  const { host } = players;
  end(players);
  await vi.waitFor(() =>
    expect(host.seen.notice).toBe("Player 2 left the match."),
  );
  expect(host.ready()).toEqual([false]);
  expect(host.seen.lobby!.starting).toBe(false);
  await expectNoMoreGames(host);
});

test("a host who leaves ends the match and hands over the room", async () => {
  const { host, guest } = await match();
  host.socket.emit("lobby:leave");
  await vi.waitFor(() =>
    expect(guest.seen.notice).toBe("The host left. You are now the host."),
  );
  expect(guest.ready()).toEqual([false]);
  await expectNoMoreGames(guest);
});

test("a guest who leaves during the intro cancels the match", async () => {
  const room = await fullLobby();
  const { host, guest } = room;
  await bothReady(room);
  host.socket.emit("lobby:start");
  guest.socket.emit("lobby:leave");
  await vi.waitFor(() => expect(host.seen.left).toBe(true));
  await sleep(INTRO_MS + 100);
  expect(host.seen.game).toBeUndefined();
  expect(host.seen.lobby!.starting).toBe(false);
  expect(host.seen.notice).toBeUndefined();
});

async function finished() {
  rules.winScore = 1;
  const players = await match();
  const { host, guest } = players;
  guest.socket.emit("game:move", 0, 0);
  for (const { seen } of [host, guest])
    await vi.waitFor(() => expect(seen.lobby!.rematch).toBe(true), 3000);
  return players;
}

test("a rematch starts when both say yes", async () => {
  const { host, guest } = await finished();
  host.seen.game = undefined;
  for (const bad of [undefined, null, 1, "yes"])
    guest.socket.emit("game:rematch", bad);
  host.socket.emit("game:rematch", true);
  host.socket.emit("game:rematch", true);
  await vi.waitFor(() => expect(guest.ready()).toEqual([true, false]));
  await guest.sync();
  expect(guest.seen.lobby!.starting).toBe(false);
  expect(host.seen.game).toBeUndefined();

  guest.socket.emit("game:rematch", true);
  await vi.waitFor(() => expect(host.seen.game?.scores).toEqual([0, 0]));
  expect(host.seen.lobby).toMatchObject({ starting: true, rematch: false });
  guest.socket.emit("game:rematch", false);
  await guest.sync();
  await host.sync();
  expect(host.seen.lobby!.starting).toBe(true);
});

test.each<[string, (room: Room) => void]>([
  ["leaves", ({ guest }) => guest.socket.emit("lobby:leave")],
  ["drops", ({ guest }) => guest.drop()],
])("the rematch question ends when the other player %s", async (_, end) => {
  const players = await finished();
  const { host } = players;
  host.socket.emit("game:rematch", true);
  await vi.waitFor(() => expect(host.ready()).toEqual([true, false]));
  end(players);
  await vi.waitFor(() => expect(host.seen.lobby!.rematch).toBe(false));
  expect(host.seen.lobby!.starting).toBe(false);
});

test.each(["host", "guest"] as const)(
  "the room closes for both when the %s declines the rematch",
  async (role) => {
    const { host, guest, code } = await finished();
    const [no, yes] = role === "host" ? [host, guest] : [guest, host];
    yes.socket.emit("game:rematch", true);
    await vi.waitFor(() => expect(no.ready()).toContain(true));
    no.socket.emit("game:rematch", false);
    await vi.waitFor(() =>
      expect(yes.seen.closed).toBe("Your opponent declined the rematch."),
    );
    await vi.waitFor(() => expect(no.seen.closed).toBe(""));
    expect(await yes.join(code)).toBe("Wrong password");

    expect(await no.create()).toBeNull();
    const next = no.seen.lobby!.code;
    expect(await yes.join(next)).toBeNull();
    await vi.waitFor(() => expect(no.ready()).toEqual([false, false]));
  },
);
