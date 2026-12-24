import { FastifyPluginAsync } from "fastify";
import { fastifyCors, type FastifyCorsOptions } from "@fastify/cors";

const cors: FastifyPluginAsync = async (app) => {
  await app.register(fastifyCors, {
    origin: process.env.CORS_ORIGIN || "*",
    methods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "mcp-session-id"],
    credentials: true,
  } as FastifyCorsOptions);
};

export { cors };
