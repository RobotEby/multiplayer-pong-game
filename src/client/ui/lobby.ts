import type { Socket } from "socket.io-client";
import type { LobbyState } from "../../server/networking/lobbyState.ts";
import type { Sfx } from "../audio/sfx.ts";
import { initModal, type ModalOptions } from "./modal.ts";

const SESSION_KEY = "pong.session";
const REQUEST_TIMEOUT_MS = 10_000;
const UNREACHABLE = "Can't reach the server";
const GIVE_UP_MS = 20_000;
const WAIT_MODAL_DELAY_MS = 2500;
const CONNECTING_MS = 1500;
const NOTICE_MS = 4000;
const MATCH_LOADING_MS = 1800;
const COPY_FEEDBACK_MS = 1500;

type Player = LobbyState["players"][number];

export function initLobby(screen: HTMLElement, sfx: Sfx, socket: Socket) {
  const $ = <T extends HTMLElement>(s: string) => screen.querySelector<T>(s)!;
  const pressStart = $(".press-start");
  const nav = $("#modes");
  const hint = $("#menu-hint");
  const joinForm = $<HTMLFormElement>("#join");
  const codeInput = $<HTMLInputElement>("#join-code");
  const joinError = $("#join-error");
  const backButton = $<HTMLButtonElement>("#back");
  const loadingEl = $("#loading");
  const loadingText = $("#loading-text");
  const cancelButton = $("#cancel");
  const lobbyEl = $("#lobby");
  const codeEl = $("#invite-code");
  const copyButton = $<HTMLButtonElement>("#copy-code");
  const copyStatus = $("#copy-status");
  const maskButton = $<HTMLButtonElement>("#mask-code");
  const myCard = $(".card:first-child");
  const otherCard = $(".card:last-child");
  const kickButton = $<HTMLButtonElement>("#kick");
  const leaveButton = $<HTMLButtonElement>("#leave");
  const readyButton = $<HTMLButtonElement>("#ready");
  const startButton = $<HTMLButtonElement>("#start");
  const notice = $("#notice");
  const modal = initModal(screen);

  let code = "";
  let masked = true;
  let pending: symbol | null = null;
  let isHost = false;
  let other: Player | undefined;
  let joinTimer: ReturnType<typeof setTimeout> | undefined;
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let giveUpTimer: ReturnType<typeof setTimeout> | undefined;
  let waitTimer: ReturnType<typeof setTimeout> | undefined;
  let waitOptions: ModalOptions;
  let waitShown = false;
  let session: string | null = null;
  try {
    session = sessionStorage.getItem(SESSION_KEY);
  } catch {}
  socket.auth = (send) => send({ token: session });

  function saveSession(token: string | null) {
    session = token;
    try {
      if (token) sessionStorage.setItem(SESSION_KEY, token);
      else sessionStorage.removeItem(SESSION_KEY);
    } catch {}
  }

  function showModal(options: ModalOptions) {
    modal.open({
      ...options,
      onClick: () => {
        sfx.play("confirm");
        options.onClick?.();
      },
    });
  }

  function openWaitModal(options: ModalOptions) {
    waitOptions = options;
    if (waitShown) return showModal(options);
    waitTimer ??= setTimeout(() => {
      sfx.play("drop");
      waitShown = true;
      showModal(waitOptions);
    }, WAIT_MODAL_DELAY_MS);
  }

  function closeModal() {
    clearTimeout(waitTimer);
    waitTimer = undefined;
    waitShown = false;
    modal.close();
  }

  function showNotice(text: string) {
    notice.textContent = text;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (notice.textContent = ""), NOTICE_MS);
  }

  async function request(
    onError: (error: string) => void,
    event: string,
    ...args: string[]
  ) {
    if (pending) return;
    const current = (pending = Symbol());
    socket.connect();
    let error: string | null;
    try {
      error = await socket
        .timeout(REQUEST_TIMEOUT_MS)
        .emitWithAck(event, ...args);
    } catch {
      error = UNREACHABLE;
    }
    if (pending !== current) return;
    pending = null;
    if (error === UNREACHABLE) cancelRequest();
    if (error) onError(error);
  }

  function cancelRequest() {
    pending = null;
    socket.disconnect();
    socket.sendBuffer = [];
  }

  function renderCode() {
    codeEl.textContent = masked ? "******" : code;
    const label = masked ? "Show code" : "Hide code";
    maskButton.title = label;
    maskButton.ariaLabel = label;
    maskButton.querySelector(".eye")!.toggleAttribute("hidden", !masked);
    maskButton.querySelector(".eye-crossed")!.toggleAttribute("hidden", masked);
  }

  function renderCopied(copied: boolean) {
    copyButton.ariaLabel = copied ? "Copied" : "Copy code";
    copyButton.querySelector(".copy")!.toggleAttribute("hidden", copied);
    copyButton.querySelector(".check")!.toggleAttribute("hidden", !copied);
  }

  function renderCard(
    card: HTMLElement,
    player: Player | undefined,
    label: string,
    name: string,
  ) {
    let status = "";
    if (player) status = player.ready ? "Ready" : "Not ready";
    card.classList.toggle("empty", !player);
    card.querySelector(".role")!.textContent = label;
    card.querySelector(".name")!.textContent = name;
    card.querySelector(".status")!.textContent = status;
  }

  function renderOther() {
    const label = isHost ? "Player 2" : "Player 1";
    if (joinTimer) {
      renderCard(otherCard, undefined, label, "Player connecting...");
    } else {
      const name = isHost ? "Guest" : "Host";
      renderCard(
        otherCard,
        other,
        label,
        other ? name : "Waiting for a player...",
      );
    }
    kickButton.hidden = !isHost || !other || !!joinTimer;
  }

  function endJoin() {
    clearTimeout(joinTimer);
    joinTimer = undefined;
  }

  function showMatch() {
    showLoading("Starting match...");
    cancelButton.hidden = true;
    startTimer = setTimeout(() => {
      showLobby(code);
      lobbyEl.classList.add("versus");
    }, MATCH_LOADING_MS);
  }

  function endMatch() {
    clearTimeout(startTimer);
    startTimer = undefined;
    lobbyEl.classList.remove("versus");
  }

  function render(state: LobbyState) {
    const { players, starting } = state;
    const wasAlone = screen.dataset.screen === "lobby" && !other;
    isHost = players[0]?.id === socket.id;
    const me = players[isHost ? 0 : 1];
    other = players[isHost ? 1 : 0];

    if (!other) endJoin();
    else if (wasAlone)
      joinTimer = setTimeout(() => {
        endJoin();
        renderOther();
      }, CONNECTING_MS);

    lobbyEl.classList.toggle("guest", !isHost && !starting);
    renderCard(myCard, me, isHost ? "Player 1" : "Player 2", "You");
    renderOther();
    readyButton.textContent = me?.ready ? "Cancel" : "Ready";
    readyButton.disabled = starting;
    startButton.hidden = !isHost || starting;
    startButton.disabled = players.length < 2 || !players.every((p) => p.ready);

    if (starting) {
      if (!startTimer) showMatch();
    } else {
      endMatch();
      if (screen.dataset.screen !== "lobby") showLobby(state.code);
    }

    clearTimeout(giveUpTimer);
    if (other && other.reconnectMs !== null) {
      const who = isHost ? "Player 2" : "Host";
      openWaitModal({
        title: "Connection Lost",
        message: `${who} lost connection. Reconnecting...`,
        deadline: performance.now() + other.reconnectMs,
        button: isHost ? "Remove" : "Leave",
        onClick: () => socket.emit(isHost ? "lobby:kick" : "lobby:leave"),
      });
    } else {
      const wasShown = waitShown;
      closeModal();
      if (wasShown) lobbyEl.focus();
    }
  }

  function showLobby(newCode: string) {
    pending = null;
    code = newCode;
    masked = true;
    renderCode();
    screen.dataset.screen = "lobby";
    pressStart.hidden = true;
    nav.hidden = true;
    joinForm.hidden = true;
    loadingEl.hidden = true;
    lobbyEl.hidden = false;
    lobbyEl.focus();
  }

  function showLoading(text: string) {
    loadingText.textContent = text;
    screen.dataset.screen = "loading";
    pressStart.hidden = true;
    nav.hidden = true;
    lobbyEl.hidden = true;
    cancelButton.hidden = false;
    loadingEl.hidden = false;
    loadingEl.focus();
  }

  function showJoin() {
    codeInput.value = "";
    codeInput.ariaInvalid = "false";
    joinError.textContent = "";
    hint.textContent = "";
    screen.dataset.screen = "join";
    nav.hidden = true;
    joinForm.hidden = false;
    codeInput.focus();
  }

  function showMenu(reason: string) {
    screen.dataset.screen = "menu";
    lobbyEl.hidden = true;
    joinForm.hidden = true;
    loadingEl.hidden = true;
    pressStart.hidden = true;
    nav.hidden = false;
    nav.inert = false;
    hint.textContent = reason;
    nav.querySelector("button")!.focus();
  }

  function closeLobby(reason: string) {
    saveSession(null);
    clearTimeout(giveUpTimer);
    endJoin();
    endMatch();
    notice.textContent = "";
    closeModal();
    showMenu(reason);
  }

  function awaitReconnect() {
    clearTimeout(giveUpTimer);
    giveUpTimer = setTimeout(() => {
      closeLobby("Connection lost");
      socket.disconnect();
    }, GIVE_UP_MS);
  }

  socket.on("lobby", render);
  socket.on("lobby:session", saveSession);
  socket.on("lobby:closed", closeLobby);
  socket.on("lobby:left", () => sfx.play("leave"));
  socket.on("lobby:notice", showNotice);
  socket.on("disconnect", () => {
    if (!session) return;
    if (code)
      openWaitModal({ title: "Connection Lost", message: "Reconnecting..." });
    awaitReconnect();
  });

  codeInput.addEventListener("input", () => {
    codeInput.ariaInvalid = "false";
    codeInput.value = codeInput.value.replace(/\D/g, "").slice(0, 6);
  });
  joinForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!codeInput.value) return;
    sfx.play("confirm");
    joinError.textContent = "Connecting...";
    codeInput.ariaInvalid = "false";
    void codeInput.offsetWidth;
    void request(
      (error) => {
        joinError.textContent = error;
        codeInput.ariaInvalid = String(error === "Wrong password");
      },
      "lobby:join",
      codeInput.value,
    );
  });
  for (const button of [backButton, cancelButton]) {
    button.addEventListener("click", () => {
      sfx.play("confirm");
      closeLobby("");
      cancelRequest();
    });
  }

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
    let copied = true;
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      copied = false;
    }
    renderCopied(copied);
    copyStatus.textContent = copied ? "" : "Can't copy";
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      renderCopied(false);
      copyStatus.textContent = "";
    }, COPY_FEEDBACK_MS);
  });

  if (session) {
    showLoading("Returning to room...");
    awaitReconnect();
    socket.connect();
  }

  return (mode: string) => {
    if (mode !== "create") return showJoin();
    showLoading("Creating room...");
    void request(closeLobby, "lobby:create");
  };
}
