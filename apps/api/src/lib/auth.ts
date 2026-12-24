import * as crypto from "crypto";
import { prisma } from "./prisma";

export const TOKEN_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function generateToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export async function createAccessToken(userId: string): Promise<string> {
  const token = generateToken();
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + TOKEN_EXPIRY_MS);

  await prisma.accessToken.create({
    data: {
      tokenHash,
      userId,
      expiresAt,
    },
  });

  return token;
}

export async function verifyToken(token: string): Promise<{ userId: string } | null> {
  const tokenHash = hashToken(token);
  const accessToken = await prisma.accessToken.findUnique({
    where: { tokenHash },
    include: { user: true },
  });

  if (!accessToken) return null;
  if (accessToken.expiresAt < new Date()) return null;
  if (!accessToken.user) return null;

  return { userId: accessToken.userId };
}

export async function revokeToken(token: string): Promise<void> {
  const tokenHash = hashToken(token);
  await prisma.accessToken.deleteMany({ where: { tokenHash } });
}
