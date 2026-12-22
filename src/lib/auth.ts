import 'server-only';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { db, schema } from '@/db';

export const SESSION_COOKIE = 'twiggy_session';
export const SESSION_TTL_DAYS = 30;

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

/** Creates a web session row. Returns the raw cookie token; only its SHA-256 hash is stored. */
export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  await db.insert(schema.sessions).values({ id: sha256Hex(token), userId, expiresAt });
  return { token, expiresAt };
}

export async function getUserBySessionToken(token: string | undefined | null) {
  if (!token) return null;
  const rows = await db
    .select({ user: schema.users, profile: schema.profiles })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .leftJoin(schema.profiles, eq(schema.profiles.userId, schema.users.id))
    .where(and(eq(schema.sessions.id, sha256Hex(token)), gt(schema.sessions.expiresAt, new Date())))
    .limit(1);
  return rows[0] ?? null;
}

export async function deleteSession(token: string | undefined | null) {
  if (!token) return;
  await db.delete(schema.sessions).where(eq(schema.sessions.id, sha256Hex(token)));
}

/** Opaque MCP bearer token (prefixed "twg_"). Only the hash is stored at rest. */
export async function createMcpToken(userId: string, label = 'default'): Promise<{ token: string; id: string }> {
  const token = `twg_${crypto.randomBytes(32).toString('hex')}`;
  const [row] = await db
    .insert(schema.mcpTokens)
    .values({ userId, tokenHash: sha256Hex(token), label })
    .returning({ id: schema.mcpTokens.id });
  return { token, id: row.id };
}

export async function getUserByBearerToken(authorizationHeader: string | null | undefined) {
  if (!authorizationHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  if (!match) return null;
  const raw = match[1].trim();
  if (!raw) return null;
  const rows = await db
    .select({ user: schema.users, profile: schema.profiles })
    .from(schema.mcpTokens)
    .innerJoin(schema.users, eq(schema.users.id, schema.mcpTokens.userId))
    .leftJoin(schema.profiles, eq(schema.profiles.userId, schema.users.id))
    .where(and(eq(schema.mcpTokens.tokenHash, sha256Hex(raw)), isNull(schema.mcpTokens.revokedAt)))
    .limit(1);
  return rows[0] ?? null;
}

export async function getUserByEmail(email: string) {
  const rows = await db.select().from(schema.users).where(eq(schema.users.email, email.toLowerCase())).limit(1);
  return rows[0] ?? null;
}
