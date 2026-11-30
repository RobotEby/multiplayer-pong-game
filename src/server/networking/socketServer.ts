import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";

export function createSocketServer(httpServer: HttpServer) {
  const io = new Server(httpServer, { transports: ["websocket"] });

  io.on("connection", (socket) => {
    console.log(`Socket connected: ${socket.id}`);
    socket.on("disconnect", (reason) => {
      console.log(`Socket disconnected: ${socket.id} (${reason})`);
    });
  });

  return io;
}
