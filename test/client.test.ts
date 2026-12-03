import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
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
  localStorage.clear();
});

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;
const modeButtons = () => [
  ...document.querySelectorAll<HTMLButtonElement>("#modes button"),
];

function setup() {
  const sfx = { play: vi.fn() };
  initMenu($(".screen"), sfx);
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
