export type LobbyState = {
  code: string;
  players: { id: string; ready: boolean; reconnectMs: number | null }[];
  starting: boolean;
};
