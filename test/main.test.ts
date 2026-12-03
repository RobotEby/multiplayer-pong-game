import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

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

function openWithClick() {
  $(".press-start").click();
  vi.runAllTimers();
}

test("initializes and opens the menu when storage access throws", async () => {
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("blocked", "SecurityError");
  });
  await import("../src/client/main.ts");
  openWithClick();
  expect($("#modes").hidden).toBe(false);
  expect(document.activeElement).toBe(modeButtons()[0]);
});

test("respects a stored reduce-motion preference", async () => {
  localStorage.setItem("pong.reduceMotion", "1");
  await import("../src/client/main.ts");
  expect(document.documentElement.classList.contains("reduce-motion")).toBe(
    true,
  );
});
