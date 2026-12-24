import { randomInt, randomUUID } from "node:crypto";
import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import type { LobbyState } from "./lobbyState.ts";

const randomCode = () => String(randomInt(1_000_000)).padStart(6, "0");

type Player = {
  id: string;
  token: string;
  ready: boolean;
  deadline: number | null;
  timer?: NodeJS.Timeout;
};
type Lobby = { code: string; players: Player[]; starting: boolean };

export function createSocketServer(
  httpServer: HttpServer,
  reconnectMs = 15_000,
) {
  const io = new Server(httpServer, { pingInterval: 2000, pingTimeout: 3000 });
  const lobbies = new Map<string, Lobby>();
  const sessions = new Map<string, { lobby: Lobby; player: Player }>();

  function broadcast({ code, players, starting }: Lobby) {
    const state: LobbyState = {
      code,
      players: players.map(({ id, ready, deadline }) => ({
        id,
        ready,
        reconnectMs: deadline && Math.max(0, deadline - Date.now()),
      })),
      starting,
    };
    io.to(code).emit("lobby", state);
  }

  function resetReady(lobby: Lobby) {
    for (const p of lobby.players) p.ready = false;
    lobby.starting = false;
  }

  function release({ code }: Lobby, player: Player, reason: string) {
    clearTimeout(player.timer);
    sessions.delete(player.token);
    const socket = io.sockets.sockets.get(player.id);
    if (!socket) return;
    void socket.leave(code);
    socket.emit("lobby:closed", reason);
  }

  function removePlayer(
    lobby: Lobby,
    player: Player,
    reason: string,
    hostReason = "The host left.",
  ) {
    const wasHost = lobby.players[0] === player;
    lobby.players = lobby.players.filter((p) => p !== player);
    release(lobby, player, reason);
    const [host] = lobby.players;
    if (!host) {
      lobbies.delete(lobby.code);
      return;
    }
    lobby.starting = false;
    if (wasHost) resetReady(lobby);
    broadcast(lobby);
    if (wasHost)
      io.to(host.id).emit(
        "lobby:notice",
        `${hostReason} You are now the host.`,
      );
  }

  function awaitReconnect(lobby: Lobby, player: Player) {
    player.deadline = Date.now() + reconnectMs;
    player.timer = setTimeout(
      () => removePlayer(lobby, player, "", "The host did not reconnect."),
      reconnectMs,
    ).unref();
    resetReady(lobby);
    broadcast(lobby);
  }

  io.on("connection", (socket) => {
    console.log(`Socket connected: ${socket.id}`);

    const session = () => sessions.get(socket.data.token);
    const hostedLobby = () => {
      const s = session();
      return s && s.lobby.players[0] === s.player ? s.lobby : undefined;
    };

    function enter(lobby: Lobby) {
      const token = randomUUID();
      const player = { id: socket.id, token, ready: false, deadline: null };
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
      resetReady(lobby);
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
      const lobby: Lobby = { code, players: [], starting: false };
      lobbies.set(code, lobby);
      enter(lobby);
      ack(null);
    });

    socket.on("lobby:join", (code: unknown, ack: unknown) => {
      if (typeof ack !== "function") return;
      if (session()) return ack("You are already in a lobby");
      const lobby =
        typeof code === "string" && /^\d{6}$/.test(code)
          ? lobbies.get(code)
          : undefined;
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
      if (lobby?.players.length !== 2 || !lobby.players.every((p) => p.ready))
        return;
      lobby.starting = true;
      broadcast(lobby);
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
