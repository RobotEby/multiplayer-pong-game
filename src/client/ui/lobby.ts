import type { Socket } from "socket.io-client";
import type { LobbyState } from "../../server/networking/lobbyState.ts";
import type { Sfx } from "../audio/sfx.ts";

const REQUEST_TIMEOUT_MS = 5000;
const COPY_FEEDBACK_MS = 1500;

export function initLobby(screen: HTMLElement, sfx: Sfx, socket: Socket) {
  const $ = <T extends HTMLElement>(s: string) => screen.querySelector<T>(s)!;
  const nav = $("#modes");
  const hint = $("#menu-hint");
  const joinForm = $<HTMLFormElement>("#join");
  const codeInput = $<HTMLInputElement>("#join-code");
  const lobbyEl = $("#lobby");
  const codeEl = $("#invite-code");
  const copyButton = $<HTMLButtonElement>("#copy-code");
  const copyStatus = $("#copy-status");
  const maskButton = $<HTMLButtonElement>("#mask-code");
  const cards = [...lobbyEl.querySelectorAll<HTMLElement>(".card")];
  const kickButton = $<HTMLButtonElement>("#kick");
  const leaveButton = $<HTMLButtonElement>("#leave");
  const readyButton = $<HTMLButtonElement>("#ready");
  const startButton = $<HTMLButtonElement>("#start");
  const startStatus = $("#start-status");

  let code = "";
  let masked = true;
  let pending = false;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;

  async function request(event: string, ...args: string[]) {
    if (pending) return;
    pending = true;
    hint.textContent = "Connecting...";
    socket.connect();
    try {
      const error: string | null = await socket
        .timeout(REQUEST_TIMEOUT_MS)
        .emitWithAck(event, ...args);
      hint.textContent = error ?? "";
    } catch {
      hint.textContent = "Can't reach the server";
    }
    pending = false;
  }

  function renderCode() {
    codeEl.textContent = masked ? "******" : code;
    const label = masked ? "Show code" : "Hide code";
    maskButton.title = label;
    maskButton.ariaLabel = label;
    maskButton.querySelector(".eye")!.toggleAttribute("hidden", !masked);
    maskButton.querySelector(".eye-crossed")!.toggleAttribute("hidden", masked);
  }

  function renderCard(card: HTMLElement, i: number, { players }: LobbyState) {
    const player = players[i];
    let name = "Awaiting Player...";
    let status = "";
    if (player) {
      name = player.id === socket.id ? "You" : `Player ${i + 1}`;
      status = player.ready ? "Ready" : "Not ready";
    }
    card.classList.toggle("empty", !player);
    card.querySelector(".name")!.textContent = name;
    card.querySelector(".status")!.textContent = status;
  }

  function render(state: LobbyState) {
    const { players, starting } = state;
    const myIndex = players.findIndex((p) => p.id === socket.id);
    const isHost = myIndex === 0;

    cards.forEach((card, i) => renderCard(card, i, state));
    kickButton.hidden = !isHost || !players[1];
    readyButton.textContent = players[myIndex]?.ready ? "Cancel" : "Ready";
    readyButton.disabled = starting;
    startButton.hidden = !isHost || starting;
    startButton.disabled = players.length < 2 || !players.every((p) => p.ready);
    startStatus.textContent = starting ? "Starting..." : "";

    if (screen.dataset.screen !== "lobby") showLobby(state.code);
  }

  function showLobby(newCode: string) {
    code = newCode;
    masked = true;
    renderCode();
    screen.dataset.screen = "lobby";
    nav.hidden = true;
    joinForm.hidden = true;
    lobbyEl.hidden = false;
    lobbyEl.focus();
  }

  function showMenu(reason: string) {
    if (screen.dataset.screen !== "lobby") return;
    screen.dataset.screen = "menu";
    lobbyEl.hidden = true;
    nav.hidden = false;
    codeInput.value = "";
    hint.textContent = reason;
    nav.querySelector("button")!.focus();
  }

  socket.on("lobby", render);
  socket.on("lobby:closed", showMenu);
  socket.on("disconnect", () => showMenu("Connection lost"));

  joinForm.addEventListener("submit", (e) => {
    e.preventDefault();
    sfx.play("confirm");
    void request("lobby:join", codeInput.value);
  });

  lobbyEl.addEventListener("click", (e) => {
    if ((e.target as Element).closest("button")) sfx.play("confirm");
  });
  leaveButton.addEventListener("click", () => socket.emit("lobby:leave"));
  readyButton.addEventListener("click", () => socket.emit("lobby:ready"));
  startButton.addEventListener("click", () => socket.emit("lobby:start"));
  kickButton.addEventListener("click", () => {
    socket.emit("lobby:kick");
    lobbyEl.focus();
  });

  maskButton.addEventListener("click", () => {
    masked = !masked;
    renderCode();
  });
  copyButton.addEventListener("click", async () => {
    let feedback = "Copied!";
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      feedback = "Can't copy";
    }
    copyStatus.textContent = feedback;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copyStatus.textContent = "";
    }, COPY_FEEDBACK_MS);
  });

  return (mode: string) => {
    if (mode === "create") {
      joinForm.hidden = true;
      void request("lobby:create");
    } else {
      hint.textContent = "";
      joinForm.hidden = false;
      codeInput.focus();
    }
  };
}
