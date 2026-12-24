import fastify from "fastify";
import authRoutes from "./routes/auth";
import { registerMCPServer } from "./mcp/server";
import registerMcpRestRoutes from "./routes/mcp-rest";
import { cors } from "./plugins/cors";
import { subscribeToOrder } from "./services/order-simulator";

async function main() {
  const app = fastify({
    logger: true,
    requestTimeout: 30000,
  });

  // CORS
  await app.register(cors);

  // Health check
  app.get("/health", async () => ({ status: "ok" }));

  // SSE order tracking endpoint
  app.get("/api/orders/:orderId/stream", async (req, reply) => {
    const { orderId } = req.params as { orderId: string };

    reply.header("Content-Type", "text/event-stream");
    reply.header("Cache-Control", "no-cache");
    reply.header("Connection", "keep-alive");
    reply.header("X-Accel-Buffering", "no");

    const res = reply.raw as any;

    // Send initial connection event
    res.write(`data: ${JSON.stringify({ type: "connected", orderId })}\n\n`);

    const unsubscribe = await subscribeToOrder(orderId, res);

    // Clean up on client disconnect
    req.raw.on("close", unsubscribe);
    req.raw.on("error", unsubscribe);

    // Return the response so Fastify doesn't close it
    return res;
  });

  // Auth routes (async Fastify plugin)
  await app.register(authRoutes);

  // MCP REST wrapper routes (async Fastify plugin)
  await app.register(registerMcpRestRoutes);

  // MCP server at /mcp (async)
  await registerMCPServer(app);

  const port = parseInt(process.env.PORT || "3001", 10);
  const host = process.env.HOST || "0.0.0.0";

  await app.listen({ port, host });
  console.log(`Twiggy API listening on http://${host}:${port}`);
  console.log(`MCP endpoint: http://${host}:${port}/mcp`);
  console.log(`Eval token:   http://${host}:${port}/api/eval/token`);
  console.log(`SSE tracking: http://${host}:${port}/api/orders/:orderId/stream`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
