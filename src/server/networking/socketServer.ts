import { randomInt } from "node:crypto";
import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import type { LobbyState } from "./lobbyState.ts";

const randomCode = () => String(randomInt(1_000_000)).padStart(6, "0");

export function createSocketServer(httpServer: HttpServer) {
  const io = new Server(httpServer);
  const lobbies = new Map<string, LobbyState>();

  const broadcast = (lobby: LobbyState) =>
    io.to(lobby.code).emit("lobby", lobby);

  function release(id: string, reason: string) {
    const socket = io.sockets.sockets.get(id);
    if (!socket) return;
    void socket.leave(socket.data.code);
    socket.data.code = undefined;
    socket.emit("lobby:closed", reason);
  }

  function removePlayer(lobby: LobbyState, id: string, reason: string) {
    if (lobby.players[0]?.id === id) {
      lobbies.delete(lobby.code);
      for (const p of lobby.players)
        release(p.id, p.id === id ? reason : "The host left");
      return;
    }
    lobby.players.pop();
    lobby.starting = false;
    release(id, reason);
    broadcast(lobby);
  }

  io.on("connection", (socket) => {
    console.log(`Socket connected: ${socket.id}`);

    const currentLobby = () => lobbies.get(socket.data.code);
    const hostedLobby = () => {
      const lobby = currentLobby();
      return lobby?.players[0]?.id === socket.id ? lobby : undefined;
    };

    function enter(lobby: LobbyState) {
      lobby.players.push({ id: socket.id, ready: false });
      socket.data.code = lobby.code;
      void socket.join(lobby.code);
      broadcast(lobby);
    }

    function leave() {
      const lobby = currentLobby();
      if (lobby) removePlayer(lobby, socket.id, "");
    }

    socket.on("lobby:create", (ack: unknown) => {
      if (typeof ack !== "function") return;
      if (currentLobby()) return ack("You are already in a lobby");
      let code = randomCode();
      while (lobbies.has(code)) code = randomCode();
      const lobby: LobbyState = { code, players: [], starting: false };
      lobbies.set(code, lobby);
      enter(lobby);
      ack(null);
    });

    socket.on("lobby:join", (code: unknown, ack: unknown) => {
      if (typeof ack !== "function") return;
      if (currentLobby()) return ack("You are already in a lobby");
      const lobby =
        typeof code === "string" ? lobbies.get(code.trim()) : undefined;
      if (!lobby) return ack("Lobby not found");
      if (lobby.players.length > 1) return ack("Lobby is full");
      enter(lobby);
      ack(null);
    });

    socket.on("lobby:ready", () => {
      const lobby = currentLobby();
      const player = lobby?.players.find((p) => p.id === socket.id);
      if (!lobby || !player || lobby.starting) return;
      player.ready = !player.ready;
      broadcast(lobby);
    });

    socket.on("lobby:kick", () => {
      const lobby = hostedLobby();
      const guest = lobby?.players[1];
      if (lobby && guest)
        removePlayer(lobby, guest.id, "You were removed by the host");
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
      leave();
      console.log(`Socket disconnected: ${socket.id} (${reason})`);
    });
  });

  return io;
}
