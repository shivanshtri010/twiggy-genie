// Auth routes for Twiggy
// POST /api/eval/token - creates a fresh eval user with a profile

import { FastifyInstance } from "fastify";
import * as crypto from "crypto";
import {
  EvalTokenRequestSchema,
  EvalTokenResponseSchema,
  type EvalTokenRequest,
} from "@twiggy/shared";
import { prisma } from "../lib/prisma";
import { createAccessToken } from "../lib/auth";
import * as bcrypt from "bcryptjs";

export default async function authRoutes(app: FastifyInstance) {
  // POST /api/eval/token - creates a fresh eval user with a profile
  app.post(
    "/api/eval/token",
    async (request, reply) => {
      // Validate body with Zod
      const parseResult = EvalTokenRequestSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply.status(400).send({ error: "Invalid request body" });
      }
      const { diet, allergens, city, budget } = parseResult.data;

      // Create a fresh user
      const email = `eval_${crypto.randomBytes(8).toString("hex")}@twiggy.test`;
      const passwordHash = await bcrypt.hash(crypto.randomBytes(16).toString("hex"), 10);

      const user = await prisma.user.create({
        data: {
          email,
          passwordHash,
          city,
          diet,
          allergens: allergens,
          defaultBudgetPaise: budget ? budget * 100 : undefined, // rupees → paise
        },
      });

      // Fixed test location for the city (eval users)
      const cityCoords: Record<string, { lat: number; lon: number }> = {
        delhi: { lat: 28.6139, lon: 77.209 },
        mumbai: { lat: 19.076, lon: 72.8777 },
        bangalore: { lat: 12.9716, lon: 77.5946 },
        bengaluru: { lat: 12.9716, lon: 77.5946 },
        hyderabad: { lat: 17.385, lon: 78.4867 },
        chennai: { lat: 13.0827, lon: 80.2707 },
        pune: { lat: 18.5204, lon: 73.8567 },
      };
      const coords = cityCoords[city.toLowerCase()] || { lat: 28.6139, lon: 77.209 };

      await prisma.address.create({
        data: {
          userId: user.id,
          city,
          latitude: coords.lat,
          longitude: coords.lon,
          label: "default",
          isDefault: true,
        },
      });

      // Issue access token
      const token = await createAccessToken(user.id);

      return reply.send({ token });
    },
  );
}
