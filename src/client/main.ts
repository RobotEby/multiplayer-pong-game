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
const socket = io({
  autoConnect: false,
  reconnectionDelayMax: 2000,
  timeout: 5000,
  transports: ["websocket", "polling"],
  tryAllTransports: true,
});
function dropAttempt() {
  const engine = socket.io.engine as typeof socket.io.engine | undefined;
  if (engine && !engine.id) engine.transport.close();
}
socket.io.on("error", dropAttempt);
socket.io.on("close", dropAttempt);
initMenu(screen, sfx, initLobby(screen, sfx, socket));
