import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Socket } from "socket.io-client";
import { createSfx } from "../src/client/audio/sfx.ts";
import { initLobby } from "../src/client/ui/lobby.ts";
import { initMenu } from "../src/client/ui/menu.ts";
import type { GameState } from "../src/server/networking/lobbyState.ts";

const html = readFileSync("index.html", "utf8");

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  document.documentElement.className = "";
  document.body.innerHTML = html.slice(
    html.indexOf("<body>") + 6,
    html.indexOf("</body>"),
  );
  window.matchMedia = () => ({ matches: false }) as MediaQueryList;
  Element.prototype.animate = () => ({}) as Animation;
  document.querySelector<HTMLElement>("#modes")!.inert = true;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;
const modeButtons = () => [
  ...document.querySelectorAll<HTMLButtonElement>("#modes button"),
];
const clickCreate = () => modeButtons()[0]!.click();
const clickJoin = () => modeButtons()[1]!.click();

const fakeSfx = () => ({
  play: vi.fn(),
  startMusic: vi.fn(),
  stopMusic: vi.fn(),
});

function setup() {
  const sfx = fakeSfx();
  initMenu($(".screen"), sfx, vi.fn());
  return sfx;
}

function openWithClick() {
  $(".press-start").click();
  vi.runAllTimers();
}

test("a semantic click confirms without any prior pointer or key event", () => {
  const sfx = setup();
  openWithClick();
  sfx.play.mockClear();
  clickJoin();
  expect(sfx.play).toHaveBeenCalledWith("confirm");
  expect(modeButtons()[1]!.classList.contains("pressed")).toBe(true);
});

test("clicks are ignored while the transition keeps the menu inert", () => {
  const sfx = setup();
  $(".press-start").click();
  clickCreate();
  expect(sfx.play).not.toHaveBeenCalledWith("confirm");
});

test("the key that opens the menu does not confirm a mode", () => {
  const sfx = setup();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
  vi.runAllTimers();
  const first = modeButtons()[0]!;
  expect(document.activeElement).toBe(first);

  first.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
  first.click();
  expect(sfx.play).not.toHaveBeenCalledWith("confirm");

  vi.runAllTimers();
  first.click();
  expect(sfx.play).toHaveBeenCalledWith("confirm");
});

test("arrow keys still wrap around the modes", () => {
  setup();
  openWithClick();
  const [a, b] = modeButtons();
  $("#modes").dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
  );
  expect(document.activeElement).toBe(b);
  $("#modes").dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
  );
  expect(document.activeElement).toBe(a);
});

function setupLobby(id: string) {
  const handlers: Record<string, (arg?: unknown) => void> = {};
  const emitWithAck = vi.fn(async (): Promise<string | null> => null);
  const socket = {
    id,
    connected: true,
    sendBuffer: [] as unknown[],
    connect: vi.fn(),
    disconnect: vi.fn(),
    emit: vi.fn(),
    timeout: () => ({ emitWithAck }),
    on: (event: string, fn: () => void) => (handlers[event] = fn),
  };
  const sfx = fakeSfx();
  const screen = $(".screen");
  initMenu(screen, sfx, initLobby(screen, sfx, socket as unknown as Socket));
  if (!sessionStorage.length) openWithClick();
  const update = (
    ready: boolean[],
    starting = false,
    missing?: number,
    rematch = false,
  ) =>
    handlers.lobby!({
      code: "048213",
      players: ready.map((r, i) => ({
        id: ["host", "guest"][i],
        ready: r,
        reconnectMs: i === missing ? 15_000 : null,
      })),
      starting,
      rematch,
    });
  return { handlers, emitWithAck, socket, sfx, update };
}
const texts = (s: string) =>
  [...document.querySelectorAll(s)].map((el) => el.textContent);

const visibleScreens = () =>
  ["#modes", "#join", "#loading", "#lobby", "#game"].filter(
    (s) => !$(s).hidden,
  );

test("Create Game shows the loading screen, then the lobby or the error", async () => {
  const { emitWithAck, socket, update } = setupLobby("host");
  emitWithAck.mockRejectedValueOnce(new Error("timeout"));
  clickCreate();
  clickCreate();
  expect(emitWithAck.mock.calls).toEqual([["lobby:create"]]);
  expect(visibleScreens()).toEqual(["#loading"]);
  expect(document.activeElement).toBe($("#loading"));
  await vi.runAllTimersAsync();
  expect(visibleScreens()).toEqual(["#modes"]);
  expect($("#menu-hint").textContent).toBe("Can't reach the server");
  expect(socket.disconnect).toHaveBeenCalled();

  emitWithAck.mockRejectedValueOnce(new Error("disconnected"));
  clickCreate();
  update([false]);
  await vi.runAllTimersAsync();
  expect(visibleScreens()).toEqual(["#lobby"]);
});

test("Back cancels a pending create, and the next one starts at once", async () => {
  const { emitWithAck, socket } = setupLobby("host");
  let answerLate = (_: string) => {};
  emitWithAck.mockReturnValueOnce(new Promise((r) => (answerLate = r)));
  clickCreate();
  socket.sendBuffer = ["lobby:create"];
  $("#cancel").click();
  expect(visibleScreens()).toEqual(["#modes"]);
  expect(socket.disconnect).toHaveBeenCalled();
  expect(socket.sendBuffer).toEqual([]);

  emitWithAck.mockReturnValueOnce(new Promise(() => {}));
  clickCreate();
  expect(emitWithAck).toHaveBeenCalledTimes(2);
  answerLate("You are already in a lobby");
  await vi.runAllTimersAsync();
  expect(visibleScreens()).toEqual(["#loading"]);
});

test("Join Game replaces the menu and sends only the digits", async () => {
  const { emitWithAck, update } = setupLobby("guest");
  const input = $<HTMLInputElement>("#join-code");
  const form = $<HTMLFormElement>("#join");
  clickJoin();
  expect($("#modes").hidden).toBe(true);
  expect(form.hidden).toBe(false);
  expect(document.activeElement).toBe(input);

  const type = (text: string) => {
    input.value = text;
    input.dispatchEvent(new Event("input"));
  };
  form.requestSubmit();
  type(" a-");
  form.requestSubmit();
  expect(emitWithAck).not.toHaveBeenCalled();

  emitWithAck.mockResolvedValueOnce("Wrong password");
  type("12-34-56");
  expect(input.value).toBe("123456");
  type(" 04a8-2b139 ");
  expect(input.value).toBe("048213");
  $("#enter").click();
  await vi.runAllTimersAsync();
  expect(emitWithAck).toHaveBeenCalledExactlyOnceWith("lobby:join", "048213");
  expect($("#join-error").textContent).toBe("Wrong password");
  expect(input.ariaInvalid).toBe("true");
  type("1");
  expect(input.ariaInvalid).toBe("false");
  emitWithAck.mockResolvedValueOnce("Lobby is full");
  $("#enter").click();
  await vi.runAllTimersAsync();
  expect(input.ariaInvalid).toBe("false");
  expect(form.hidden).toBe(false);

  update([false, false]);
  expect(form.hidden).toBe(true);
  expect($("#lobby").hidden).toBe(false);
});

test("too many wrong codes return to the main menu with the reason", async () => {
  const { emitWithAck, handlers } = setupLobby("guest");
  const reason = "Invalid code. Please try again in 1 minute.";
  const input = $<HTMLInputElement>("#join-code");
  clickJoin();
  emitWithAck.mockImplementationOnce(async () => {
    handlers["lobby:closed"]!(reason);
    return reason;
  });
  input.value = "048213";
  $<HTMLFormElement>("#join").requestSubmit();
  await vi.runAllTimersAsync();
  expect(visibleScreens()).toEqual(["#modes"]);
  expect($("#menu-hint").textContent).toBe(reason);

  clickJoin();
  expect($("#modes").hidden).toBe(true);
  expect([input.value, $("#join-error").textContent]).toEqual(["", ""]);
});

test("Back cancels a pending join and the screen reopens empty", async () => {
  const { emitWithAck, socket } = setupLobby("guest");
  const input = $<HTMLInputElement>("#join-code");
  let cancel = () => {};
  emitWithAck.mockReturnValueOnce(
    new Promise((_, reject) => (cancel = () => reject(new Error()))),
  );
  socket.disconnect.mockImplementation(() => cancel());
  clickJoin();
  input.value = "048213";
  $<HTMLFormElement>("#join").requestSubmit();
  $("#back").click();
  await vi.runAllTimersAsync();
  expect(socket.disconnect).toHaveBeenCalled();
  expect($("#join").hidden).toBe(true);
  expect($("#modes").hidden).toBe(false);
  expect($("#menu-hint").textContent).toBe("");

  clickJoin();
  expect(input.value).toBe("");
  expect($("#join-error").textContent).toBe("");
});

test("the host can start only when both are ready", () => {
  const { update, socket } = setupLobby("host");
  const start = $<HTMLButtonElement>("#start");

  update([false]);
  expect($("#lobby").hidden).toBe(false);
  expect($("#modes").hidden).toBe(true);
  expect(document.activeElement).toBe($("#lobby"));
  expect(texts(".name")).toEqual(["You", "Waiting for a player..."]);
  expect($("#kick").hidden).toBe(true);
  expect(start.disabled).toBe(true);
  expect($("#ready").textContent).toBe("Ready");

  update([true, false]);
  expect(texts(".name")).toEqual(["You", "Player connecting..."]);
  expect($("#kick").hidden).toBe(true);
  vi.advanceTimersByTime(1500);
  expect($("#ready").textContent).toBe("Cancel");
  expect(texts(".role")).toEqual(["Player 1", "Player 2"]);
  expect(texts(".name")).toEqual(["You", "Guest"]);
  expect(texts(".status")).toEqual(["Ready", "Not ready"]);
  expect($("#lobby").classList.contains("guest")).toBe(false);
  expect($("#kick").hidden).toBe(false);
  expect(start.disabled).toBe(true);

  update([false, true]);
  expect($("#ready").textContent).toBe("Ready");
  expect(start.disabled).toBe(true);
  update([true, true]);
  expect(start.disabled).toBe(false);
  start.click();
  expect(socket.emit).toHaveBeenCalledWith("lobby:start");
});

test("starting shows the loading screen, then the cards, until it is cancelled", () => {
  const { handlers, update } = setupLobby("host");
  const versus = () => $("#lobby").classList.contains("versus");
  handlers["lobby:session"]!("token");
  update([true, true]);
  update([true, true], true);
  expect(visibleScreens()).toEqual(["#loading"]);
  expect($("#loading-text").textContent).toBe("Starting match...");
  expect($("#cancel").hidden).toBe(true);
  vi.advanceTimersByTime(1800);
  expect(visibleScreens()).toEqual(["#lobby"]);
  expect(versus()).toBe(true);
  update([false]);
  expect(visibleScreens()).toEqual(["#lobby"]);
  expect(versus()).toBe(false);

  update([true, true], true);
  vi.advanceTimersByTime(1000);
  update([false, false]);
  expect(visibleScreens()).toEqual(["#lobby"]);
  vi.advanceTimersByTime(5000);
  expect(versus()).toBe(false);

  update([true, true], true);
  handlers.disconnect!();
  vi.advanceTimersByTime(2500);
  expect(modalView()[1]).toBe("Connection Lost");
  handlers["lobby:closed"]!("");
  expect(versus()).toBe(false);
  expect(visibleScreens()).toEqual(["#modes"]);
});

test("the guest comes first and gets no host controls", () => {
  const { update } = setupLobby("guest");
  update([true, false]);
  expect(texts(".role")).toEqual(["Player 2", "Player 1"]);
  expect(texts(".name")).toEqual(["You", "Host"]);
  expect(texts(".status")).toEqual(["Not ready", "Ready"]);
  expect($("#ready").textContent).toBe("Ready");
  expect($("#lobby").classList.contains("guest")).toBe(true);

  update([false, true]);
  expect(texts(".status")).toEqual(["Ready", "Not ready"]);
  expect($("#ready").textContent).toBe("Cancel");
  expect($("#start").hidden).toBe(true);
  expect($("#kick").hidden).toBe(true);
});

test("the code starts hidden, toggles, and hides again in the next lobby", () => {
  const { handlers, update } = setupLobby("host");
  const mask = $("#mask-code");
  const view = () => [
    $("#invite-code").textContent,
    mask.title,
    mask.ariaLabel,
    mask.querySelector("path:not([hidden])")!.classList.value,
  ];
  const hidden = ["******", "Show code", "Show code", "eye"];
  const shown = ["048213", "Hide code", "Hide code", "eye-crossed"];

  update([false]);
  expect(view()).toEqual(hidden);
  mask.click();
  update([true]);
  expect(view()).toEqual(shown);
  mask.click();
  expect(view()).toEqual(hidden);

  mask.click();
  handlers["lobby:closed"]!("");
  update([false]);
  expect(view()).toEqual(hidden);
});

test("copying sends the real code and never reveals it", async () => {
  const { update } = setupLobby("host");
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  update([false]);
  $("#copy-code").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(writeText).toHaveBeenCalledWith("048213");
  const icon = () => $("#copy-code path:not([hidden])").classList.value;
  expect(icon()).toBe("check");
  expect($("#copy-code").ariaLabel).toBe("Copied");
  expect($("#copy-status").textContent).toBe("");
  await vi.runAllTimersAsync();
  expect(icon()).toBe("copy");
  expect($("#copy-code").ariaLabel).toBe("Copy code");

  vi.stubGlobal("navigator", {});
  $("#copy-code").click();
  await vi.advanceTimersByTimeAsync(0);
  expect($("#copy-status").textContent).toBe("Can't copy");
  expect(icon()).toBe("copy");
  expect($("#invite-code").textContent).toBe("******");
});

test("a closed lobby returns to the menu with the reason", () => {
  const { handlers, socket, update } = setupLobby("guest");
  update([false, false]);
  expect($("#lobby h1").textContent?.trim()).toBe("Lobby");
  $("#leave").click();
  expect(socket.emit).toHaveBeenCalledWith("lobby:leave");

  handlers["lobby:closed"]!("The host left");
  expect($("#lobby").hidden).toBe(true);
  expect($(".title").textContent).toBe("PONG");
  expect($("#modes").hidden).toBe(false);
  expect($("#menu-hint").textContent).toBe("The host left");
  expect(document.activeElement).toBe(modeButtons()[0]);
});

const modalView = () => [
  $("#modal").classList.contains("open"),
  $("#modal-title").textContent,
  $("#modal-message").textContent,
  $("#modal-countdown").textContent,
  $("#modal button").textContent,
];
const plays = (sfx: { play: ReturnType<typeof vi.fn> }, sound: string) =>
  sfx.play.mock.calls.filter(([name]) => name === sound).length;

test.each([
  ["host", 1, "Player 2", "Remove", "lobby:kick"],
  ["guest", 0, "Host", "Leave", "lobby:leave"],
])(
  "the %s sees a countdown while the other player is missing",
  (id, missing, who, button, event) => {
    const { update, socket, sfx } = setupLobby(id);
    update([true, true]);
    expect(modalView()[0]).toBe(false);

    update([false, false], false, missing);
    vi.advanceTimersByTime(2000);
    update([false, false]);
    expect(texts(".name")).not.toContain("Player connecting...");
    vi.advanceTimersByTime(5000);
    expect(modalView()[0]).toBe(false);
    expect(plays(sfx, "drop")).toBe(0);

    update([false, false], false, missing);
    expect($<HTMLButtonElement>("#start").disabled).toBe(true);
    vi.advanceTimersByTime(2500);
    const message = `${who} lost connection. Reconnecting...`;
    const title = "Connection Lost";
    expect(modalView()).toEqual([true, title, message, "13", button]);
    expect($(".screen").inert).toBe(true);
    expect(document.activeElement).toBe($("#modal"));
    vi.advanceTimersByTime(3000);
    expect($("#modal-countdown").textContent).toBe("10");
    update([false, false], false, missing);
    expect(plays(sfx, "drop")).toBe(1);
    $("#modal button").click();
    expect(socket.emit).toHaveBeenCalledWith(event);

    update([false, false]);
    expect(modalView()[0]).toBe(false);
    expect($(".screen").inert).toBe(false);
    expect(document.activeElement).toBe($("#lobby"));
    update([false, false], false, missing);
    vi.advanceTimersByTime(2500);
    expect(plays(sfx, "drop")).toBe(2);
  },
);

test("a guest who becomes the host gets a notice and the host controls", () => {
  const { handlers, socket, sfx, update } = setupLobby("guest");
  update([false, false]);
  expect($("#lobby").classList.contains("guest")).toBe(true);

  socket.id = "host";
  update([false]);
  handlers["lobby:notice"]!("The host left. You are now the host.");
  handlers["lobby:left"]!();
  expect($("#lobby").classList.contains("guest")).toBe(false);
  expect(texts(".role")).toEqual(["Player 1", "Player 2"]);
  expect(texts(".name")).toEqual(["You", "Waiting for a player..."]);
  expect($("#start").hidden).toBe(false);
  expect(modalView()[0]).toBe(false);
  expect([plays(sfx, "leave"), plays(sfx, "drop")]).toEqual([1, 0]);
  expect($("#notice").textContent).toBe("The host left. You are now the host.");
  vi.advanceTimersByTime(4000);
  expect($("#notice").textContent).toBe("");
});

test("a player who leaves while connecting never gets a card", () => {
  const { update } = setupLobby("host");
  update([false]);
  update([false, false]);
  vi.advanceTimersByTime(1000);
  update([false]);
  expect(texts(".name")).toEqual(["You", "Waiting for a player..."]);
  update([false, false]);
  vi.advanceTimersByTime(1000);
  expect(texts(".name")).toEqual(["You", "Player connecting..."]);
});

test("an own drop waits for the server, then gives up", () => {
  const { handlers, update, socket } = setupLobby("host");
  handlers["lobby:session"]!("token");
  update([false]);
  handlers.disconnect!();
  expect(modalView()[0]).toBe(false);
  vi.advanceTimersByTime(2500);
  const view = [true, "Connection Lost", "Reconnecting...", "", "Leave"];
  expect(modalView()).toEqual(view);
  update([false]);
  expect(modalView()[0]).toBe(false);

  handlers.disconnect!();
  vi.advanceTimersByTime(19_000);
  expect(modalView()[0]).toBe(true);
  vi.advanceTimersByTime(1000);
  expect(modalView()[0]).toBe(false);
  expect($("#menu-hint").textContent).toBe("Connection lost");
  expect(sessionStorage.getItem("pong.session")).toBeNull();
  expect(socket.disconnect).toHaveBeenCalled();
});

test("a player who lost the connection can leave without waiting", () => {
  const { handlers, update, socket } = setupLobby("guest");
  handlers["lobby:session"]!("token");
  update([false, false]);
  handlers.disconnect!();
  vi.advanceTimersByTime(2500);
  $("#modal button").click();
  expect(modalView()[0]).toBe(false);
  expect(visibleScreens()).toEqual(["#modes"]);
  expect(socket.disconnect).toHaveBeenCalled();
  expect(sessionStorage.getItem("pong.session")).toBeNull();
  vi.advanceTimersByTime(400_000);
  expect($("#menu-hint").textContent).toBe("");
});

test("a refresh restores the lobby without the start screen", () => {
  sessionStorage.setItem("pong.session", "token");
  const { handlers, socket, update } = setupLobby("guest");
  expect(socket.connect).toHaveBeenCalled();
  expect($(".press-start").hidden).toBe(true);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  handlers.disconnect!();
  vi.advanceTimersByTime(10_000);
  expect(visibleScreens()).toEqual(["#loading"]);
  expect($("#loading-text").textContent).toBe("Returning to room...");
  expect($("#modal").hidden).toBe(true);
  expect(modalView()[0]).toBe(false);

  update([false, false]);
  expect($("#lobby").hidden).toBe(false);
  vi.advanceTimersByTime(5000);
  expect(modalView()[0]).toBe(false);

  handlers["lobby:closed"]!("");
  expect($("#modes").inert).toBe(false);
  expect(document.activeElement).toBe(modeButtons()[0]);
  expect(sessionStorage.getItem("pong.session")).toBeNull();
});

function setupMatch(id: string, first: Partial<GameState> = {}) {
  const lobby = setupLobby(id);
  const state = (change: Partial<GameState> = {}): GameState => ({
    ball: { x: 600, y: 400, vx: 600, vy: 0 },
    paddles: [
      { y: 200, target: 200 },
      { y: 600, target: 600 },
    ],
    scores: [0, 0],
    wait: 0,
    time: performance.now(),
    ...change,
  });
  const game = (change?: Partial<GameState>) =>
    lobby.handlers.game!(state(change));
  lobby.update([true, true], true);
  vi.advanceTimersByTime(4500);
  game(first);
  const moves = () =>
    lobby.socket.emit.mock.calls
      .filter(([event]) => event === "game:move")
      .map(([, target]) => target);
  return { ...lobby, game, moves };
}
const at = (s: string, axis = "y") => Number($(s).getAttribute(axis));
const message = () => $("#game-message").textContent;
const key = (type: string, code: string) =>
  document.dispatchEvent(new KeyboardEvent(type, { code, cancelable: true }));

test.each([
  ["host", 130, 530, 890, ["3", "7"]],
  ["guest", 530, 130, 290, ["7", "3"]],
])(
  "the %s plays on the left, against a mirrored field",
  (id, mine, theirs, ballX, scores) => {
    const { update } = setupMatch(id, {
      ball: { x: 900, y: 300, vx: 600, vy: 0 },
      scores: [3, 7],
      wait: 2.5,
    });
    expect(visibleScreens()).toEqual(["#game"]);
    expect([at("#my-paddle"), at("#other-paddle")]).toEqual([mine, theirs]);
    expect(at("#my-paddle", "x")).toBeLessThan(at("#other-paddle", "x"));
    expect([at("#ball", "x"), at("#ball")]).toEqual([ballX, 290]);
    expect(texts("#court text")).toEqual(scores);
    expect(message()).toBe("3");

    update([true, true], true);
    vi.advanceTimersByTime(5000);
    expect(visibleScreens()).toEqual(["#game"]);
  },
);

const menuView = () =>
  $("#game-menu").hidden
    ? null
    : [
        $("#game-hint").textContent,
        ...[...$("#game-menu").children].map((el) => el.textContent),
      ];

test.each([
  ["host", "You win!", "victory"],
  ["guest", "You lose", "defeat"],
])("the %s is asked for a rematch after the result", (id, result, sound) => {
  const { game, handlers, update, sfx, socket } = setupMatch(id);
  const ended = (ready = [false, false]) =>
    update(ready, false, undefined, true);
  const question = (status: string) => [status, "Rematch", "Lobby"];
  const mine = id === "host" ? [true, false] : [false, true];

  expect(sfx.startMusic).toHaveBeenLastCalledWith("match");
  sfx.startMusic.mockClear();
  sfx.stopMusic.mockClear();
  game({ scores: [9, 4] });
  vi.advanceTimersByTime(16);
  const heard = () =>
    ["point", "victory", "defeat"].filter((name) => plays(sfx, name));
  expect(heard()).toEqual(["point"]);
  sfx.play.mockClear();
  expect(menuView()).toBeNull();
  expect(sfx.stopMusic).not.toHaveBeenCalled();
  game({ scores: [10, 4] });
  expect(sfx.stopMusic).toHaveBeenCalledOnce();
  expect(menuView()).toEqual(question(""));
  ended();
  vi.advanceTimersByTime(5000);
  expect(visibleScreens()).toEqual(["#game"]);
  expect(message()).toBe(result);
  expect(heard()).toEqual([sound]);
  expect(plays(sfx, sound)).toBe(1);
  expect(sfx.startMusic).not.toHaveBeenCalled();
  expect(document.activeElement).toBe($("#game-confirm"));
  socket.emit.mockClear();
  key("keydown", "Escape");
  key("keydown", "KeyW");
  expect(document.activeElement).toBe($("#game-cancel"));
  expect(socket.emit).not.toHaveBeenCalled();

  for (const button of ["#game-confirm", "#game-cancel", "#game-confirm"]) {
    $(button).dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
    expect(document.activeElement).toBe($(button));
  }

  ended(mine.map((m) => !m));
  expect(menuView()).toEqual(question("Rematch?"));
  $("#game-confirm").click();
  expect(socket.emit).toHaveBeenLastCalledWith("game:rematch", true);
  ended(mine);
  expect(menuView()).toEqual(question("Waiting for your opponent..."));
  expect($<HTMLButtonElement>("#game-confirm").disabled).toBe(true);
  expect(document.activeElement).toBe($("#game-cancel"));

  update([true, true], true);
  game({ wait: 3 });
  expect(sfx.startMusic).toHaveBeenLastCalledWith("match");
  expect(visibleScreens()).toEqual(["#game"]);
  expect(menuView()).toBeNull();
  expect($("#game-hint").textContent).toBe("");
  expect(texts("#court text")).toEqual(["0", "0"]);
  expect(message()).toBe("3");
  key("keydown", "KeyW");
  expect(socket.emit).toHaveBeenLastCalledWith("game:move", 0, 0);

  game({ scores: [10, 0] });
  ended();
  expect($<HTMLButtonElement>("#game-confirm").disabled).toBe(false);
  $("#game-cancel").click();
  expect(socket.emit).toHaveBeenLastCalledWith("game:rematch", false);
  handlers["lobby:closed"]!("Your opponent declined the rematch.");
  expect(visibleScreens()).toEqual(["#modes"]);
  expect($("#menu-hint").textContent).toBe(
    "Your opponent declined the rematch.",
  );
  vi.advanceTimersByTime(100);
  expect(vi.getTimerCount()).toBe(0);
});

test("every serve counts 3, 2, 1, Go!", () => {
  const { game } = setupMatch("host", { wait: 3 });
  const shown = (change: Partial<GameState>) => {
    game(change);
    vi.advanceTimersByTime(16);
    return message();
  };
  for (const scores of [
    [0, 0],
    [0, 1],
    [1, 1],
  ] as [number, number][]) {
    const count = [3, 2, 1, 0].map((wait) => shown({ scores, wait }));
    expect(count).toEqual(["3", "2", "1", "Go!"]);
    vi.advanceTimersByTime(700);
    expect(message()).toBe("");
  }
});

test("ESC opens and closes the player's own menu while the match goes on", () => {
  const { game, handlers, moves, socket } = setupMatch("guest");
  expect(menuView()).toBeNull();

  key("keydown", "KeyS");
  vi.advanceTimersByTime(50);
  key("keydown", "Escape");
  expect(menuView()).toEqual(["", "Continue", "Exit"]);
  expect(document.activeElement).toBe($("#game-confirm"));
  expect(moves().at(-1)).toBeCloseTo(640);
  const sent = moves().length;
  key("keydown", "ArrowDown");
  expect(document.activeElement).toBe($("#game-cancel"));
  key("keydown", "KeyW");
  expect(document.activeElement).toBe($("#game-confirm"));
  expect(moves()).toHaveLength(sent);

  game({ ball: { x: 300, y: 400, vx: 600, vy: 0 }, scores: [1, 0] });
  vi.advanceTimersByTime(16);
  expect(menuView()).toEqual(["", "Continue", "Exit"]);
  expect(at("#ball", "x")).toBeLessThan(890);

  $("#game-confirm").click();
  expect(menuView()).toBeNull();
  expect(document.activeElement).toBe($("#game"));
  key("keydown", "Escape");
  key("keydown", "Escape");
  expect(menuView()).toBeNull();

  key("keydown", "Escape");
  handlers.connect!();
  expect(menuView()).toBeNull();
  expect(document.activeElement).toBe($("#game"));

  key("keydown", "Escape");
  $("#game-cancel").click();
  expect(socket.emit).toHaveBeenLastCalledWith("lobby:leave");
});

test.each<[string, [number, number]]>([
  ["scored", [1, 0]],
  ["conceded", [0, 1]],
])("a %s goal recenters the paddle until a new key press", (_, scores) => {
  const { game, socket } = setupMatch("host");
  key("keydown", "KeyW");
  vi.advanceTimersByTime(100);
  const center = { y: 400, target: 400 };
  game({ scores, wait: 3, paddles: [{ y: 390, target: 0 }, center] });
  document.dispatchEvent(
    new KeyboardEvent("keydown", { code: "KeyW", repeat: true }),
  );
  vi.advanceTimersByTime(100);
  expect([at("#my-paddle"), at("#other-paddle")]).toEqual([330, 330]);

  key("keyup", "KeyW");
  key("keydown", "KeyW");
  expect(socket.emit).toHaveBeenLastCalledWith("game:move", 0, 1);
  vi.advanceTimersByTime(100);
  expect(at("#my-paddle")).toBeLessThan(330);
});

test("ESC does nothing under the Connection Lost dialog", () => {
  const { update } = setupMatch("host");
  update([true, true], true, 1);
  vi.advanceTimersByTime(2500);
  expect(modalView()[0]).toBe(true);
  key("keydown", "Escape");
  expect($("#game-menu").hidden).toBe(true);
});

test("the intro plays music, then the collision, then the fight hit", () => {
  const { handlers, sfx, update } = setupLobby("host");
  update([true, true]);
  sfx.stopMusic.mockClear();
  update([true, true], true);
  expect(sfx.startMusic.mock.calls).toEqual([["intro"]]);
  vi.advanceTimersByTime(1800 + 599);
  expect(plays(sfx, "clash")).toBe(0);
  vi.advanceTimersByTime(1);
  expect([plays(sfx, "clash"), plays(sfx, "fight")]).toEqual([1, 0]);
  vi.advanceTimersByTime(300);
  expect([plays(sfx, "clash"), plays(sfx, "fight")]).toEqual([1, 1]);
  expect(sfx.stopMusic).not.toHaveBeenCalled();
  handlers["lobby:closed"]!("");
  expect(sfx.stopMusic).toHaveBeenCalled();
});

test("cancelling the intro stops its music and sounds", () => {
  const { sfx, update } = setupLobby("host");
  update([true, true], true);
  vi.advanceTimersByTime(2000);
  sfx.stopMusic.mockClear();
  update([false]);
  expect(sfx.stopMusic).toHaveBeenCalled();
  vi.advanceTimersByTime(5000);
  expect([plays(sfx, "clash"), plays(sfx, "fight")]).toEqual([0, 0]);
});

test("the last key held wins, and releasing or losing focus stops the paddle", () => {
  const { moves } = setupMatch("host");
  key("keydown", "ArrowDown");
  key("keydown", "ArrowDown");
  vi.advanceTimersByTime(100);
  expect(at("#my-paddle")).toBeGreaterThan(190);
  key("keydown", "KeyW");
  key("keyup", "KeyW");
  expect(moves()).toEqual([800, 0, 800]);
  key("keyup", "ArrowDown");
  const stopped = moves().at(-1);
  expect(stopped).toBeCloseTo(280);
  vi.advanceTimersByTime(100);
  expect(at("#my-paddle") + 70).toBeCloseTo(stopped);

  key("keydown", "KeyS");
  vi.advanceTimersByTime(50);
  window.dispatchEvent(new Event("blur"));
  expect(moves().at(-1)).toBeCloseTo(320);
  key("keyup", "KeyS");
  expect(moves()).toHaveLength(6);
});

test("the mouse does not move the paddle, and a reconnect resends its target", () => {
  const { moves, handlers, socket } = setupMatch("host");
  for (const type of ["pointerdown", "pointermove", "pointerup"])
    document.dispatchEvent(new PointerEvent(type, { clientY: 300 }));
  expect(moves()).toEqual([]);

  socket.connected = false;
  key("keydown", "KeyS");
  expect(moves()).toEqual([]);
  socket.connected = true;
  handlers.connect!();
  expect(moves()).toEqual([800]);
});

test("the ball is predicted, but never more than 0.3 s ahead", () => {
  const { game } = setupMatch("host");
  vi.advanceTimersByTime(160);
  expect(at("#ball", "x")).toBeGreaterThan(590 + 600 * 0.14);
  expect(at("#ball", "x")).toBeLessThanOrEqual(590 + 600 * 0.16 + 0.01);
  vi.advanceTimersByTime(2000);
  expect(at("#ball", "x")).toBeCloseTo(590 + 600 * 0.3);
  expect(texts("#court text")).toEqual(["0", "0"]);

  game({ ball: { x: 1195, y: 400, vx: 600, vy: 0 } });
  vi.advanceTimersByTime(500);
  expect(texts("#court text")).toEqual(["0", "0"]);
});

test("the prediction bounces off the player's own moved paddle", () => {
  const { sfx } = setupMatch("host", {
    ball: { x: 190, y: 300, vx: -600, vy: 0 },
  });
  key("keydown", "KeyS");
  vi.advanceTimersByTime(290);
  expect(plays(sfx, "hit")).toBe(1);
  expect(at("#ball", "x")).toBeGreaterThan(70);
});

test("a correction slides the ball, except after a point", () => {
  const { game } = setupMatch("host", {
    ball: { x: 600, y: 400, vx: 0, vy: 0 },
  });
  const ball = { x: 600, y: 500, vx: 0, vy: 0 };
  vi.advanceTimersByTime(32);
  game({ ball });
  vi.advanceTimersByTime(16);
  expect(at("#ball")).toBeGreaterThan(400);
  expect(at("#ball")).toBeLessThan(480);
  vi.advanceTimersByTime(80);
  expect(at("#ball")).toBeCloseTo(490, -1);

  game({ ball: { ...ball, y: 300 }, scores: [1, 0] });
  vi.advanceTimersByTime(16);
  expect(at("#ball")).toBe(290);
});

test("a refresh returns to the match and keeps the invite code", () => {
  sessionStorage.setItem("pong.session", "token");
  const { game, update } = setupMatch("host");
  expect(visibleScreens()).toEqual(["#game"]);
  game({ scores: [2, 10] });
  update([false, false]);
  $("#mask-code").click();
  expect($("#invite-code").textContent).toBe("048213");
});

test("leaving the match for the lobby or the menu stops its timers", () => {
  const { handlers, socket, sfx, update, game } = setupMatch("host");
  const pings = () =>
    socket.emit.mock.calls.filter(([event]) => event === "game:ping").length;
  vi.advanceTimersByTime(2000);
  expect(pings()).toBe(3);
  sfx.stopMusic.mockClear();
  update([false]);
  expect(sfx.stopMusic).toHaveBeenCalled();
  expect(visibleScreens()).toEqual(["#lobby"]);
  vi.advanceTimersByTime(5000);
  expect(vi.getTimerCount()).toBe(0);

  update([true, true], true);
  vi.advanceTimersByTime(4500);
  game();
  sfx.stopMusic.mockClear();
  handlers["lobby:closed"]!("");
  expect(sfx.stopMusic).toHaveBeenCalled();
  expect(visibleScreens()).toEqual(["#modes"]);
  vi.advanceTimersByTime(100);
  expect(vi.getTimerCount()).toBe(0);
});

test("music waits for the first key, and never starts after it was stopped", async () => {
  const sources: { start: () => void; stop: () => void }[] = [];
  const param = {
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
    setTargetAtTime() {},
  };
  class FakeNode {
    gain = param;
    start = vi.fn();
    stop = vi.fn();
    connect = (to: unknown) => to;
  }
  class FakeSource extends FakeNode {
    constructor() {
      super();
      sources.push(this);
    }
  }
  class FakeContext {
    currentTime = 0;
    sampleRate = 8000;
    destination = new FakeNode();
    resume = async () => {};
    startRendering = async () => ({});
  }
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal("OfflineAudioContext", FakeContext);
  vi.stubGlobal("OscillatorNode", FakeNode);
  vi.stubGlobal("GainNode", FakeNode);
  vi.stubGlobal("AudioBufferSourceNode", FakeSource);
  const settle = () => vi.advanceTimersByTimeAsync(0);

  const sfx = createSfx();
  sfx.startMusic("match");
  await settle();
  expect(sources).toHaveLength(0);
  dispatchEvent(new Event("keydown"));
  dispatchEvent(new Event("pointerdown"));
  await settle();
  expect(sources).toHaveLength(1);
  expect(sources[0]!.start).toHaveBeenCalledOnce();

  sfx.startMusic("intro");
  expect(sources[0]!.stop).toHaveBeenCalledOnce();
  sfx.stopMusic();
  await settle();
  expect(sources).toHaveLength(1);

  sfx.startMusic("intro");
  sfx.startMusic("match");
  await settle();
  expect(sources).toHaveLength(2);
});
