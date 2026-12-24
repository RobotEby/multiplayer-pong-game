/// <reference types="vite/client" />
import "./styles/base.css";
import "./styles/opening.css";
import "./styles/menu.css";
import "./styles/lobby.css";
import { io } from "socket.io-client";
import { createSfx } from "./audio/sfx.ts";
import { initLobby } from "./ui/lobby.ts";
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

const screen = document.querySelector<HTMLElement>(".screen")!;
const sfx = createSfx();
initMenu(screen, sfx, initLobby(screen, sfx, io({ autoConnect: false })));
