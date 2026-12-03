/// <reference types="vite/client" />
import "./styles/base.css";
import "./styles/opening.css";
import "./styles/menu.css";
import { createSfx } from "./audio/sfx.ts";
import { initMenu } from "./ui/menu.ts";

let stored: string | null = null;
try {
  stored = localStorage.getItem("pong.reduceMotion");
} catch {}
const reduceMotion =
  stored === null
    ? matchMedia("(prefers-reduced-motion: reduce)").matches
    : stored === "1";
document.documentElement.classList.toggle("reduce-motion", reduceMotion);

initMenu(document.querySelector<HTMLElement>(".screen")!, createSfx());
