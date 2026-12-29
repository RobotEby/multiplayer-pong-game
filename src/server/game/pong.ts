export const COURT_W = 1200;
export const COURT_H = 800;
export const PADDLE_W = 20;
export const PADDLE_H = 140;
export const PADDLE_GAP = 40;
export const PADDLE_SPEED = 800;
export const BALL = 20;

const SERVE_SPEED = 600;
const MAX_SPEED = 1800;
const HIT_GAIN = 1.05;
const SERVE_ANGLE = Math.PI / 6;
const HIT_ANGLE = (50 * Math.PI) / 180;
const FACE = PADDLE_GAP + PADDLE_W + BALL / 2;
const LATE_STEP = 0.001;
const JUST_PAST_FACE = 0.001;

export const rules = { serveWait: 3, winScore: 10 };

export type Paddle = { y: number; target: number };
export type Game = {
  ball: { x: number; y: number; vx: number; vy: number };
  paddles: [Paddle, Paddle];
  scores: [number, number];
  wait: number;
};

const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));

export const newPaddle = (): Paddle => ({
  y: COURT_H / 2,
  target: COURT_H / 2,
});

function serve(game: Game, side: number) {
  const angle = (Math.random() * 2 - 1) * SERVE_ANGLE;
  game.ball = {
    x: COURT_W / 2,
    y: COURT_H / 2,
    vx: Math.cos(angle) * SERVE_SPEED * (side === 0 ? -1 : 1),
    vy: Math.sin(angle) * SERVE_SPEED,
  };
  game.paddles = [newPaddle(), newPaddle()];
  game.wait = rules.serveWait;
}

export function createGame(): Game {
  const game: Game = {
    ball: { x: 0, y: 0, vx: 0, vy: 0 },
    paddles: [newPaddle(), newPaddle()],
    scores: [0, 0],
    wait: 0,
  };
  serve(game, Math.random() < 0.5 ? 0 : 1);
  return game;
}

export const pointsPlayed = ({ scores }: Game) => scores[0] + scores[1];

export const winner = ({ scores }: Game) =>
  scores.findIndex((score) => score >= rules.winScore);

export function movePaddle(paddle: Paddle, dt: number) {
  const reach = PADDLE_SPEED * dt;
  const goal = clamp(paddle.target, PADDLE_H / 2, COURT_H - PADDLE_H / 2);
  paddle.y += clamp(goal - paddle.y, -reach, reach);
}

function timeTo(limit: number, position: number, velocity: number) {
  const t = (limit - position) / velocity;
  return t >= 0 ? t : Infinity;
}

function hitPaddle({ ball, paddles }: Game, side: 0 | 1) {
  const dy = ball.y - paddles[side].y;
  if (Math.abs(dy) > (PADDLE_H + BALL) / 2) return;
  const angle = clamp(dy / (PADDLE_H / 2), -1, 1) * HIT_ANGLE;
  const speed = Math.min(Math.hypot(ball.vx, ball.vy) * HIT_GAIN, MAX_SPEED);
  ball.vx = Math.cos(angle) * speed * (side === 0 ? 1 : -1);
  ball.vy = Math.sin(angle) * speed;
}

export function move(game: Game, dt: number) {
  const { ball, paddles } = game;
  const waited = Math.min(game.wait, dt);
  game.wait -= waited;
  for (const paddle of paddles) movePaddle(paddle, waited);

  let left = dt - waited;
  while (left > 0) {
    const side = ball.vx < 0 ? 0 : 1;
    const face = side === 0 ? FACE : COURT_W - FACE;
    const wall = ball.vy < 0 ? BALL / 2 : COURT_H - BALL / 2;
    const toFace = timeTo(face, ball.x, ball.vx);
    const toWall = timeTo(wall, ball.y, ball.vy);
    const past = side === 0 ? face - ball.x : ball.x - face;
    const beside = past > 0 && past <= PADDLE_W + BALL;
    const t = Math.min(left, toFace, toWall, beside ? LATE_STEP : Infinity);

    ball.x += ball.vx * t;
    ball.y += ball.vy * t;
    for (const paddle of paddles) movePaddle(paddle, t);
    left -= t;

    if (t === toWall) {
      ball.y = wall;
      ball.vy = -ball.vy;
    }
    if (t === toFace) ball.x = face + Math.sign(ball.vx) * JUST_PAST_FACE;
    if (t === toFace || beside) hitPaddle(game, side);
  }
}

export function update(game: Game, dt: number) {
  move(game, dt);
  const { x } = game.ball;
  if (x >= -BALL / 2 && x <= COURT_W + BALL / 2) return;
  const scorer = x < 0 ? 1 : 0;
  game.scores[scorer]++;
  serve(game, scorer);
  if (winner(game) >= 0) {
    game.ball.vx = game.ball.vy = 0;
    game.wait = 0;
  }
}
