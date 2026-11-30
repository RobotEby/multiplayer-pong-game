import { createServer } from "node:http";
import { app } from "./app.ts";
import { createSocketServer } from "./networking/socketServer.ts";

const SHUTDOWN_TIMEOUT_MS = 10_000;

const rawPort = process.env.PORT ?? "3000";
const port = Number(rawPort);
if (!/^\d+$/.test(rawPort) || port > 65535) {
  console.error(
    `Invalid PORT "${rawPort}": expected an integer from 0 to 65535.`,
  );
  process.exit(1);
}

const httpServer = createServer(app);
const io = createSocketServer(httpServer);

httpServer.on("error", (err: NodeJS.ErrnoException) => {
  const hint =
    err.code === "EADDRINUSE" ? ` Port ${port} is already in use.` : "";
  console.error(`HTTP server error:${hint}`, err.message);
  process.exit(1);
});

httpServer.listen(port, () => {
  const address = httpServer.address();
  const actualPort =
    typeof address === "object" && address ? address.port : port;
  console.log(`Server listening on http://localhost:${actualPort}`);
});

let shuttingDown = false;

function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down...`);

  setTimeout(() => {
    console.error(
      `Shutdown did not finish within ${SHUTDOWN_TIMEOUT_MS} ms, forcing exit.`,
    );
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  io.close((err) => {
    if (err) {
      console.error("Error while closing the server:", err.message);
      process.exit(1);
    }
    console.log("Server closed.");
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
