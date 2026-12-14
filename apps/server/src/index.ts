import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { matchMaker, Server } from "colyseus";
import cors from "cors";
import express from "express";
import { ROOM_NAME, balance } from "@oksijen/shared";
import { BunkerRoom } from "./rooms/BunkerRoom";

export function createBunkerServer(reconnectSeconds = 15) {
  const app = express();
  const origins = (process.env.CORS_ORIGIN ?? "*").split(",").map(value => value.trim()).filter(Boolean);
  const wildcard = origins.includes("*");
  app.use(cors({ origin: wildcard ? "*" : origins }));
  // Colyseus handles matchmaking before Express.
  matchMaker.controller.getCorsHeaders = ({ headers: { origin } }) => ({
    "Access-Control-Allow-Origin": wildcard ? "*" : origin && origins.includes(origin) ? origin : "",
    Vary: "Origin",
  });
  app.get("/health", async (_request, response) => {
    try {
      const rooms = await matchMaker.query({ name: ROOM_NAME });
      response.json({
        ok: true, simulationHz: balance.simulation.hz,
        uptimeSeconds: Math.floor(process.uptime()), activeRooms: rooms.length,
      });
    } catch {
      response.status(503).json({ ok: false });
    }
  });
  const dist = resolve(__dirname, "../../client/dist");
  if (process.env.SERVE_CLIENT === "true" && existsSync(dist)) app.use(express.static(dist));

  const server = createServer(app);
  const transport = new WebSocketTransport({
    server,
    verifyClient: ({ origin }: { origin: string }) => !origin || wildcard || origins.includes(origin),
  });
  const game = new Server({ transport, gracefullyShutdown: false });
  game.define(ROOM_NAME, BunkerRoom, { reconnectSeconds });
  return { game, server };
}

if (require.main === module) {
  const port = Number(process.env.PORT ?? 2567);
  const { game } = createBunkerServer();
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    void game.gracefullyShutdown(true);
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  game.listen(port).then(() => console.log(`Bunker listening on port ${port}`)).catch((error: unknown) => {
    console.error(error);
    void game.gracefullyShutdown(true, error instanceof Error ? error : new Error(String(error)));
  });
}
