import type { Game } from "../game/pong.ts";

export type LobbyState = {
  code: string;
  players: { id: string; ready: boolean; reconnectMs: number | null }[];
  starting: boolean;
  rematch: boolean;
};

export type GameState = Game & { time: number };
