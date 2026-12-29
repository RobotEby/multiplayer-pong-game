import type { Socket } from "socket.io-client";
import {
  BALL,
  COURT_H,
  COURT_W,
  move,
  movePaddle,
  newPaddle,
  PADDLE_H,
  pointsPlayed,
  winner,
  type Game,
} from "../../server/game/pong.ts";
import type { GameState } from "../../server/networking/lobbyState.ts";
import type { Sfx } from "../audio/sfx.ts";

const PING_MS = 1000;
const MAX_PREDICT_MS = 300;
const CLOCK_GAIN = 0.1;
const SLIDE_DECAY_MS = 20;
const GO_MS = 700;
const NO_SLIDE = { x: 0, y: 0 };
const KEY_TARGETS: Record<string, number> = {
  KeyW: 0,
  ArrowUp: 0,
  KeyS: COURT_H,
  ArrowDown: COURT_H,
};

export function initGame(screen: HTMLElement, sfx: Sfx, socket: Socket) {
  const $ = <T extends Element>(s: string) => screen.querySelector<T>(s)!;
  const gameEl = $<HTMLElement>("#game");
  const ballEl = $("#ball");
  const myPaddleEl = $("#my-paddle");
  const otherPaddleEl = $("#other-paddle");
  const myScore = $("#my-score");
  const otherScore = $("#other-score");
  const message = $("#game-message");
  const hint = $("#game-hint");
  const menu = $<HTMLElement>("#game-menu");
  const confirmButton = $<HTMLButtonElement>("#game-confirm");
  const cancelButton = $<HTMLButtonElement>("#game-cancel");

  let me: 0 | 1 = 0;
  let snapshot: GameState | undefined;
  let drawn: Game | undefined;
  let myPaddle = newPaddle();
  let movedAt = 0;
  let trail: { time: number; y: number }[] = [];
  let held: string[] = [];
  let menuOpen = false;
  let answers = { mine: false, theirs: false };
  let slide = NO_SLIDE;
  let framedAt = 0;
  let goUntil = 0;
  let clock = 0;
  let rtt = 0;
  let frameId = 0;
  let pingTimer: ReturnType<typeof setInterval> | undefined;

  const isOver = () => !!snapshot && winner(snapshot) >= 0;
  const isPlaying = () => !!snapshot && !isOver();

  function moveMine(now: number) {
    movePaddle(myPaddle, (now - movedAt) / 1000);
    movedAt = now;
    trail.push({ time: now, y: myPaddle.y });
  }

  function sendTarget() {
    if (!snapshot || isOver() || !socket.connected) return;
    socket.emit("game:move", myPaddle.target, pointsPlayed(snapshot));
  }

  function aim(target?: number) {
    if (!isPlaying()) return;
    moveMine(performance.now());
    myPaddle.target = target ?? myPaddle.y;
    sendTarget();
  }

  function releaseKeys() {
    held = [];
    aim();
  }

  function predict(state: GameState, now: number): Game {
    const game = structuredClone(state);
    const paddle = game.paddles[me];
    let t = state.time - clock;
    const end = Math.min(now, t + MAX_PREDICT_MS);
    for (const past of trail) {
      const until = Math.min(past.time, end);
      if (until <= t) continue;
      paddle.y = paddle.target = past.y;
      move(game, (until - t) / 1000);
      t = until;
    }
    paddle.y = myPaddle.y;
    return game;
  }

  function setText(el: Element, text: string) {
    if (el.textContent !== text) el.textContent = text;
  }

  function playSounds(from: Game, to: Game) {
    if (pointsPlayed(from) !== pointsPlayed(to)) {
      const won = winner(to);
      if (won < 0) sfx.play("point");
      else sfx.play(won === me ? "victory" : "defeat");
    } else if (from.ball.vx * to.ball.vx < 0) sfx.play("hit");
    else if (from.ball.vy * to.ball.vy < 0) sfx.play("wall");
  }

  function messageText(game: Game) {
    const won = winner(game);
    if (won >= 0) return won === me ? "You win!" : "You lose";
    const now = performance.now();
    if (game.wait > 0) {
      goUntil = now + GO_MS;
      return String(Math.ceil(game.wait));
    }
    return now < goUntil ? "Go!" : "";
  }

  function draw(game: Game) {
    if (drawn) playSounds(drawn, game);
    drawn = game;
    const { ball, paddles, scores } = game;
    const other = me === 0 ? 1 : 0;
    const x = ball.x + slide.x;
    ballEl.setAttribute("x", String((me === 0 ? x : COURT_W - x) - BALL / 2));
    ballEl.setAttribute("y", String(ball.y + slide.y - BALL / 2));
    myPaddleEl.setAttribute("y", String(paddles[me].y - PADDLE_H / 2));
    otherPaddleEl.setAttribute("y", String(paddles[other].y - PADDLE_H / 2));
    setText(myScore, String(scores[me]));
    setText(otherScore, String(scores[other]));
    setText(message, messageText(game));
  }

  function focus() {
    if (menu.hidden) gameEl.focus();
    else (confirmButton.disabled ? cancelButton : confirmButton).focus();
  }

  function hintText() {
    if (!isOver()) return "";
    if (answers.mine) return "Waiting for your opponent...";
    return answers.theirs ? "Rematch?" : "";
  }

  function renderMenu() {
    if (!snapshot) return;
    const over = isOver();
    const open = over || menuOpen;
    setText(hint, hintText());
    setText(confirmButton, over ? "Rematch" : "Continue");
    setText(cancelButton, over ? "Lobby" : "Exit");
    const answered = over && answers.mine;
    const changed = menu.hidden === open || confirmButton.disabled !== answered;
    confirmButton.disabled = answered;
    menu.hidden = !open;
    if (!changed) return;
    if (open) releaseKeys();
    focus();
  }

  function setMenuOpen(open: boolean) {
    menuOpen = open;
    renderMenu();
  }

  function setAnswers(mine: boolean, theirs: boolean) {
    answers = { mine, theirs };
    renderMenu();
  }

  function frame() {
    frameId = requestAnimationFrame(frame);
    const now = performance.now();
    const decay = Math.exp((framedAt - now) / SLIDE_DECAY_MS);
    slide = { x: slide.x * decay, y: slide.y * decay };
    framedAt = now;
    moveMine(now);
    draw(predict(snapshot!, now));
  }

  function ping() {
    if (!socket.connected) return;
    const sent = performance.now();
    socket.emit("game:ping", () => (rtt = performance.now() - sent));
  }

  function stopTimers() {
    cancelAnimationFrame(frameId);
    clearInterval(pingTimer);
  }

  function stop() {
    stopTimers();
    if (snapshot) sfx.stopMusic();
    snapshot = undefined;
    gameEl.hidden = true;
  }

  function start(player: 0 | 1, state: GameState) {
    stopTimers();
    me = player;
    snapshot = state;
    drawn = undefined;
    myPaddle = { ...state.paddles[me] };
    trail = [];
    held = [];
    menuOpen = false;
    answers = { mine: false, theirs: false };
    slide = NO_SLIDE;
    movedAt = framedAt = performance.now();
    clock = state.time + rtt / 2 - movedAt;
    gameEl.hidden = false;
    renderMenu();
    focus();
    ping();
    pingTimer = setInterval(ping, PING_MS);
    sfx.startMusic("match");
    frame();
  }

  function receive(state: GameState) {
    if (!snapshot) return;
    const now = performance.now();
    moveMine(now);
    const before = predict(snapshot, now).ball;
    const scored = pointsPlayed(snapshot) !== pointsPlayed(state);

    clock += (state.time + rtt / 2 - now - clock) * CLOCK_GAIN;
    snapshot = state;
    if (isOver()) {
      stopTimers();
      sfx.stopMusic();
      slide = NO_SLIDE;
      draw(state);
      renderMenu();
      return;
    }
    if (scored) {
      myPaddle = newPaddle();
      trail = [];
      held = [];
    }
    trail = trail.filter((past) => past.time > state.time - clock);
    const after = predict(state, now).ball;
    slide = scored
      ? NO_SLIDE
      : {
          x: slide.x + before.x - after.x,
          y: slide.y + before.y - after.y,
        };
  }

  socket.on("connect", () => {
    setMenuOpen(false);
    sendTarget();
  });

  document.addEventListener("keydown", (e) => {
    if (!snapshot || screen.inert) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === "Escape" && !e.repeat && isPlaying()) {
      sfx.play("confirm");
      setMenuOpen(!menuOpen);
      return;
    }
    if (!(e.code in KEY_TARGETS)) return;
    e.preventDefault();
    if (!menu.hidden) {
      if (e.repeat || confirmButton.disabled) return;
      const onConfirm = document.activeElement === confirmButton;
      (onConfirm ? cancelButton : confirmButton).focus();
      sfx.play("tick");
      return;
    }
    if (e.repeat || held.includes(e.code)) return;
    held.push(e.code);
    aim(KEY_TARGETS[e.code]);
  });
  document.addEventListener("keyup", (e) => {
    if (!held.includes(e.code)) return;
    held = held.filter((code) => code !== e.code);
    aim(KEY_TARGETS[held.at(-1) ?? ""]);
  });
  window.addEventListener("blur", releaseKeys);

  menu.addEventListener("pointermove", (e) => {
    const button = (e.target as Element).closest("button");
    if (button && button !== document.activeElement) button.focus();
  });
  confirmButton.addEventListener("click", () => {
    sfx.play("confirm");
    if (isOver()) socket.emit("game:rematch", true);
    else setMenuOpen(false);
  });
  cancelButton.addEventListener("click", () => {
    sfx.play("confirm");
    if (isOver()) socket.emit("game:rematch", false);
    else socket.emit("lobby:leave");
  });

  return { start, receive, stop, focus, isOver, setAnswers };
}
