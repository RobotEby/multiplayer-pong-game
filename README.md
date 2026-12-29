# Multiplayer Pong

Online Pong for two players in the browser. One player creates a room, the other joins with a six-digit code, and the first to 10 points wins. The server runs the match, and each browser simulates the same physics slightly ahead so the ball and paddles stay responsive on a slow connection.

![A match seen by one player: the countdown, a rally and a point](public/assets/images/match.gif)

[Play it here](https://multiplayer-pong-game-6fde.onrender.com). The first visit can take about a minute while the server wakes up. You need a keyboard: `W`/`S` or the arrow keys move the paddle, and `Esc` opens the match menu.

## Features

- Private rooms with a ready check. The host can kick the guest, and the guest becomes host if the host leaves.
- Reconnection after a reload or a dropped connection. The ball is held for up to 15 seconds while the player returns.
- Rematches when both players accept.
- Music and sound effects synthesized in the browser, with no audio files.
- Joining is blocked for one minute after three wrong room codes from the same IP address.

## Technologies

- **TypeScript** on both sides. In development, Node runs the server's `.ts` files directly, with no build step.
- **Socket.IO** for rooms and match traffic, on the same port as **Express**, which serves the built client.
- **Vite** for the client, which uses plain DOM and SVG with no UI framework.
- **Vitest** for tests, with jsdom for the interface.

## Setup

You need Node.js 24.15 or a later 24.x release.

```bash
git clone https://github.com/RobotEby/multiplayer-pong-game.git
cd multiplayer-pong-game
npm ci
npm run dev
```

Open http://localhost:5173 in two windows to play both sides.

To run the production version, build it first:

```bash
npm run build
npm start
```

Then open http://localhost:3000.

No environment variables are required. Two are read if present:

| Variable | Default | Effect |
|---|---|---|
| `PORT` | `3000` | Port of the game server. The Vite dev proxy follows it. |
| `RENDER` | unset | Set by Render. Makes the wrong-code limit use the player's address from the `cf-connecting-ip` header. Leave it unset elsewhere, because that header can be faked. |

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Runs the Vite client and the server together, both reloading on changes |
| `npm run check` | Type-checks the server, builds the client and runs all tests. Use it before opening a pull request |
| `npm test` | Builds the client, then runs all tests. The build comes first because the server tests request the built files |
| `npm run test:watch` | Builds the client once, then reruns tests on changes |
| `npm run typecheck` | Type-checks the client and the server without building |
| `npm run build` | Builds both into `dist/` |
| `npm start` | Runs the built server, which also serves the built client. Needs `npm run build` first |

## Architecture

```mermaid
sequenceDiagram
    participant H as Host browser
    participant S as Server
    participant G as Guest browser
    H->>S: lobby:create
    G->>S: lobby:join (code)
    S-->>H: lobby (room state)
    S-->>G: lobby (room state)
    H->>S: lobby:start, once both are ready
    par 60 times per second
        S-->>H: game (ball, paddles, scores)
        S-->>G: game (ball, paddles, scores)
    and when a player presses or releases a key
        H->>S: game:move (paddle target)
        G->>S: game:move (paddle target)
    end
```

[`socketServer.ts`](src/server/networking/socketServer.ts) holds the rooms and runs one timer per match. [`lobby.ts`](src/client/ui/lobby.ts) turns `lobby` events into screens and passes `game` events to [`game.ts`](src/client/ui/game.ts), which predicts and draws the match. Both sides import the physics from [`pong.ts`](src/server/game/pong.ts).

Some decisions that are easy to miss in the code:

- **The client never decides a point.** It predicts with `move()`, while only the server calls `update()`, which also scores. Prediction stops 300 ms after the last server state, and corrections are smoothed over a few frames.
- **Clients send where the paddle should go, not where it is.** The server moves it at a fixed speed, so a modified client cannot teleport its paddle.
- **Each move includes the number of points played.** The server drops moves sent before the latest point, so a late message cannot move a paddle that was just reset.
- **Physics advances from impact to impact, not in fixed steps.** A fast ball cannot pass through a paddle between ticks, and the client and server agree even though their frame lengths differ.
- **Match states can be dropped, except the last.** They are sent as volatile messages because a newer one always follows. The winning state is sent reliably.
- **Both players see themselves on the left.** The server has one court, and the guest's browser mirrors it.
- **Rooms live in the server's memory.** There is no database, so the game runs as a single process. A token in `sessionStorage` returns a player to their room.

## Directory structure

```text
index.html                  Markup for every screen
vite.config.ts              Dev proxy, client build and test projects
public/assets/              Silkscreen font and player avatar
src/
  client/
    main.ts                 Entry point: creates the socket, menu and lobby
    ui/
      menu.ts               Opening screen and main menu
      lobby.ts              Rooms, screen changes and reconnection
      game.ts               Input, prediction and drawing
      modal.ts              Connection-lost dialog
    audio/sfx.ts            Sound effects and music
    styles/                 Shared base styles, then opening, menu, lobby and match
  server/
    server.ts               Entry point: port, startup and shutdown
    app.ts                  Express app and static files
    api/routes.ts           GET /health
    game/pong.ts            Rules and physics, shared with the client
    networking/
      socketServer.ts       Rooms, sessions and the match loop
      lobbyState.ts         Types of the states sent to clients
test/
  pong.test.ts              Physics and scoring
  server.test.ts            HTTP and Socket.IO, using real connections
  client.test.ts            Menu, lobby and match in jsdom
  main.test.ts              Client startup and stored preferences
```

## License

[MIT](LICENSE). The Silkscreen font has its own license, the [SIL Open Font License 1.1](public/assets/fonts/OFL.txt).
