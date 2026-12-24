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
    connect: vi.fn(),
    emit: vi.fn(),
    timeout: () => ({ emitWithAck }),
    on: (event: string, fn: () => void) => (handlers[event] = fn),
  };
  const sfx = { play: vi.fn() };
  const screen = $(".screen");
  initMenu(screen, sfx, initLobby(screen, sfx, socket as unknown as Socket));
  openWithClick();
  const update = (ready: boolean[], starting = false) =>
    handlers.lobby!({
      code: "048213",
      players: ready.map((r, i) => ({ id: ["host", "guest"][i], ready: r })),
      starting,
    });
  return { handlers, emitWithAck, socket, update };
}
const texts = (s: string) =>
  [...document.querySelectorAll(s)].map((el) => el.textContent);

test("Create Game asks for one lobby per pending click and shows errors", async () => {
  const { emitWithAck } = setupLobby("host");
  emitWithAck.mockRejectedValueOnce(new Error("timeout"));
  modeButtons()[0]!.click();
  modeButtons()[0]!.click();
  expect(emitWithAck.mock.calls).toEqual([["lobby:create"]]);
  await vi.runAllTimersAsync();
  expect($("#menu-hint").textContent).toBe("Can't reach the server");
});

test("Join Game sends the typed code", () => {
  const { emitWithAck } = setupLobby("guest");
  modeButtons()[1]!.click();
  expect(document.activeElement).toBe($("#join-code"));
  $<HTMLInputElement>("#join-code").value = "048213";
  $("#join .btn").click();
  expect(emitWithAck.mock.calls).toEqual([["lobby:join", "048213"]]);
});

test("the host can start only when both are ready", () => {
  const { update, socket } = setupLobby("host");
  const start = $<HTMLButtonElement>("#start");
  const view = () => [start.disabled, $("#start-status").textContent];

  update([false]);
  expect($("#lobby").hidden).toBe(false);
  expect($("#modes").hidden).toBe(true);
  expect(document.activeElement).toBe($("#lobby"));
  expect(texts(".name")).toEqual(["You", "Awaiting Player..."]);
  expect($("#kick").hidden).toBe(true);
  expect(view()).toEqual([true, ""]);
  expect($("#ready").textContent).toBe("Ready");

  update([true, false]);
  expect($("#ready").textContent).toBe("Cancel");
  expect(texts(".name")).toEqual(["You", "Player 2"]);
  expect(texts(".status")).toEqual(["Ready", "Not ready"]);
  expect($("#kick").hidden).toBe(false);
  expect(view()).toEqual([true, ""]);

  update([false, true]);
  expect($("#ready").textContent).toBe("Ready");
  expect(view()).toEqual([true, ""]);
  update([true, true]);
  expect(view()).toEqual([false, ""]);
  start.click();
  expect(socket.emit).toHaveBeenCalledWith("lobby:start");
  update([true, true], true);
  expect($("#start-status").textContent).toBe("Starting...");
  expect(start.hidden).toBe(true);
});

test("the guest gets no start or kick button", () => {
  const { update } = setupLobby("guest");
  update([true, true]);
  expect(texts(".name")).toEqual(["Player 1", "You"]);
  expect($("#start").hidden).toBe(true);
  expect($("#kick").hidden).toBe(true);
  expect($("#start-status").textContent).toBe("");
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
  expect($("#copy-status").textContent).toBe("Copied!");
  await vi.runAllTimersAsync();
  expect($("#copy-status").textContent).toBe("");

  vi.stubGlobal("navigator", {});
  $("#copy-code").click();
  await vi.advanceTimersByTimeAsync(0);
  expect($("#copy-status").textContent).toBe("Can't copy");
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
