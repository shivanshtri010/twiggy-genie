// MCP Server for Twiggy
// Streamable HTTP transport at /mcp with bearer token auth per user.
// Uses @modelcontextprotocol/sdk v1 (McpServer + StreamableHTTPServerTransport).

import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  searchRestaurantsTool,
  getMenuTool,
  addToCartTool,
  viewCartTool,
  updateCartItemTool,
  removeFromCartTool,
  clearCartTool,
  setCartConstraintsTool,
  previewOrderTool,
  placeOrderTool,
  trackOrderTool,
  cancelOrderTool,
  McpContext,
} from "./tools";
import { verifyToken } from "../lib/auth";
import { prisma } from "../lib/prisma";
import * as crypto from "crypto";

/* ------------------------------------------------------------------ */
/*  Extract bearer token from request                                 */
/* ------------------------------------------------------------------ */

function getBearerToken(req: FastifyRequest): string | null {
  const auth = req.headers.authorization;
  if (!auth) return null;
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  return match ? match[1] : null;
}

/* ------------------------------------------------------------------ */
/*  Get user context from token                                       */
/* ------------------------------------------------------------------ */

async function getUserContext(token: string): Promise<McpContext | null> {
  const payload = await verifyToken(token);
  if (!payload) return null;

  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: { id: true, city: true },
  });

  if (!user) return null;

  const address = await prisma.address.findFirst({
    where: { userId: payload.userId, isDefault: true },
  });

  return {
    userId: payload.userId,
    userCity: user.city,
    userLat: address?.latitude ?? undefined,
    userLon: address?.longitude ?? undefined,
  };
}

/* ------------------------------------------------------------------ */
/*  Build MCP server with all tools (per user context)                */
/* ------------------------------------------------------------------ */

function buildMcpServer(ctx: McpContext): McpServer {
  const server = new McpServer({
    name: "twiggy",
    version: "1.0.0",
  });

  const tools = [
    searchRestaurantsTool,
    getMenuTool,
    addToCartTool,
    viewCartTool,
    updateCartItemTool,
    removeFromCartTool,
    clearCartTool,
    setCartConstraintsTool,
    previewOrderTool,
    placeOrderTool,
    trackOrderTool,
    cancelOrderTool,
  ];

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema as any,
      },
      async (input: unknown): Promise<CallToolResult> => {
        const result = await tool.handler(input as any, ctx);
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result,
        };
      },
    );
  }

  return server;
}

/* ------------------------------------------------------------------ */
/*  Transport registry (one per user)                                 */
/* ------------------------------------------------------------------ */

const transports = new Map<string, StreamableHTTPServerTransport>();

/* ------------------------------------------------------------------ */
/*  Register MCP routes on Fastify                                    */
/* ------------------------------------------------------------------ */

export function registerMCPServer(app: FastifyInstance) {
  // GET /mcp - SSE stream establishment
  app.get("/mcp", async (req: FastifyRequest, reply: FastifyReply) => {
    const token = getBearerToken(req);
    if (!token) {
      return reply.status(401).send({ error: "Missing bearer token" });
    }

    const ctx = await getUserContext(token);
    if (!ctx) {
      return reply.status(401).send({ error: "Invalid or expired token" });
    }

    // Close any existing transport for this user
    const existing = transports.get(ctx.userId);
    if (existing) {
      try { await existing.close(); } catch {}
      transports.delete(ctx.userId);
    }

    const server = buildMcpServer(ctx);

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onclose: () => {
        transports.delete(ctx.userId);
      },
    } as any);

    transports.set(ctx.userId, transport);

    await server.connect(transport);

    // Handle the request using Node.js HTTP objects
    await transport.handleRequest(
      req.raw as any,
      reply.raw as any,
    );
  });

  // POST /mcp - JSON-RPC messages
  app.post("/mcp", async (req: FastifyRequest, reply: FastifyReply) => {
    const token = getBearerToken(req);
    if (!token) {
      return reply.status(401).send({ error: "Missing bearer token" });
    }

    const ctx = await getUserContext(token);
    if (!ctx) {
      return reply.status(401).send({ error: "Invalid or expired token" });
    }

    const transport = transports.get(ctx.userId);
    if (!transport) {
      return reply.status(400).send({ error: "No active MCP session. Connect via GET /mcp first." });
    }

    await transport.handleRequest(
      req.raw as any,
      reply.raw as any,
    );
  });

  // DELETE /mcp - Close session
  app.delete("/mcp", async (req: FastifyRequest, reply: FastifyReply) => {
    const token = getBearerToken(req);
    if (!token) {
      return reply.status(401).send({ error: "Missing bearer token" });
    }

    const ctx = await getUserContext(token);
    if (!ctx) {
      return reply.status(401).send({ error: "Invalid or expired token" });
    }

    const transport = transports.get(ctx.userId);
    if (transport) {
      try { await transport.close(); } catch {}
      transports.delete(ctx.userId);
    }

    return reply.send({ ok: true });
  });
}
