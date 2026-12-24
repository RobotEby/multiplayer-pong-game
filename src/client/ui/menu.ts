import type { Sfx } from "../audio/sfx.ts";

const FADE_MS = 180;
const MOVE_MS = 450;
const REVEAL_MS = 620;

export function initMenu(
  screen: HTMLElement,
  sfx: Sfx,
  onSelect: (mode: string) => void,
) {
  const title = screen.querySelector<HTMLElement>(".title")!;
  const pressStart = screen.querySelector<HTMLButtonElement>(".press-start")!;
  const nav = screen.querySelector<HTMLElement>("#modes")!;
  const buttons = [...nav.querySelectorAll("button")];

  let started = false;
  let armed = true;
  let silentFocus = false;

  const canStart = () => !started && screen.dataset.screen === "opening";

  const reduced = () =>
    document.documentElement.classList.contains("reduce-motion");

  function focusSilently(el: HTMLElement) {
    silentFocus = true;
    el.focus();
    silentFocus = false;
  }

  function restartClass(el: HTMLElement, cls: string) {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }

  function start() {
    if (!canStart()) return;
    started = true;
    sfx.play("start");
    if (reduced()) return showMenu();
    screen.classList.add("is-leaving");
    setTimeout(showMenu, FADE_MS);
  }

  function showMenu() {
    const before = title.getBoundingClientRect();
    screen.classList.remove("is-leaving");
    screen.dataset.screen = "menu";
    pressStart.hidden = true;
    nav.hidden = false;

    if (reduced()) {
      screen.animate([{ opacity: 0 }, { opacity: 1 }], 150);
    } else {
      const after = title.getBoundingClientRect();
      const dx = before.left - after.left;
      const dy = before.top - after.top;
      title.animate(
        [
          {
            transform: `translate(${dx}px, ${dy}px) scale(${before.width / after.width})`,
          },
          { transform: "none" },
        ],
        { duration: MOVE_MS, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }

    setTimeout(
      () => {
        nav.inert = false;
        focusSilently(buttons[0]!);
      },
      reduced() ? 0 : REVEAL_MS,
    );
  }

  screen.addEventListener("click", start);
  document.addEventListener("keydown", (e) => {
    if (canStart() && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      armed = false;
      start();
    }
  });
  document.addEventListener("keyup", () => setTimeout(() => (armed = true)));

  nav.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(i + step + buttons.length) % buttons.length]?.focus();
  });

  nav.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const btn = (e.target as Element).closest("button");
    if (btn && btn !== document.activeElement) btn.focus();
  });

  nav.addEventListener("focusin", () => {
    if (!silentFocus) sfx.play("tick");
  });

  nav.addEventListener("click", (e) => {
    const btn = (e.target as Element).closest("button");
    if (!btn || nav.inert || !armed) return;
    if (btn !== document.activeElement) focusSilently(btn);
    restartClass(btn, "pressed");
    sfx.play("confirm");
    onSelect(btn.value);
  });

  nav.addEventListener("animationend", (e) => {
    if (!e.pseudoElement) (e.target as HTMLElement).classList.remove("pressed");
  });

  document.addEventListener("mousedown", (e) => {
    if (!(e.target as Element).closest("button, input")) e.preventDefault();
  });
}
