import type { Socket } from "socket.io-client";
import type {
  GameState,
  LobbyState,
} from "../../server/networking/lobbyState.ts";
import type { Sfx } from "../audio/sfx.ts";
import { initGame } from "./game.ts";
import { initModal, type ModalOptions } from "./modal.ts";

const SESSION_KEY = "pong.session";
const REQUEST_TIMEOUT_MS = 10_000;
const UNREACHABLE = "Can't reach the server";
const GIVE_UP_MS = 20_000;
const WAIT_MODAL_DELAY_MS = 2500;
const CONNECTING_MS = 1500;
const NOTICE_MS = 4000;
const MATCH_LOADING_MS = 1800;
const CARDS_COLLIDE_MS = 600;
const VS_SHOWN_MS = 900;
const COPY_FEEDBACK_MS = 1500;

type ScreenName = "menu" | "join" | "loading" | "lobby" | "game";
type WaitOptions = Omit<ModalOptions, "title">;
type Player = LobbyState["players"][number];
type Timer = ReturnType<typeof setTimeout> | undefined;

export function initLobby(screen: HTMLElement, sfx: Sfx, socket: Socket) {
  const $ = <T extends HTMLElement>(s: string) => screen.querySelector<T>(s)!;
  const pressStart = $(".press-start");
  const nav = $("#modes");
  const menuHint = $("#menu-hint");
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
  const opponentCard = $(".card:last-child");
  const kickButton = $<HTMLButtonElement>("#kick");
  const leaveButton = $<HTMLButtonElement>("#leave");
  const readyButton = $<HTMLButtonElement>("#ready");
  const startButton = $<HTMLButtonElement>("#start");
  const notice = $("#notice");
  const gameEl = $("#game");
  const modal = initModal(screen);
  const game = initGame(screen, sfx, socket);

  let code = "";
  let masked = true;
  let pendingRequest: symbol | null = null;
  let isHost = false;
  let opponent: Player | undefined;
  let connectingTimer: Timer;
  let introTimer: Timer;
  let noticeTimer: Timer;
  let copyTimer: Timer;
  let giveUpTimer: Timer;
  let waitTimer: Timer;
  let waitOptions: WaitOptions;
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

  function showWaitModal(options: WaitOptions) {
    modal.open({
      ...options,
      title: "Connection Lost",
      onClick: () => {
        sfx.play("confirm");
        options.onClick?.();
      },
    });
  }

  function openWaitModal(options: WaitOptions) {
    waitOptions = options;
    if (waitShown) return showWaitModal(options);
    waitTimer ??= setTimeout(() => {
      sfx.play("drop");
      waitShown = true;
      showWaitModal(waitOptions);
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
    if (pendingRequest) return;
    const current = (pendingRequest = Symbol());
    socket.connect();
    let error: string | null;
    try {
      error = await socket
        .timeout(REQUEST_TIMEOUT_MS)
        .emitWithAck(event, ...args);
    } catch {
      error = UNREACHABLE;
    }
    if (pendingRequest !== current) return;
    pendingRequest = null;
    if (error === UNREACHABLE) cancelRequest();
    if (error) onError(error);
  }

  function cancelRequest() {
    pendingRequest = null;
    socket.disconnect();
    socket.sendBuffer = [];
  }

  function showIcon(button: HTMLElement, name: string) {
    for (const icon of button.querySelectorAll("path"))
      icon.toggleAttribute("hidden", !icon.classList.contains(name));
  }

  function renderCode() {
    codeEl.textContent = masked ? "******" : code;
    const label = masked ? "Show code" : "Hide code";
    maskButton.title = label;
    maskButton.ariaLabel = label;
    showIcon(maskButton, masked ? "eye" : "eye-crossed");
  }

  function renderCopied(copied: boolean) {
    copyButton.ariaLabel = copied ? "Copied" : "Copy code";
    showIcon(copyButton, copied ? "check" : "copy");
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

  function renderOpponent() {
    const player = connectingTimer ? undefined : opponent;
    let name = "Waiting for a player...";
    if (connectingTimer) name = "Player connecting...";
    else if (opponent) name = isHost ? "Guest" : "Host";
    renderCard(opponentCard, player, isHost ? "Player 2" : "Player 1", name);
    kickButton.hidden = !isHost || !player;
  }

  function stopConnecting() {
    clearTimeout(connectingTimer);
    connectingTimer = undefined;
  }

  function showIntro() {
    showLoading("Starting match...");
    cancelButton.hidden = true;
    sfx.startMusic("intro");
    introTimer = setTimeout(showVersus, MATCH_LOADING_MS);
  }

  function showVersus() {
    showLobby();
    lobbyEl.classList.add("versus");
    introTimer = setTimeout(() => {
      sfx.play("clash");
      introTimer = setTimeout(
        () => sfx.play("fight"),
        VS_SHOWN_MS - CARDS_COLLIDE_MS,
      );
    }, CARDS_COLLIDE_MS);
  }

  function stopIntro() {
    sfx.stopMusic();
    clearTimeout(introTimer);
    introTimer = undefined;
    lobbyEl.classList.remove("versus");
  }

  function render(state: LobbyState) {
    const { players } = state;
    code = state.code;
    const wasAlone = screen.dataset.screen === "lobby" && !opponent;
    isHost = players[0]?.id === socket.id;
    const me = players[isHost ? 0 : 1];
    opponent = players[isHost ? 1 : 0];

    if (!opponent) stopConnecting();
    else if (wasAlone)
      connectingTimer = setTimeout(() => {
        stopConnecting();
        renderOpponent();
      }, CONNECTING_MS);

    renderPlayers(state, me);
    renderMatchState(state, me);
    renderConnection();
  }

  function renderPlayers({ players, starting }: LobbyState, me?: Player) {
    lobbyEl.classList.toggle("guest", !isHost && !starting);
    renderCard(myCard, me, isHost ? "Player 1" : "Player 2", "You");
    renderOpponent();
    readyButton.textContent = me?.ready ? "Cancel" : "Ready";
    readyButton.disabled = starting;
    startButton.hidden = !isHost || starting;
    startButton.disabled = players.length < 2 || !players.every((p) => p.ready);
  }

  function renderMatchState({ starting, rematch }: LobbyState, me?: Player) {
    if (starting) {
      if (!introTimer && gameEl.hidden) showIntro();
    } else if (rematch && game.isOver()) {
      game.setAnswers(!!me?.ready, !!opponent?.ready);
    } else {
      stopIntro();
      if (screen.dataset.screen !== "lobby") showLobby();
    }
  }

  function renderConnection() {
    clearTimeout(giveUpTimer);
    if (opponent && opponent.reconnectMs !== null) {
      const who = isHost ? "Player 2" : "Host";
      openWaitModal({
        message: `${who} lost connection. Reconnecting...`,
        deadline: performance.now() + opponent.reconnectMs,
        button: isHost ? "Remove" : "Leave",
        onClick: () => socket.emit(isHost ? "lobby:kick" : "lobby:leave"),
      });
      return;
    }
    const wasShown = waitShown;
    closeModal();
    if (!wasShown) return;
    if (gameEl.hidden) lobbyEl.focus();
    else game.focus();
  }

  function showScreen(name: ScreenName) {
    screen.dataset.screen = name;
    pressStart.hidden = true;
    nav.hidden = name !== "menu";
    joinForm.hidden = name !== "join";
    loadingEl.hidden = name !== "loading";
    lobbyEl.hidden = name !== "lobby";
  }

  function renderGame(state: GameState) {
    if (!gameEl.hidden && !game.isOver()) return game.receive(state);
    stopIntro();
    showScreen("game");
    game.start(isHost ? 0 : 1, state);
  }

  function showLobby() {
    game.stop();
    pendingRequest = null;
    masked = true;
    renderCode();
    showScreen("lobby");
    lobbyEl.focus();
  }

  function showLoading(text: string) {
    loadingText.textContent = text;
    cancelButton.hidden = false;
    showScreen("loading");
    loadingEl.focus();
  }

  function showJoin() {
    codeInput.value = "";
    codeInput.ariaInvalid = "false";
    joinError.textContent = "";
    menuHint.textContent = "";
    showScreen("join");
    codeInput.focus();
  }

  function showMenu(reason: string) {
    game.stop();
    showScreen("menu");
    nav.inert = false;
    menuHint.textContent = reason;
    nav.querySelector("button")!.focus();
  }

  function closeLobby(reason: string) {
    saveSession(null);
    clearTimeout(giveUpTimer);
    stopConnecting();
    stopIntro();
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

  function goBack() {
    closeLobby("");
    cancelRequest();
  }

  socket.on("lobby", render);
  socket.on("game", renderGame);
  socket.on("lobby:session", saveSession);
  socket.on("lobby:closed", closeLobby);
  socket.on("lobby:left", () => sfx.play("leave"));
  socket.on("lobby:notice", showNotice);
  socket.on("disconnect", () => {
    if (!session) return;
    if (code)
      openWaitModal({
        message: "Reconnecting...",
        button: "Leave",
        onClick: goBack,
      });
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
      goBack();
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
