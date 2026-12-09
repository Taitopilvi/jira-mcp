import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2, Context } from 'aws-lambda';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHandler } from '../src/app.js';
import { createServer, MemoryOAuthStore, pkce, upstreamFake } from './oauth-fixtures.js';

/**
 * AC-9 is a manual check against the deployed service with real Atlassian and Tempo apps. This test
 * runs the same journey in-process through the Lambda handler, the way a local MCP client such as
 * Claude Code does: it starts from only the MCP URL and follows every link the server returns. It
 * proves the server side of the journey is consistent; only the release proves the upstream apps.
 */
const ORIGIN = 'https://mcp.example.test';
const REDIRECT = 'http://127.0.0.1:41000/callback';

function event(
  method: string,
  url: string,
  init: { headers?: Record<string, string>; body?: string; cookies?: string[] } = {},
) {
  const { pathname, search } = new URL(url, ORIGIN);
  return {
    rawPath: pathname,
    rawQueryString: search.slice(1),
    headers: { host: 'mcp.example.test', ...init.headers },
    cookies: init.cookies,
    body: init.body,
    isBase64Encoded: false,
    requestContext: { http: { method }, domainName: 'mcp.example.test' },
  } as unknown as APIGatewayProxyEventV2;
}

function rpc(method: string, token?: string) {
  return event('POST', `${ORIGIN}/mcp`, {
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }),
  });
}

function rpcResult<T>(body: string): T {
  const json = body.trimStart().startsWith('{')
    ? body
    : body
        .split('\n')
        .find((line) => line.startsWith('data: '))!
        .slice(6);
  return (JSON.parse(json) as { result: T }).result;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('sign-in from a local MCP client', () => {
  it('CHG-4 AC-9: starts from only the URL, signs in through consent, Atlassian and Tempo, lists tools and refreshes', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-08T12:00:00Z') });
    const upstream = upstreamFake();
    const fetcher = upstream.fetcher as unknown as typeof fetch;
    const server = createServer(new MemoryOAuthStore(), fetcher);
    const handler = createHandler(() => server, fetcher);
    const invoke = async (e: APIGatewayProxyEventV2) =>
      (await handler(e, {} as Context, () => {})) as APIGatewayProxyStructuredResultV2;

    // 1. The first MCP request is challenged and points at the protected-resource metadata.
    const challenge = await invoke(rpc('tools/list'));
    expect(challenge.statusCode).toBe(401);
    const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge.headers!['www-authenticate'] as string)![1]!;
    const resource = JSON.parse((await invoke(event('GET', metadataUrl))).body!) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(resource.resource).toBe(`${ORIGIN}/mcp`);

    // 2. The authorization server metadata names the registration, authorize and token endpoints.
    const issuer = resource.authorization_servers[0]!;
    const as = JSON.parse((await invoke(event('GET', `${issuer}/.well-known/oauth-authorization-server`))).body!) as {
      registration_endpoint: string;
      authorization_endpoint: string;
      token_endpoint: string;
    };

    // 3. Dynamic registration with a loopback redirect, as Claude Code does.
    const registration = await invoke(
      event('POST', as.registration_endpoint, {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: 'Claude Code', redirect_uris: [REDIRECT] }),
      }),
    );
    expect(registration.statusCode).toBe(201);
    const clientId = (JSON.parse(registration.body!) as { client_id: string }).client_id;

    // 4. The browser: consent page, approve, Atlassian callback, Tempo callback, back to the client.
    const { verifier, challenge: codeChallenge } = pkce();
    const authorizeUrl = `${as.authorization_endpoint}?${new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state: 'cc-state',
      resource: resource.resource,
    })}`;
    const consent = await invoke(event('GET', authorizeUrl));
    expect(consent.statusCode).toBe(200);
    expect(consent.body).toContain('Claude Code');
    const cookie = consent.cookies![0]!.split(';')[0]!;
    const approve = await invoke(
      event('POST', as.authorization_endpoint, {
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        cookies: [cookie],
        body: new URLSearchParams({ flow: cookie.split('=')[1]!, action: 'approve' }).toString(),
      }),
    );
    const atlassian = new URL(approve.headers!.location as string);
    expect(atlassian.host).toBe('auth.atlassian.com');
    const atlassianCallback = new URL(atlassian.searchParams.get('redirect_uri')!);
    atlassianCallback.search = new URLSearchParams({
      code: 'atl-code',
      state: atlassian.searchParams.get('state')!,
    }).toString();
    const toTempo = await invoke(event('GET', atlassianCallback.href, { cookies: [cookie] }));
    const tempo = new URL(toTempo.headers!.location as string);
    const tempoCallback = new URL(tempo.searchParams.get('redirect_uri')!);
    tempoCallback.search = new URLSearchParams({ code: 'tempo-code' }).toString();
    const back = new URL(
      (await invoke(event('GET', tempoCallback.href, { cookies: [cookie] }))).headers!.location as string,
    );
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('cc-state');

    // 5. Token exchange, then the MCP request succeeds.
    const token = async (body: Record<string, string>) =>
      JSON.parse(
        (
          await invoke(
            event('POST', as.token_endpoint, {
              headers: { 'content-type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams(body).toString(),
            }),
          )
        ).body!,
      ) as { access_token: string; refresh_token: string; expires_in: number };
    const tokens = await token({
      grant_type: 'authorization_code',
      client_id: clientId,
      code: back.searchParams.get('code')!,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
    });
    const listed = await invoke(rpc('tools/list', tokens.access_token));
    expect(listed.statusCode).toBe(200);
    expect(rpcResult<{ tools: Array<{ name: string }> }>(listed.body!).tools.map((tool) => tool.name)).toContain(
      'get_worklogs',
    );

    // 6. After the access token expires the client is challenged, refreshes, and continues.
    vi.setSystemTime(Date.now() + (tokens.expires_in + 60) * 1000);
    expect((await invoke(rpc('tools/list', tokens.access_token))).statusCode).toBe(401);
    const refreshed = await token({
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: tokens.refresh_token,
    });
    expect((await invoke(rpc('tools/list', refreshed.access_token))).statusCode).toBe(200);
  });
});
