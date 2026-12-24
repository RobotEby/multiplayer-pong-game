import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Socket } from "socket.io-client";
import { initLobby } from "../src/client/ui/lobby.ts";
import { initMenu } from "../src/client/ui/menu.ts";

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

function setup() {
  const sfx = { play: vi.fn() };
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
  modeButtons()[1]!.click();
  expect(sfx.play).toHaveBeenCalledWith("confirm");
  expect(modeButtons()[1]!.classList.contains("pressed")).toBe(true);
});

test("clicks are ignored while the transition keeps the menu inert", () => {
  const sfx = setup();
  $(".press-start").click();
  modeButtons()[0]!.click();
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
    sendBuffer: [] as unknown[],
    connect: vi.fn(),
    disconnect: vi.fn(),
    emit: vi.fn(),
    timeout: () => ({ emitWithAck }),
    on: (event: string, fn: () => void) => (handlers[event] = fn),
  };
  const sfx = { play: vi.fn() };
  const screen = $(".screen");
  initMenu(screen, sfx, initLobby(screen, sfx, socket as unknown as Socket));
  if (!sessionStorage.length) openWithClick();
  const update = (ready: boolean[], starting = false, missing?: number) =>
    handlers.lobby!({
      code: "048213",
      players: ready.map((r, i) => ({
        id: ["host", "guest"][i],
        ready: r,
        reconnectMs: i === missing ? 15_000 : null,
      })),
      starting,
    });
  return { handlers, emitWithAck, socket, sfx, update };
}
const texts = (s: string) =>
  [...document.querySelectorAll(s)].map((el) => el.textContent);

const visibleScreens = () =>
  ["#modes", "#join", "#loading", "#lobby"].filter((s) => !$(s).hidden);

test("Create Game shows the loading screen, then the lobby or the error", async () => {
  const { emitWithAck, socket, update } = setupLobby("host");
  emitWithAck.mockRejectedValueOnce(new Error("timeout"));
  modeButtons()[0]!.click();
  modeButtons()[0]!.click();
  expect(emitWithAck.mock.calls).toEqual([["lobby:create"]]);
  expect(visibleScreens()).toEqual(["#loading"]);
  expect(document.activeElement).toBe($("#loading"));
  await vi.runAllTimersAsync();
  expect(visibleScreens()).toEqual(["#modes"]);
  expect($("#menu-hint").textContent).toBe("Can't reach the server");
  expect(socket.disconnect).toHaveBeenCalled();

  emitWithAck.mockRejectedValueOnce(new Error("disconnected"));
  modeButtons()[0]!.click();
  update([false]);
  await vi.runAllTimersAsync();
  expect(visibleScreens()).toEqual(["#lobby"]);
});

test("Back cancels a pending create, and the next one starts at once", async () => {
  const { emitWithAck, socket } = setupLobby("host");
  let answerLate = (_: string) => {};
  emitWithAck.mockReturnValueOnce(new Promise((r) => (answerLate = r)));
  modeButtons()[0]!.click();
  socket.sendBuffer = ["lobby:create"];
  $("#cancel").click();
  expect(visibleScreens()).toEqual(["#modes"]);
  expect(socket.disconnect).toHaveBeenCalled();
  expect(socket.sendBuffer).toEqual([]);

  emitWithAck.mockReturnValueOnce(new Promise(() => {}));
  modeButtons()[0]!.click();
  expect(emitWithAck).toHaveBeenCalledTimes(2);
  answerLate("You are already in a lobby");
  await vi.runAllTimersAsync();
  expect(visibleScreens()).toEqual(["#loading"]);
});

test("Join Game replaces the menu and sends only the digits", async () => {
  const { emitWithAck, update } = setupLobby("guest");
  const input = $<HTMLInputElement>("#join-code");
  const form = $<HTMLFormElement>("#join");
  modeButtons()[1]!.click();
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

test("Back cancels a pending join and the screen reopens empty", async () => {
  const { emitWithAck, socket } = setupLobby("guest");
  const input = $<HTMLInputElement>("#join-code");
  let cancel = () => {};
  emitWithAck.mockReturnValueOnce(
    new Promise((_, reject) => (cancel = () => reject(new Error()))),
  );
  socket.disconnect.mockImplementation(() => cancel());
  modeButtons()[1]!.click();
  input.value = "048213";
  $<HTMLFormElement>("#join").requestSubmit();
  $("#back").click();
  await vi.runAllTimersAsync();
  expect(socket.disconnect).toHaveBeenCalled();
  expect($("#join").hidden).toBe(true);
  expect($("#modes").hidden).toBe(false);
  expect($("#menu-hint").textContent).toBe("");

  modeButtons()[1]!.click();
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
  update([false, false]);
  handlers.disconnect!();
  expect(modalView()[0]).toBe(false);
  vi.advanceTimersByTime(2500);
  const view = [true, "Connection Lost", "Reconnecting...", "", ""];
  expect(modalView()).toEqual(view);
  expect($("#modal button").hidden).toBe(true);
  update([false, false]);
  expect(modalView()[0]).toBe(false);

  handlers.disconnect!();
  vi.advanceTimersByTime(20_000);
  expect(modalView()[0]).toBe(false);
  expect($("#menu-hint").textContent).toBe("Connection lost");
  expect(sessionStorage.getItem("pong.session")).toBeNull();
  expect(socket.disconnect).toHaveBeenCalled();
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
