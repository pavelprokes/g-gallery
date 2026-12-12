import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { loadAdminCaller } from "./caller";
import { findGrantForAccessToken } from "./oauth/token-grant";
import type { McpCaller } from "./types";

export type McpAuthResult =
  | { ok: true; caller: McpCaller }
  | { ok: false; status: 401 | 403; message: string; invalidToken: boolean };

const DEV_TOKEN_MIN_LENGTH = 32;

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function bearerToken(headers: Headers): string | null {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(headers.get("authorization") ?? "");
  return match?.[1] ?? null;
}

/**
 * The development token (docs/MCP.md §Development token): a static secret that
 * acts as `MCP_DEV_EMAIL`, for local work, E2E and previews without OAuth.
 * Never in production, whatever the environment says.
 */
function devTokenEmail(token: string): string | null {
  const devToken = process.env.MCP_DEV_TOKEN;
  const devEmail = process.env.MCP_DEV_EMAIL;
  if (process.env.VERCEL_ENV === "production") return null;
  if (!devToken || devToken.length < DEV_TOKEN_MIN_LENGTH || !devEmail) return null;
  return timingSafeEqual(digest(token), digest(devToken)) ? devEmail : null;
}

const SERVICE_TOKEN_MIN_LENGTH = 40;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Whether `token` is the one whose SHA-256 the environment variable `hashVariable` holds. */
function matchesHashedToken(token: string, hashVariable: string): boolean {
  const expected = process.env[hashVariable]?.trim().toLowerCase();
  if (!expected || !SHA256_HEX.test(expected)) return false;
  if (token.length < SERVICE_TOKEN_MIN_LENGTH) return false;
  return timingSafeEqual(digest(token), Buffer.from(expected, "hex"));
}

/**
 * The static tokens that work in production (docs/MCP.md §Service token,
 * §Agent token), for a client that cannot do the browser sign-in: an agent on
 * the photographer's own server. Only their SHA-256 lives in the environment,
 * so a leaked Vercel environment does not hand out a token. Both act as
 * `MCP_SERVICE_EMAIL`; the agent token (`MCP_AGENT_TOKEN_SHA256`) only reads.
 * It is checked first, so the same hash in both variables means less access,
 * never more.
 */
function staticTokenCaller(token: string): { email: string; readOnly: boolean } | null {
  const email = process.env.MCP_SERVICE_EMAIL;
  if (!email) return null;
  if (matchesHashedToken(token, "MCP_AGENT_TOKEN_SHA256")) return { email, readOnly: true };
  if (matchesHashedToken(token, "MCP_SERVICE_TOKEN_SHA256")) return { email, readOnly: false };
  return null;
}

export async function resolveMcpCaller(headers: Headers, issuer: string): Promise<McpAuthResult> {
  const token = bearerToken(headers);
  if (!token) {
    return {
      ok: false,
      status: 401,
      message: "Chybí přístupový token. Připojte se přihlášením Google účtem správce galerií.",
      invalidToken: false,
    };
  }
  const devEmail = devTokenEmail(token);
  const staticCaller = devEmail ? { email: devEmail, readOnly: false } : staticTokenCaller(token);
  const lookup = staticCaller
    ? { email: staticCaller.email }
    : await findGrantForAccessToken(token, issuer).then((grant) =>
        grant ? { id: grant.userId } : null,
      );
  if (!lookup) {
    return {
      ok: false,
      status: 401,
      message: "Přístupový token je neplatný nebo vypršel.",
      invalidToken: true,
    };
  }
  const caller = await loadAdminCaller(lookup);
  if (!caller) {
    return {
      ok: false,
      status: 403,
      message: "Účet nemá v galeriích roli správce.",
      invalidToken: false,
    };
  }
  return {
    ok: true,
    caller: {
      ...caller,
      origin: issuer,
      ...(staticCaller?.readOnly ? { readOnly: true as const } : {}),
    },
  };
}
