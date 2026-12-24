// REST wrapper endpoints for MCP tools (used by Genie web app)
// These bypass the MCP protocol and directly invoke tool handlers.

import { FastifyInstance } from "fastify";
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
} from "../mcp/tools";
import { verifyToken } from "../lib/auth";
import { prisma } from "../lib/prisma";

async function getMcpContext(token: string): Promise<McpContext | null> {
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

export default async function registerMcpRestRoutes(app: FastifyInstance) {
  const tools: Record<string, any> = {
    search_restaurants: searchRestaurantsTool,
    get_menu: getMenuTool,
    add_to_cart: addToCartTool,
    view_cart: viewCartTool,
    update_cart_item: updateCartItemTool,
    remove_from_cart: removeFromCartTool,
    clear_cart: clearCartTool,
    set_cart_constraints: setCartConstraintsTool,
    preview_order: previewOrderTool,
    place_order: placeOrderTool,
    track_order: trackOrderTool,
    cancel_order: cancelOrderTool,
  };

  // Generic MCP tool endpoint: POST /api/mcp/:toolName
  app.post<{ Params: { toolName: string } }>(
    "/api/mcp/:toolName",
    async (request, reply) => {
      const auth = request.headers.authorization;
      if (!auth) {
        return reply.status(401).send({ error: "Missing bearer token" });
      }

      const match = /^Bearer\s+(.+)$/i.exec(auth);
      if (!match) {
        return reply.status(401).send({ error: "Invalid authorization header" });
      }

      const ctx = await getMcpContext(match[1]);
      if (!ctx) {
        return reply.status(401).send({ error: "Invalid or expired token" });
      }

      const tool = tools[request.params.toolName];
      if (!tool) {
        return reply.status(404).send({ error: "Unknown tool" });
      }

      try {
        const result = await tool.handler(request.body as any, ctx);
        return reply.send(result);
      } catch (err: any) {
        // Try to parse structured error
        try {
          const parsed = JSON.parse(err.message);
          return reply.status(400).send(parsed);
        } catch {
          return reply.status(500).send({
            code: "INTERNAL_ERROR",
            message: err.message || "Unknown error",
          });
        }
      }
    },
  );
}
