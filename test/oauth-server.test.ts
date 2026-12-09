import { describe, expect, it } from 'vitest';
import { isAllowedRedirectUri, redirectUriMatches } from '../src/oauth-server.js';
import {
  BASE,
  browserSignIn,
  call,
  CLIENT_REDIRECT,
  cookieOf,
  createServer,
  exchange,
  JIRA_SITE,
  MemoryOAuthStore,
  pkce,
  register,
  signIn,
  TEMPO_TOKEN,
  upstreamFake,
} from './oauth-fixtures.js';

function setup() {
  const store = new MemoryOAuthStore();
  const upstream = upstreamFake();
  const server = createServer(store, upstream.fetcher as unknown as typeof fetch);
  return { store, upstream, server };
}

function authorizeQuery(clientId: string, overrides: Record<string, string | null> = {}): string {
  const params: Record<string, string | null> = {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CLIENT_REDIRECT,
    code_challenge: pkce().challenge,
    code_challenge_method: 'S256',
    state: 'client-state',
    ...overrides,
  };
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== null) query.set(key, value);
  return query.toString();
}

describe('OAuth discovery', () => {
  it('AC-1: serves authorization server metadata for public PKCE clients with dynamic registration', async () => {
    const { server } = setup();
    const metadata = await (await call(server, '/.well-known/oauth-authorization-server')).json();
    expect(metadata).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/authorize`,
      token_endpoint: `${BASE}/token`,
      registration_endpoint: `${BASE}/register`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
    });
  });

  it('AC-1: serves protected resource metadata at the path-aware and root locations', async () => {
    const { server } = setup();
    for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
      const metadata = await (await call(server, path)).json();
      expect(metadata).toMatchObject({ resource: `${BASE}/mcp`, authorization_servers: [BASE] });
    }
  });

  it('AC-1: leaves unknown paths to the caller', async () => {
    const { server } = setup();
    await expect(server.handle(new Request(`${BASE}/elsewhere`))).resolves.toBeUndefined();
  });
});

describe('dynamic client registration', () => {
  it('AC-2: registers a public client and stores its redirect URIs', async () => {
    const { server, store } = setup();
    const clientId = await register(server, [CLIENT_REDIRECT, 'https://claude.ai/api/mcp/auth_callback']);
    expect(store.keys('client#')).toEqual([`client#${clientId}`]);
  });

  it.each([
    'https://claude.ai/api/mcp/auth_callback',
    'http://127.0.0.1:33418/callback',
    'http://localhost/callback',
    'http://[::1]:8080/cb',
    'cursor://anysphere.cursor-retrieval/oauth/callback',
  ])('AC-2: accepts redirect URI %s', (uri) => {
    expect(isAllowedRedirectUri(uri)).toBe(true);
  });

  it.each([
    'http://evil.example/callback',
    'https://claude.ai/callback#fragment',
    'javascript:alert(1)',
    'data:text/html,hi',
    'not a url',
  ])('AC-2: rejects redirect URI %s', (uri) => {
    expect(isAllowedRedirectUri(uri)).toBe(false);
  });

  it('AC-2: rejects registrations with disallowed redirect URIs or client secrets', async () => {
    const { server, store } = setup();
    for (const body of [
      { redirect_uris: ['http://evil.example/cb'] },
      { redirect_uris: [] },
      { redirect_uris: [CLIENT_REDIRECT], token_endpoint_auth_method: 'client_secret_basic' },
      { redirect_uris: [CLIENT_REDIRECT], grant_types: ['client_credentials'] },
    ]) {
      const response = await call(server, '/register', { method: 'POST', body: JSON.stringify(body) });
      expect(response.status).toBe(400);
    }
    expect(store.keys('client#')).toEqual([]);
  });

  it('AC-3: matches loopback redirects on any port but everything else exactly', () => {
    expect(redirectUriMatches('http://127.0.0.1/callback', 'http://127.0.0.1:51234/callback')).toBe(true);
    expect(redirectUriMatches('http://127.0.0.1:1/callback', 'http://127.0.0.1:2/other')).toBe(false);
    expect(redirectUriMatches('http://localhost:1/cb', 'http://127.0.0.1:1/cb')).toBe(false);
    expect(redirectUriMatches('https://claude.ai/cb', 'https://claude.ai/cb2')).toBe(false);
  });
});

describe('authorization flow', () => {
  it('AC-3: shows a consent page naming the client before any upstream redirect', async () => {
    const { server, upstream } = setup();
    const clientId = await register(server);
    const response = await call(server, `/authorize?${authorizeQuery(clientId)}`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const cookie = response.headers.getSetCookie()[0]!;
    expect(cookie).toMatch(/^__Host-mcp_flow=[\w-]+; Path=\/; Secure; HttpOnly; SameSite=Lax/);
    const html = await response.text();
    expect(html).toContain('Test &lt;Client&gt;');
    expect(html).toContain('127.0.0.1:33418');
    expect(upstream.fetcher).not.toHaveBeenCalled();
  });

  it('AC-3: refuses unknown clients and unregistered redirect URIs without redirecting', async () => {
    const { server } = setup();
    const clientId = await register(server);
    for (const query of [
      authorizeQuery('unknown'),
      authorizeQuery(clientId, { redirect_uri: 'https://evil.example/cb' }),
      authorizeQuery(clientId, { redirect_uri: null }),
    ]) {
      const response = await call(server, `/authorize?${query}`);
      expect(response.status).toBe(400);
      expect(response.headers.get('location')).toBeNull();
    }
  });

  it('AC-3: requires S256 PKCE and the MCP resource, reporting errors to the client', async () => {
    const { server } = setup();
    const clientId = await register(server);
    for (const [overrides, error] of [
      [{ code_challenge: null }, 'invalid_request'],
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
    ] as const) {
      const response = await call(server, `/authorize?${authorizeQuery(clientId, overrides)}`);
      expect(response.status).toBe(302);
      const location = new URL(response.headers.get('location')!);
      expect(location.origin + location.pathname).toBe(CLIENT_REDIRECT);
      expect(location.searchParams.get('error')).toBe(error);
      expect(location.searchParams.get('state')).toBe('client-state');
    }
  });

  it('AC-3: sends the user to Atlassian with offline access, then to Tempo, then back with a code', async () => {
    const { server, upstream } = setup();
    const { redirect, code } = await browserSignIn(server);

    expect(redirect.origin + redirect.pathname).toBe(CLIENT_REDIRECT);
    expect(code).toMatch(/^[\w-]{43}$/);
    expect(redirect.searchParams.get('state')).toBe('client-state');
    expect(redirect.searchParams.get('iss')).toBe(BASE);

    const [tokenCall] = upstream.fetcher.mock.calls;
    expect(tokenCall?.[0]).toBe('https://auth.atlassian.com/oauth/token');
    expect(JSON.parse(tokenCall?.[1]?.body as string)).toMatchObject({
      grant_type: 'authorization_code',
      client_id: 'atl-client',
      client_secret: 'atl-secret',
      code: 'atl-code',
      redirect_uri: `${BASE}/oauth/callback/atlassian`,
    });
    const tempoCall = upstream.fetcher.mock.calls.find(([url]) => url === TEMPO_TOKEN);
    expect(Object.fromEntries(new URLSearchParams(tempoCall?.[1]?.body as string))).toMatchObject({
      grant_type: 'authorization_code',
      client_id: 'tempo-client',
      client_secret: 'tempo-secret',
      code: 'tempo-code',
      redirect_uri: `${BASE}/oauth/callback/tempo`,
    });
  });

  it('AC-3: asks Atlassian for read:jira-user, read:jira-work and offline_access with consent', async () => {
    const { server } = setup();
    const clientId = await register(server);
    const consent = await call(server, `/authorize?${authorizeQuery(clientId)}`);
    const cookie = cookieOf(consent);
    const approved = await call(server, '/authorize', {
      method: 'POST',
      headers: { cookie },
      body: new URLSearchParams({ flow: cookie.split('=')[1]!, action: 'approve' }).toString(),
    });
    const atlassian = new URL(approved.headers.get('location')!);
    expect(atlassian.pathname).toBe('/authorize');
    expect(atlassian.searchParams.get('scope')).toBe('read:jira-user read:jira-work offline_access');
    expect(atlassian.searchParams.get('audience')).toBe('api.atlassian.com');
    expect(atlassian.searchParams.get('client_id')).toBe('atl-client');
    expect(atlassian.searchParams.get('redirect_uri')).toBe(`${BASE}/oauth/callback/atlassian`);
    expect(atlassian.searchParams.get('state')).toBe(cookie.split('=')[1]);
  });

  it('AC-3: rejects consent posted without the browser flow cookie', async () => {
    const { server } = setup();
    const clientId = await register(server);
    const consent = await call(server, `/authorize?${authorizeQuery(clientId)}`);
    const flowId = cookieOf(consent).split('=')[1]!;
    const response = await call(server, '/authorize', {
      method: 'POST',
      body: new URLSearchParams({ flow: flowId, action: 'approve' }).toString(),
    });
    expect(response.status).toBe(400);
    expect(response.headers.get('location')).toBeNull();
  });

  it('AC-3: returns access_denied when the user cancels at the consent page', async () => {
    const { server, store } = setup();
    const clientId = await register(server);
    const cookie = cookieOf(await call(server, `/authorize?${authorizeQuery(clientId)}`));
    const response = await call(server, '/authorize', {
      method: 'POST',
      headers: { cookie },
      body: new URLSearchParams({ flow: cookie.split('=')[1]!, action: 'deny' }).toString(),
    });
    const location = new URL(response.headers.get('location')!);
    expect(location.searchParams.get('error')).toBe('access_denied');
    expect(store.keys('flow#')).toEqual([]);
  });

  it('AC-3: rejects an Atlassian callback whose state does not match the browser cookie', async () => {
    const { server, upstream } = setup();
    const clientId = await register(server);
    const cookie = cookieOf(await call(server, `/authorize?${authorizeQuery(clientId)}`));
    await call(server, '/authorize', {
      method: 'POST',
      headers: { cookie },
      body: new URLSearchParams({ flow: cookie.split('=')[1]!, action: 'approve' }).toString(),
    });

    const forged = await call(server, '/oauth/callback/atlassian?code=x&state=attacker-flow', { headers: { cookie } });
    const noCookie = await call(server, `/oauth/callback/atlassian?code=x&state=${cookie.split('=')[1]}`);

    expect(forged.status).toBe(400);
    expect(noCookie.status).toBe(400);
    expect(upstream.fetcher).not.toHaveBeenCalled();
  });

  it('AC-3: denies sign-in when the Atlassian consent does not cover the configured Jira site', async () => {
    const { server, upstream, store } = setup();
    upstream.reply('https://api.atlassian.com/oauth/token/accessible-resources', () =>
      Response.json([{ id: 'other-cloud', url: 'https://other.atlassian.net' }]),
    );
    const clientId = await register(server);
    const cookie = cookieOf(await call(server, `/authorize?${authorizeQuery(clientId)}`));
    const flowId = cookie.split('=')[1]!;
    await call(server, '/authorize', {
      method: 'POST',
      headers: { cookie },
      body: new URLSearchParams({ flow: flowId, action: 'approve' }).toString(),
    });

    const response = await call(server, `/oauth/callback/atlassian?code=c&state=${flowId}`, { headers: { cookie } });

    const location = new URL(response.headers.get('location')!);
    expect(location.searchParams.get('error')).toBe('access_denied');
    expect(location.searchParams.get('error_description')).toContain(JIRA_SITE);
    expect(store.keys('grant#')).toEqual([]);
  });
});

describe('token endpoint', () => {
  it('AC-4: exchanges a code once, with PKCE, for rotating opaque tokens stored only as hashes', async () => {
    const { server, store } = setup();
    const { clientId, verifier, code } = await browserSignIn(server);
    const request = {
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: CLIENT_REDIRECT,
    };

    const first = await exchange(server, request);
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const tokens = (await first.json()) as Record<string, unknown>;
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600 });

    const replay = await exchange(server, request);
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error: 'invalid_grant' });

    const stored = JSON.stringify([...store.items.entries()]);
    expect(stored).not.toContain(tokens.access_token as string);
    expect(stored).not.toContain(tokens.refresh_token as string);
    expect(stored).not.toContain(code);
  });

  it.each([
    ['a wrong code_verifier', { code_verifier: pkce().verifier }],
    ['another client', { client_id: 'other-client' }],
    ['a different redirect_uri', { redirect_uri: 'http://127.0.0.1:1/other' }],
  ])('AC-4: rejects a code presented with %s', async (_label, override) => {
    const { server } = setup();
    const { clientId, verifier, code } = await browserSignIn(server);
    const response = await exchange(server, {
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: CLIENT_REDIRECT,
      ...override,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'invalid_grant' });
  });

  it('AC-4: rotates refresh tokens and refuses a reused one', async () => {
    const { server } = setup();
    const { refreshToken, clientId } = await signIn(server);
    const request = { grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken };

    const rotated = await exchange(server, request);
    expect(rotated.status).toBe(200);
    const next = (await rotated.json()) as { access_token: string; refresh_token: string };
    expect(next.refresh_token).not.toBe(refreshToken);
    await expect(server.verifier.verifyAccessToken(next.access_token)).resolves.toMatchObject({ clientId });

    const reused = await exchange(server, request);
    expect(reused.status).toBe(400);
  });

  it('AC-4: rejects unsupported grant types and requests without client_id', async () => {
    const { server } = setup();
    expect((await exchange(server, { grant_type: 'client_credentials', client_id: 'x' })).status).toBe(400);
    expect((await exchange(server, { grant_type: 'refresh_token', refresh_token: 'x' })).status).toBe(401);
  });
});

describe('upstream session', () => {
  it('AC-5: resolves an access token to the user’s Tempo token and Jira site through the Atlassian gateway', async () => {
    const { server } = setup();
    const { accessToken } = await signIn(server);
    const auth = await server.verifier.verifyAccessToken(accessToken);

    expect(auth.resource?.href).toBe(`${BASE}/mcp`);
    expect(auth.expiresAt).toBeGreaterThan(Date.now() / 1000);
    await expect(server.upstreamSession(String(auth.extra?.grantId))).resolves.toEqual({
      tempoAccessToken: 'tempo-access',
      jiraBaseUrl: 'https://api.atlassian.com/ex/jira/cloud-1',
      jiraAccessToken: 'atl-access',
    });
  });

  it('AC-5: refreshes an expiring Atlassian token and stores the rotated refresh token', async () => {
    const { server, store, upstream } = setup();
    const { accessToken } = await signIn(server);
    const grantId = String((await server.verifier.verifyAccessToken(accessToken)).extra?.grantId);
    const key = `grant#${grantId}`;
    const grant = (await store.get<{ atlassian: { expiresAt: number } }>(key))!;
    await store.put(key, { ...grant, atlassian: { ...grant.atlassian, expiresAt: 0 } }, 9_999_999_999);
    upstream.reply('https://auth.atlassian.com/oauth/token', () =>
      Response.json({ access_token: 'atl-access-2', refresh_token: 'atl-refresh-2', expires_in: 3600 }),
    );

    const session = await server.upstreamSession(grantId);

    expect(session?.jiraAccessToken).toBe('atl-access-2');
    const refreshCall = upstream.fetcher.mock.calls.at(-1)!;
    expect(JSON.parse(refreshCall[1]?.body as string)).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'atl-refresh',
    });
    expect(await store.get(key)).toMatchObject({ version: 2, atlassian: { refreshToken: 'atl-refresh-2' } });
  });

  it('AC-5: forgets the grant and asks for a new sign-in when the upstream refuses a refresh', async () => {
    const { server, store, upstream } = setup();
    const { accessToken } = await signIn(server);
    const grantId = String((await server.verifier.verifyAccessToken(accessToken)).extra?.grantId);
    const key = `grant#${grantId}`;
    const grant = (await store.get<{ tempo: { expiresAt: number } }>(key))!;
    await store.put(key, { ...grant, tempo: { ...grant.tempo, expiresAt: 0 } }, 9_999_999_999);
    upstream.reply(TEMPO_TOKEN, () => Response.json({ error: 'invalid_grant' }, { status: 400 }));

    await expect(server.upstreamSession(grantId)).resolves.toBeUndefined();
    expect(await store.get(key)).toBeUndefined();
  });

  it('AC-5: rejects unknown access tokens', async () => {
    const { server } = setup();
    await expect(server.verifier.verifyAccessToken('nope')).rejects.toThrow('Unknown or expired access token');
  });
});
