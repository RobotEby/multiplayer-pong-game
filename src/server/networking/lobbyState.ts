export type LobbyState = {
  code: string;
  players: { id: string; ready: boolean }[];
  starting: boolean;
};
