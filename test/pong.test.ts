import { expect, test } from "vitest";
import {
  createGame,
  move,
  update,
  winner,
  type Game,
} from "../src/server/game/pong.ts";

const LEFT_FACE = 70;
const RIGHT_FACE = 1130;

function rally(ball: Partial<Game["ball"]>): Game {
  const game = createGame();
  game.wait = 0;
  game.ball = { x: 600, y: 400, vx: 0, vy: 0, ...ball };
  return game;
}
const speed = ({ ball }: Game) => Math.hypot(ball.vx, ball.vy);
const degrees = ({ ball }: Game) =>
  (Math.atan2(ball.vy, Math.abs(ball.vx)) * 180) / Math.PI;

test("walls reflect only the vertical speed", () => {
  const top = rally({ y: 30, vx: 100, vy: -400 });
  move(top, 0.1);
  expect(top.ball).toEqual({ x: 610, y: 30, vx: 100, vy: 400 });
  const bottom = rally({ y: 770, vx: 100, vy: 400 });
  move(bottom, 0.1);
  expect(bottom.ball).toEqual({ x: 610, y: 770, vx: 100, vy: -400 });
});

test.each([
  [0, 0],
  [35, 25],
  [-70, -50],
  [80, 50],
])("a contact %i from the paddle center leaves at %i degrees", (dy, angle) => {
  for (const [x, vx] of [
    [LEFT_FACE + 10, -600],
    [RIGHT_FACE - 10, 600],
  ] as const) {
    const game = rally({ x, y: 400 + dy, vx });
    move(game, 0.02);
    expect(Math.sign(game.ball.vx)).toBe(-Math.sign(vx));
    expect(degrees(game)).toBeCloseTo(angle);
    expect(speed(game)).toBeCloseTo(630);
  }
});

test("hits never push the ball over the top speed", () => {
  const game = rally({ x: LEFT_FACE + 10, vx: -1790 });
  move(game, 0.02);
  expect(speed(game)).toBeCloseTo(1800);
});

test("the fastest ball cannot skip a paddle in the longest step", () => {
  const game = rally({ x: LEFT_FACE + 1, vx: -1800 });
  move(game, 0.1);
  expect(game.ball.vx).toBe(1800);
  expect(game.ball.x).toBeGreaterThan(LEFT_FACE);

  const missed = rally({ x: LEFT_FACE + 1, y: 481, vx: -1800 });
  move(missed, 0.1);
  expect(missed.ball.vx).toBe(-1800);
});

const lateSave = (side: 0 | 1, from: -1 | 1, x: number) => {
  const game = rally({
    x: side === 0 ? x : 1200 - x,
    vx: side === 0 ? -600 : 600,
  });
  game.paddles[side] = { y: 400 + from * 100, target: 400 };
  return game;
};

test.each([
  [0, "above", -1],
  [0, "below", 1],
  [1, "above", -1],
  [1, "below", 1],
] as const)("paddle %i saves a late ball from %s", (side, _, from) => {
  const game = lateSave(side, from, LEFT_FACE - 1);
  move(game, 0.02);
  expect(Math.sign(game.ball.vx)).toBe(side === 0 ? -1 : 1);
  move(game, 0.01);
  expect(Math.sign(game.ball.vx)).toBe(side === 0 ? 1 : -1);
  expect(degrees(game)).toBeCloseTo(from * -50);
  expect(speed(game)).toBeCloseTo(630);
  for (let i = 0; i < 20; i++) move(game, 0.01);
  expect(speed(game)).toBeCloseTo(630);
});

test("a paddle that arrives behind the ball does not save it", () => {
  for (const side of [0, 1] as const) {
    const game = lateSave(side, -1, 40);
    for (let i = 0; i < 10; i++) update(game, 0.01);
    expect(game.scores[side === 0 ? 1 : 0]).toBe(1);
  }
});

test("a late save hardly depends on the length of the steps", () => {
  const play = (steps: number) => {
    const game = lateSave(0, -1, 90);
    game.paddles[0].y = 260;
    for (let i = 0; i < steps; i++) move(game, 0.1 / steps);
    return game.ball;
  };
  const [long, short] = [play(1), play(6)];
  expect(long.vx).toBeGreaterThan(0);
  expect(short.vx).toBeCloseTo(long.vx);
  expect(Math.abs(short.x - long.x)).toBeLessThan(2);
  expect(Math.abs(short.y - long.y)).toBeLessThan(2);
});

test("one long step matches many short ones", () => {
  const play = (steps: number) => {
    const game = rally({ x: 130, y: 60, vx: -900, vy: -700 });
    game.wait = 0.01;
    game.paddles[0] = { y: 140, target: 70 };
    for (let i = 0; i < steps; i++) move(game, 0.1 / steps);
    return game;
  };
  const [long, short] = [play(1), play(50)];
  expect(long.ball.vx).toBeGreaterThan(0);
  for (const key of ["x", "y", "vx", "vy"] as const)
    expect(long.ball[key]).toBeCloseTo(short.ball[key], 6);
});

test("paddles keep their top speed and stay on the court", () => {
  const game = createGame();
  game.paddles[0].target = -1e9;
  game.paddles[1].target = 410;
  move(game, 0.1);
  expect(game.paddles.map((p) => p.y)).toEqual([320, 410]);
  move(game, 5);
  expect(game.paddles[0].y).toBe(70);
  game.paddles[0].target = 1e9;
  move(game, 5);
  expect(game.paddles[0].y).toBe(730);
});

test("the serve waits, then leaves at 600 within 30 degrees", () => {
  for (let i = 0; i < 50; i++) {
    const game = createGame();
    expect(speed(game)).toBeCloseTo(600);
    expect(Math.abs(degrees(game))).toBeLessThanOrEqual(30);
    move(game, 2.9);
    expect(game.ball).toMatchObject({ x: 600, y: 400 });
    move(game, 0.2);
    expect(game.ball.x).not.toBe(600);
  }
});

test("only update scores, and the next serve goes to the scorer", () => {
  const game = rally({ x: 1200, vx: 600 });
  const center = { y: 400, target: 400 };
  const away = (): Game["paddles"] => [
    { y: 100, target: 0 },
    { y: 700, target: 800 },
  ];
  game.paddles = away();
  move(game, 0.05);
  expect(game.scores).toEqual([0, 0]);
  update(game, 0.001);
  expect(game.scores).toEqual([1, 0]);
  expect(game.ball).toMatchObject({ x: 600, y: 400 });
  expect(game.ball.vx).toBeLessThan(0);
  expect(game.wait).toBe(3);

  expect(game.paddles).toEqual([center, center]);

  Object.assign(game, { ball: { x: 0, y: 400, vx: -600, vy: 0 }, wait: 0 });
  game.paddles = away();
  update(game, 0.05);
  expect(game.scores).toEqual([1, 1]);
  expect(game.wait).toBe(3);
  expect(game.paddles).toEqual([center, center]);
  expect(game.ball.vx).toBeGreaterThan(0);
});

test("the tenth point wins and stops the ball", () => {
  const game = rally({ x: 0, vx: -600 });
  game.scores = [9, 9];
  expect(winner(game)).toBe(-1);
  update(game, 0.05);
  expect(game.scores).toEqual([9, 10]);
  expect(winner(game)).toBe(1);
  expect(speed(game)).toBe(0);
});
