import { createHash, randomBytes } from 'node:crypto';
import { expect, vi } from 'vitest';
import { OAuthServer } from '../src/oauth-server.js';
import type { OAuthStore } from '../src/oauth-store.js';

/** In-memory {@link OAuthStore} with the same expiry and atomicity semantics as the DynamoDB one. */
export class MemoryOAuthStore implements OAuthStore {
  readonly items = new Map<string, { value: object; ttl: number }>();

  async get<T extends object>(key: string): Promise<T | undefined> {
    const item = this.items.get(key);
    if (!item || item.ttl <= Math.floor(Date.now() / 1000)) return undefined;
    return structuredClone(item.value) as T;
  }

  async put(key: string, value: object, expiresAt: number): Promise<void> {
    this.items.set(key, { value: structuredClone(value), ttl: expiresAt });
  }

  async putIfVersion(key: string, value: { version: number }, expiresAt: number, expected: number) {
    const current = this.items.get(key)?.value as { version?: number } | undefined;
    if (current?.version !== expected) return false;
    await this.put(key, value, expiresAt);
    return true;
  }

  async take<T extends object>(key: string): Promise<T | undefined> {
    const value = await this.get<T>(key);
    this.items.delete(key);
    return value;
  }

  async delete(key: string): Promise<void> {
    this.items.delete(key);
  }

  keys(prefix: string): string[] {
    return [...this.items.keys()].filter((key) => key.startsWith(prefix));
  }
}

export const BASE = 'https://mcp.example.test';
export const JIRA_SITE = 'https://example.atlassian.net';
export const TEMPO_AUTHORIZE = `${JIRA_SITE}/plugins/servlet/ac/io.tempo.jira/oauth-authorize/`;
export const TEMPO_TOKEN = 'https://api.tempo.io/oauth/token/';
export const CLIENT_REDIRECT = 'http://127.0.0.1:33418/callback';

export interface UpstreamFake {
  fetcher: ReturnType<typeof vi.fn>;
  /** Replaces the reply for requests whose URL starts with `prefix`. */
  reply(prefix: string, response: () => Response): void;
}

/** Fake Atlassian and Tempo endpoints that accept every code and refresh token. */
export function upstreamFake(): UpstreamFake {
  const replies = new Map<string, () => Response>([
    [
      'https://auth.atlassian.com/oauth/token',
      () => Response.json({ access_token: 'atl-access', refresh_token: 'atl-refresh', expires_in: 3600 }),
    ],
    [
      'https://api.atlassian.com/oauth/token/accessible-resources',
      () =>
        Response.json([
          { id: 'other-cloud', url: 'https://other.atlassian.net' },
          { id: 'cloud-1', url: `${JIRA_SITE}/` },
        ]),
    ],
    [
      TEMPO_TOKEN,
      () => Response.json({ access_token: 'tempo-access', refresh_token: 'tempo-refresh', expires_in: 5_184_000 }),
    ],
  ]);
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    const reply = [...replies.entries()].find(([prefix]) => url.startsWith(prefix))?.[1];
    if (!reply) throw new Error(`Unexpected upstream call to ${url}`);
    return reply();
  });
  return { fetcher, reply: (prefix, response) => replies.set(prefix, response) };
}

export function createServer(store: OAuthStore, fetcher: typeof fetch): OAuthServer {
  return new OAuthServer({
    store,
    fetcher,
    publicBaseUrl: BASE,
    jiraBaseUrl: JIRA_SITE,
    tempoAuthorizeUrl: TEMPO_AUTHORIZE,
    tempoTokenUrl: TEMPO_TOKEN,
    credentials: async () => ({
      atlassian: { clientId: 'atl-client', clientSecret: 'atl-secret' },
      tempo: { clientId: 'tempo-client', clientSecret: 'tempo-secret' },
    }),
  });
}

export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export async function call(server: OAuthServer, path: string, init: RequestInit = {}): Promise<Response> {
  const response = await server.handle(new Request(`${BASE}${path}`, init));
  if (!response) throw new Error(`${path} was not handled`);
  return response;
}

export async function register(server: OAuthServer, redirectUris = [CLIENT_REDIRECT]): Promise<string> {
  const response = await call(server, '/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Test <Client>', redirect_uris: redirectUris }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { client_id: string }).client_id;
}

export function cookieOf(response: Response): string {
  const cookie = response.headers.getSetCookie()[0];
  if (!cookie) throw new Error('no cookie set');
  return cookie.split(';')[0]!;
}

export interface SignIn {
  clientId: string;
  verifier: string;
  code: string;
  redirect: URL;
}

/** Runs the browser part of the sign-in: consent, Atlassian, Tempo. Returns the client's redirect. */
export async function browserSignIn(server: OAuthServer, redirectUri = CLIENT_REDIRECT): Promise<SignIn> {
  const clientId = await register(server);
  const { verifier, challenge } = pkce();
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'client-state',
    resource: `${BASE}/mcp`,
  });
  const consent = await call(server, `/authorize?${query}`);
  expect(consent.status).toBe(200);
  const cookie = cookieOf(consent);
  const flowId = cookie.split('=')[1]!;

  const approved = await call(server, '/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams({ flow: flowId, action: 'approve' }).toString(),
  });
  expect(approved.status).toBe(302);
  const atlassian = new URL(approved.headers.get('location')!);
  expect(atlassian.origin).toBe('https://auth.atlassian.com');

  const afterAtlassian = await call(
    server,
    `/oauth/callback/atlassian?code=atl-code&state=${atlassian.searchParams.get('state')}`,
    { headers: { cookie } },
  );
  expect(afterAtlassian.status).toBe(302);
  const tempo = new URL(afterAtlassian.headers.get('location')!);
  expect(tempo.href.startsWith(TEMPO_AUTHORIZE)).toBe(true);

  const afterTempo = await call(server, `/oauth/callback/tempo?code=tempo-code`, { headers: { cookie } });
  expect(afterTempo.status).toBe(302);
  const redirect = new URL(afterTempo.headers.get('location')!);
  return { clientId, verifier, code: redirect.searchParams.get('code') ?? '', redirect };
}

export async function exchange(server: OAuthServer, body: Record<string, string>): Promise<Response> {
  return call(server, '/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
}

export async function signIn(
  server: OAuthServer,
): Promise<{ accessToken: string; refreshToken: string; clientId: string }> {
  const { clientId, verifier, code } = await browserSignIn(server);
  const response = await exchange(server, {
    grant_type: 'authorization_code',
    client_id: clientId,
    code,
    code_verifier: verifier,
    redirect_uri: CLIENT_REDIRECT,
  });
  expect(response.status).toBe(200);
  const tokens = (await response.json()) as { access_token: string; refresh_token: string };
  return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token, clientId };
}
