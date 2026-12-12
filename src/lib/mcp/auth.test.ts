import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loadAdminCaller = vi.hoisted(() => vi.fn());
const findGrantForAccessToken = vi.hoisted(() => vi.fn());

vi.mock("./caller", () => ({ loadAdminCaller }));
vi.mock("./oauth/token-grant", () => ({ findGrantForAccessToken }));

import { createHash } from "node:crypto";
import { resolveMcpCaller } from "./auth";

const ISSUER = "http://localhost:3000";
const DEV_TOKEN = "d".repeat(40);
const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` });
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

beforeEach(() => {
  vi.clearAllMocks();
  loadAdminCaller.mockResolvedValue({ userId: "user_1", email: "pavel@example.test" });
  findGrantForAccessToken.mockResolvedValue(null);
  vi.stubEnv("MCP_DEV_TOKEN", DEV_TOKEN);
  vi.stubEnv("MCP_DEV_EMAIL", "pavel@example.test");
  vi.stubEnv("VERCEL_ENV", "");
});

afterEach(() => vi.unstubAllEnvs());

describe("resolveMcpCaller", () => {
  it("asks for a token when there is none", async () => {
    expect(await resolveMcpCaller(new Headers(), ISSUER)).toMatchObject({
      ok: false,
      status: 401,
      invalidToken: false,
    });
  });

  it("accepts the development token as MCP_DEV_EMAIL, re-checking the admin role", async () => {
    const result = await resolveMcpCaller(bearer(DEV_TOKEN), ISSUER);
    expect(result).toEqual({
      ok: true,
      caller: { userId: "user_1", email: "pavel@example.test", origin: ISSUER },
    });
    expect(loadAdminCaller).toHaveBeenCalledWith({ email: "pavel@example.test" });
  });

  it("never accepts the development token in production, or a short one", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    expect(await resolveMcpCaller(bearer(DEV_TOKEN), ISSUER)).toMatchObject({
      status: 401,
      invalidToken: true,
    });

    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("MCP_DEV_TOKEN", "short");
    expect(await resolveMcpCaller(bearer("short"), ISSUER)).toMatchObject({ status: 401 });
  });

  it("accepts the service token by its SHA-256, in production too", async () => {
    const serviceToken = `ggs_${"s".repeat(40)}`;
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("MCP_SERVICE_TOKEN_SHA256", createHash("sha256").update(serviceToken).digest("hex"));
    vi.stubEnv("MCP_SERVICE_EMAIL", "pavel@example.test");

    expect((await resolveMcpCaller(bearer(serviceToken), ISSUER)).ok).toBe(true);
    expect(loadAdminCaller).toHaveBeenCalledWith({ email: "pavel@example.test" });
    expect(await resolveMcpCaller(bearer(`${serviceToken}x`), ISSUER)).toMatchObject({
      status: 401,
    });

    vi.stubEnv("MCP_SERVICE_TOKEN_SHA256", "not-a-hash");
    expect(await resolveMcpCaller(bearer(serviceToken), ISSUER)).toMatchObject({ status: 401 });
  });

  it("accepts the agent token by its SHA-256 as a read-only MCP_SERVICE_EMAIL", async () => {
    const agentToken = `gga_${"a".repeat(40)}`;
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("MCP_AGENT_TOKEN_SHA256", sha256(agentToken));
    vi.stubEnv("MCP_SERVICE_EMAIL", "pavel@example.test");

    expect(await resolveMcpCaller(bearer(agentToken), ISSUER)).toEqual({
      ok: true,
      caller: { userId: "user_1", email: "pavel@example.test", origin: ISSUER, readOnly: true },
    });
    expect(loadAdminCaller).toHaveBeenCalledWith({ email: "pavel@example.test" });
    expect(await resolveMcpCaller(bearer(`${agentToken}x`), ISSUER)).toMatchObject({
      status: 401,
    });

    vi.stubEnv("MCP_SERVICE_EMAIL", "");
    expect(await resolveMcpCaller(bearer(agentToken), ISSUER)).toMatchObject({ status: 401 });
  });

  it("keeps the service token full and the agent token read-only side by side", async () => {
    const serviceToken = `ggs_${"s".repeat(40)}`;
    const agentToken = `gga_${"a".repeat(40)}`;
    vi.stubEnv("MCP_SERVICE_TOKEN_SHA256", sha256(serviceToken));
    vi.stubEnv("MCP_AGENT_TOKEN_SHA256", sha256(agentToken));
    vi.stubEnv("MCP_SERVICE_EMAIL", "pavel@example.test");

    const service = await resolveMcpCaller(bearer(serviceToken), ISSUER);
    expect(service.ok && service.caller.readOnly).toBeFalsy();
    const agent = await resolveMcpCaller(bearer(agentToken), ISSUER);
    expect(agent.ok && agent.caller.readOnly).toBe(true);
  });

  it("gives the lesser access when both variables hold the same hash", async () => {
    const token = `ggs_${"s".repeat(40)}`;
    vi.stubEnv("MCP_SERVICE_TOKEN_SHA256", sha256(token));
    vi.stubEnv("MCP_AGENT_TOKEN_SHA256", sha256(token).toUpperCase());
    vi.stubEnv("MCP_SERVICE_EMAIL", "pavel@example.test");

    const result = await resolveMcpCaller(bearer(token), ISSUER);
    expect(result.ok && result.caller.readOnly).toBe(true);
  });

  it("never makes the development token or an OAuth grant read-only", async () => {
    vi.stubEnv("MCP_AGENT_TOKEN_SHA256", sha256(DEV_TOKEN));
    vi.stubEnv("MCP_SERVICE_EMAIL", "pavel@example.test");
    const dev = await resolveMcpCaller(bearer(DEV_TOKEN), ISSUER);
    expect(dev.ok && dev.caller.readOnly).toBeUndefined();

    findGrantForAccessToken.mockResolvedValue({ userId: "user_1" });
    const oauth = await resolveMcpCaller(bearer("gga_token"), ISSUER);
    expect(oauth.ok && oauth.caller.readOnly).toBeUndefined();
  });

  it("resolves an OAuth access token through its grant", async () => {
    findGrantForAccessToken.mockResolvedValue({ userId: "user_1" });
    const result = await resolveMcpCaller(bearer("gga_token"), ISSUER);
    expect(result.ok).toBe(true);
    expect(findGrantForAccessToken).toHaveBeenCalledWith("gga_token", ISSUER);
    expect(loadAdminCaller).toHaveBeenCalledWith({ id: "user_1" });
  });

  it("forbids a valid token whose account is no longer an admin", async () => {
    findGrantForAccessToken.mockResolvedValue({ userId: "user_1" });
    loadAdminCaller.mockResolvedValue(null);
    expect(await resolveMcpCaller(bearer("gga_token"), ISSUER)).toMatchObject({
      ok: false,
      status: 403,
    });
  });
});
