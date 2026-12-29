import { randomInt, randomUUID } from "node:crypto";
import type { Server as HttpServer } from "node:http";
import { Server, type Socket } from "socket.io";
import {
  createGame,
  pointsPlayed,
  rules,
  update,
  winner,
  type Game,
} from "../game/pong.ts";
import type { GameState, LobbyState } from "./lobbyState.ts";

const TICK_MS = 1000 / 60;
const MAX_TICK_MS = 100;
const TOO_MANY_CODES = "Invalid code. Please try again in 1 minute.";

const randomCode = () => String(randomInt(1_000_000)).padStart(6, "0");

type Player = {
  id: string;
  token: string;
  ready: boolean;
  deadline: number | null;
  timer?: NodeJS.Timeout;
};
type Lobby = {
  code: string;
  players: Player[];
  starting: boolean;
  rematch: boolean;
  game?: Game;
  timer?: NodeJS.Timeout;
};

const everyoneReady = ({ players }: Lobby) => players.every((p) => p.ready);

function playerAddress({ handshake }: Socket) {
  const renderHeader =
    process.env.RENDER && handshake.headers["cf-connecting-ip"];
  return String(renderHeader || handshake.address);
}

export function createSocketServer(
  httpServer: HttpServer,
  reconnectMs = 15_000,
  introMs = 4500,
  maxWrongCodes = 3,
  wrongCodesMs = 60_000,
) {
  const io = new Server(httpServer, { pingInterval: 2000, pingTimeout: 3000 });
  const lobbies = new Map<string, Lobby>();
  const sessions = new Map<string, { lobby: Lobby; player: Player }>();
  const wrongCodes = new Map<
    string,
    { count: number; timer?: NodeJS.Timeout }
  >();

  function addWrongCode(address: string) {
    const wrong = wrongCodes.get(address) ?? { count: 0 };
    wrong.count++;
    clearTimeout(wrong.timer);
    wrong.timer = setTimeout(
      () => wrongCodes.delete(address),
      wrongCodesMs,
    ).unref();
    wrongCodes.set(address, wrong);
  }

  const isBlocked = (address: string) =>
    (wrongCodes.get(address)?.count ?? 0) >= maxWrongCodes;

  function findLobby(code: unknown) {
    if (typeof code === "string" && /^\d{6}$/.test(code))
      return lobbies.get(code);
  }

  function broadcast({ code, players, starting, rematch }: Lobby) {
    const state: LobbyState = {
      code,
      players: players.map(({ id, ready, deadline }) => ({
        id,
        ready,
        reconnectMs: deadline && Math.max(0, deadline - Date.now()),
      })),
      starting,
      rematch,
    };
    io.to(code).emit("lobby", state);
  }

  function stopMatch(lobby: Lobby) {
    clearTimeout(lobby.timer);
    lobby.game = undefined;
    lobby.starting = false;
    lobby.rematch = false;
  }

  function resetLobby(lobby: Lobby) {
    for (const p of lobby.players) p.ready = false;
    stopMatch(lobby);
  }

  function endMatch(lobby: Lobby) {
    resetLobby(lobby);
    lobby.rematch = true;
    broadcast(lobby);
  }

  function startMatch(lobby: Lobby) {
    const game = (lobby.game = createGame());
    lobby.rematch = false;
    let last = performance.now();
    lobby.timer = setInterval(() => {
      const time = performance.now();
      const dt = Math.min(time - last, MAX_TICK_MS) / 1000;
      last = time;
      if (lobby.players.some((p) => p.deadline !== null))
        game.wait = rules.serveWait;
      update(game, dt);

      const state: GameState = { ...game, time };
      if (winner(game) < 0) {
        io.to(lobby.code).volatile.emit("game", state);
        return;
      }
      io.to(lobby.code).emit("game", state);
      endMatch(lobby);
    }, TICK_MS).unref();
  }

  function release({ code }: Lobby, player: Player, reason: string) {
    clearTimeout(player.timer);
    sessions.delete(player.token);
    const socket = io.sockets.sockets.get(player.id);
    if (!socket) return;
    void socket.leave(code);
    socket.emit("lobby:closed", reason);
  }

  function declineRematch(lobby: Lobby, decliner: Player) {
    stopMatch(lobby);
    lobbies.delete(lobby.code);
    for (const p of lobby.players) {
      const reason =
        p === decliner ? "" : "Your opponent declined the rematch.";
      release(lobby, p, reason);
    }
  }

  function removePlayer(
    lobby: Lobby,
    player: Player,
    reason: string,
    hostReason = "The host left.",
  ) {
    const wasHost = lobby.players[0] === player;
    const wasPlaying = !!lobby.game;
    stopMatch(lobby);
    lobby.players = lobby.players.filter((p) => p !== player);
    release(lobby, player, reason);
    const [host] = lobby.players;
    if (!host) {
      lobbies.delete(lobby.code);
      return;
    }
    if (wasHost || wasPlaying) resetLobby(lobby);
    broadcast(lobby);
    if (wasHost)
      io.to(host.id).emit(
        "lobby:notice",
        `${hostReason} You are now the host.`,
      );
    else if (wasPlaying)
      io.to(host.id).emit("lobby:notice", "Player 2 left the match.");
  }

  function awaitReconnect(lobby: Lobby, player: Player) {
    player.deadline = Date.now() + reconnectMs;
    player.timer = setTimeout(
      () => removePlayer(lobby, player, "", "The host did not reconnect."),
      reconnectMs,
    ).unref();
    if (!lobby.game) resetLobby(lobby);
    broadcast(lobby);
  }

  io.on("connection", (socket) => {
    console.log(`Socket connected: ${socket.id}`);

    const address = playerAddress(socket);
    const session = () => sessions.get(socket.data.token);
    const hostedLobby = () => {
      const s = session();
      return s && s.lobby.players[0] === s.player ? s.lobby : undefined;
    };

    function enter(lobby: Lobby) {
      const token = randomUUID();
      const player: Player = {
        id: socket.id,
        token,
        ready: false,
        deadline: null,
      };
      lobby.players.push(player);
      sessions.set(token, { lobby, player });
      socket.data.token = token;
      void socket.join(lobby.code);
      socket.emit("lobby:session", token);
      broadcast(lobby);
    }

    function resume(token: unknown) {
      const found = sessions.get(token as string);
      if (!found) {
        socket.emit("lobby:closed", "Your place in the room has expired");
        return;
      }
      const { lobby, player } = found;
      const old = io.sockets.sockets.get(player.id);
      if (old) {
        old.data.token = undefined;
        void old.leave(lobby.code);
        old.emit("lobby:closed", "This game was opened in another tab");
      }
      clearTimeout(player.timer);
      player.deadline = null;
      player.id = socket.id;
      socket.data.token = player.token;
      void socket.join(lobby.code);
      if (lobby.game) lobby.game.wait = rules.serveWait;
      else resetLobby(lobby);
      broadcast(lobby);
    }

    function leave() {
      const s = session();
      if (!s) return;
      removePlayer(s.lobby, s.player, "");
      io.to(s.lobby.code).emit("lobby:left");
    }

    if (socket.handshake.auth.token) resume(socket.handshake.auth.token);

    socket.on("lobby:create", (ack: unknown) => {
      if (typeof ack !== "function") return;
      if (session()) return ack("You are already in a lobby");
      let code = randomCode();
      while (lobbies.has(code)) code = randomCode();
      const lobby: Lobby = {
        code,
        players: [],
        starting: false,
        rematch: false,
      };
      lobbies.set(code, lobby);
      enter(lobby);
      ack(null);
    });

    socket.on("lobby:join", (code: unknown, ack: unknown) => {
      if (typeof ack !== "function") return;
      if (session()) return ack("You are already in a lobby");
      const lobby = findLobby(code);
      if (!lobby && !isBlocked(address)) addWrongCode(address);
      if (isBlocked(address)) {
        socket.emit("lobby:closed", TOO_MANY_CODES);
        return ack(TOO_MANY_CODES);
      }
      if (!lobby) return ack("Wrong password");
      if (lobby.players.length > 1) return ack("Lobby is full");
      enter(lobby);
      ack(null);
    });

    socket.on("lobby:ready", () => {
      const s = session();
      if (!s || s.lobby.starting) return;
      s.player.ready = !s.player.ready;
      broadcast(s.lobby);
    });

    socket.on("lobby:kick", () => {
      const lobby = hostedLobby();
      const guest = lobby?.players[1];
      if (lobby && guest)
        removePlayer(lobby, guest, "You have been kicked from the room.");
    });

    socket.on("lobby:start", () => {
      const lobby = hostedLobby();
      if (lobby?.players.length !== 2 || !everyoneReady(lobby)) return;
      if (lobby.starting) return;
      lobby.starting = true;
      lobby.timer = setTimeout(() => startMatch(lobby), introMs).unref();
      broadcast(lobby);
    });

    socket.on("game:move", (target: unknown, sentAtPoint: unknown) => {
      const s = session();
      if (!s?.lobby.game || typeof target !== "number") return;
      if (!Number.isFinite(target)) return;
      const { game, players } = s.lobby;
      const isFromEarlierPoint = sentAtPoint !== pointsPlayed(game);
      if (isFromEarlierPoint) return;
      game.paddles[players.indexOf(s.player)]!.target = target;
    });

    socket.on("game:rematch", (yes: unknown) => {
      const s = session();
      if (!s?.lobby.rematch || typeof yes !== "boolean") return;
      const { lobby, player } = s;
      if (!yes) return declineRematch(lobby, player);
      player.ready = true;
      if (everyoneReady(lobby)) {
        lobby.starting = true;
        startMatch(lobby);
      }
      broadcast(lobby);
    });

    socket.on("game:ping", (ack: unknown) => {
      if (typeof ack === "function") ack();
    });

    socket.on("lobby:leave", leave);

    socket.on("disconnect", (reason) => {
      const s = session();
      if (reason === "client namespace disconnect") leave();
      else if (s) awaitReconnect(s.lobby, s.player);
      console.log(`Socket disconnected: ${socket.id} (${reason})`);
    });
  });

  return io;
}
