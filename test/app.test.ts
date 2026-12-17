import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2, Context } from 'aws-lambda';
import { describe, expect, it, vi } from 'vitest';
import { createHandler } from '../src/app.js';
import { BASE, createServer, MemoryOAuthStore, signIn, upstreamFake } from './oauth-fixtures.js';

interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

const deleteWorklog: ToolCall = { name: 'delete_worklog', arguments: { tempoWorklogId: 42, confirm: true } };
const getIssues: ToolCall = { name: 'get_issues', arguments: { query: 'PROJ-1' } };

function apiEvent(
  method: string,
  path: string,
  init: { headers?: Record<string, string>; body?: string; cookies?: string[] } = {},
): APIGatewayProxyEventV2 {
  const [rawPath, rawQueryString = ''] = path.split('?');
  return {
    rawPath,
    rawQueryString,
    headers: { host: 'mcp.example.test', ...init.headers },
    cookies: init.cookies,
    body: init.body,
    isBase64Encoded: false,
    requestContext: { http: { method }, domainName: 'mcp.example.test' },
  } as unknown as APIGatewayProxyEventV2;
}

function mcpEvent(headers: Record<string, string>, tool: ToolCall = deleteWorklog): APIGatewayProxyEventV2 {
  return apiEvent('POST', '/mcp', {
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: tool }),
  });
}

function setup() {
  const store = new MemoryOAuthStore();
  const upstream = upstreamFake();
  const fetcher = upstream.fetcher as unknown as typeof fetch;
  const oauth = createServer(store, fetcher);
  const handler = createHandler(() => oauth, fetcher);
  const invoke = async (event: APIGatewayProxyEventV2) =>
    (await handler(event, {} as Context, () => {})) as APIGatewayProxyStructuredResultV2;
  return { store, upstream, oauth, invoke };
}

describe('Lambda handler', () => {
  it('serves GET /health with 200 and {"status":"ok"} without credentials', async () => {
    const getOAuth = vi.fn();
    const handler = createHandler(getOAuth, vi.fn());

    const response = (await handler(
      apiEvent('GET', '/health'),
      {} as Context,
      () => {},
    )) as APIGatewayProxyStructuredResultV2;

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body ?? '')).toEqual({ status: 'ok' });
    // Health never loads the OAuth server, its table or its secrets.
    expect(getOAuth).not.toHaveBeenCalled();
  });

  it('AC-1: challenges MCP requests without a bearer token so clients can discover the authorization server', async () => {
    const { invoke, upstream } = setup();

    const response = await invoke(mcpEvent({}));

    expect(response.statusCode).toBe(401);
    expect(response.headers?.['www-authenticate']).toContain(
      `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect(upstream.fetcher).not.toHaveBeenCalled();
  });

  it('AC-5: no longer accepts the former credential headers', async () => {
    const { invoke, upstream } = setup();

    const response = await invoke(
      mcpEvent({ 'x-tempo-token': 'tempo', 'x-jira-email': 'a@b.c', 'x-jira-token': 'jira' }),
    );

    expect(response.statusCode).toBe(401);
    expect(upstream.fetcher).not.toHaveBeenCalled();
  });

  it('AC-1: rejects unknown bearer tokens with invalid_token', async () => {
    const { invoke } = setup();
    const response = await invoke(mcpEvent({ authorization: 'Bearer made-up' }));
    expect(response.statusCode).toBe(401);
    expect(response.headers?.['www-authenticate']).toContain('invalid_token');
  });

  it('AC-5: calls Tempo with the signed-in user’s Tempo token', async () => {
    const { invoke, oauth, upstream } = setup();
    const { accessToken } = await signIn(oauth);
    upstream.reply('https://api.tempo.io/4/', () => new Response(null, { status: 204 }));

    const response = await invoke(mcpEvent({ authorization: `Bearer ${accessToken}` }));

    expect(response.statusCode).toBe(200);
    const tempoCall = upstream.fetcher.mock.calls.at(-1)!;
    expect(tempoCall[0]).toBe('https://api.tempo.io/4/worklogs/42');
    expect(tempoCall[1]?.headers).toMatchObject({ authorization: 'Bearer tempo-access' });
  });

  it('AC-5: calls Jira through the Atlassian gateway for the configured site with the user’s token', async () => {
    const { invoke, oauth, upstream } = setup();
    const { accessToken } = await signIn(oauth);
    upstream.reply('https://api.atlassian.com/ex/jira/', () => Response.json({ sections: [] }));

    const response = await invoke(mcpEvent({ authorization: `Bearer ${accessToken}` }, getIssues));

    expect(response.statusCode).toBe(200);
    const jiraCall = upstream.fetcher.mock.calls.at(-1)!;
    expect(jiraCall[0]).toMatch(/^https:\/\/api\.atlassian\.com\/ex\/jira\/cloud-1\/rest\/api\/3\/issue\/picker\?/);
    expect(jiraCall[1]?.headers).toMatchObject({ authorization: 'Bearer atl-access' });
  });

  it('AC-5: answers 401 so the client signs in again when the upstream grant is gone', async () => {
    const { invoke, oauth, store } = setup();
    const { accessToken } = await signIn(oauth);
    for (const key of store.keys('grant#')) await store.delete(key);

    const response = await invoke(mcpEvent({ authorization: `Bearer ${accessToken}` }));

    expect(response.statusCode).toBe(401);
    expect(response.headers?.['www-authenticate']).toContain('resource_metadata=');
  });

  it('AC-3: passes API Gateway cookies to the OAuth server and returns Set-Cookie as cookies', async () => {
    const { invoke } = setup();
    const register = await invoke(
      apiEvent('POST', '/register', {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ redirect_uris: ['http://127.0.0.1/cb'] }),
      }),
    );
    const clientId = (JSON.parse(register.body!) as { client_id: string }).client_id;
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: 'http://127.0.0.1:5000/cb',
      code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
      code_challenge_method: 'S256',
    });

    const consent = await invoke(apiEvent('GET', `/authorize?${query}`));
    expect(consent.statusCode).toBe(200);
    expect(consent.headers?.['set-cookie']).toBeUndefined();
    const cookie = consent.cookies![0]!.split(';')[0]!;

    const approved = await invoke(
      apiEvent('POST', '/authorize', {
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        cookies: [cookie],
        body: new URLSearchParams({ flow: cookie.split('=')[1]!, action: 'approve' }).toString(),
      }),
    );
    expect(approved.statusCode).toBe(302);
    expect(approved.headers?.location).toMatch(/^https:\/\/auth\.atlassian\.com\/authorize\?/);
  });

  it('AC-1: serves discovery documents and 404s unknown paths', async () => {
    const { invoke } = setup();
    const metadata = await invoke(apiEvent('GET', '/.well-known/oauth-protected-resource/mcp'));
    expect(JSON.parse(metadata.body!)).toMatchObject({ resource: `${BASE}/mcp` });
    expect((await invoke(apiEvent('GET', '/nope'))).statusCode).toBe(404);
  });
});

describe('Index page', () => {
  const MCP_URL = 'https://jira-mcp.taitopilvi.app/mcp';

  async function openIndex() {
    const getOAuth = vi.fn(() => {
      throw new Error('OAuth secret and table are unavailable');
    });
    const handler = createHandler(getOAuth, vi.fn());
    const response = (await handler(
      apiEvent('GET', '/'),
      {} as Context,
      () => {},
    )) as APIGatewayProxyStructuredResultV2;
    return { response, getOAuth, html: response.body ?? '' };
  }

  it('AC-1: serves GET / with 200 HTML and the consent page security headers without building the OAuth server', async () => {
    const { response, getOAuth } = await openIndex();

    expect(response.statusCode).toBe(200);
    expect(response.headers?.['content-type']).toBe('text/html; charset=utf-8');
    expect(response.headers?.['content-security-policy']).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    );
    expect(response.headers?.['x-frame-options']).toBe('DENY');
    expect(response.headers?.['cache-control']).toBe('public, max-age=300');
    expect(getOAuth).not.toHaveBeenCalled();
  });

  it('AC-1: serves the page only at the root, other unknown paths still 404', async () => {
    const { invoke } = setup();
    expect((await invoke(apiEvent('GET', '/index.html'))).statusCode).toBe(404);
  });

  it('AC-2: names the MCP URL, the sign-in flow, the tools and a setup section for each AI tool', async () => {
    const { html } = await openIndex();

    expect(html).toContain(MCP_URL);
    expect(html).toMatch(/consent page[\s\S]*Atlassian[\s\S]*Tempo/);
    for (const tool of [
      'get_issues',
      'get_users',
      'get_project',
      'get_projects',
      'create_worklog',
      'update_worklog',
      'delete_worklog',
      'get_worklogs',
      'summarize_worklogs',
      'get_plans',
      'create_plan',
      'update_plan',
      'delete_plan',
    ]) {
      expect(html).toContain(`<code>${tool}</code>`);
    }
    for (const section of [
      'Claude Desktop',
      'Claude Code',
      'Cursor',
      'VS Code (GitHub Copilot)',
      'ChatGPT',
      'Windsurf',
    ]) {
      expect(html).toMatch(new RegExp(`<h3 id="[a-z-]+">${section.replace(/[()]/g, '\\$&')}</h3>`));
    }
    expect(html).toContain(`claude mcp add --transport http tempo ${MCP_URL}`);
  });

  it('AC-2: gives JSON snippets with only the URL and never asks for a token, key or header', async () => {
    const { html } = await openIndex();
    const unescape = (text: string) => text.replaceAll('&quot;', '"').replaceAll('&amp;', '&');
    const snippets = [...html.matchAll(/<pre[^>]*><code>(\{[\s\S]*?)<\/code><\/pre>/g)].map((match) =>
      JSON.parse(unescape(match[1]!)),
    );

    expect(snippets).toEqual([
      { mcpServers: { tempo: { url: MCP_URL } } },
      { servers: { tempo: { type: 'http', url: MCP_URL } } },
      { mcpServers: { tempo: { serverUrl: MCP_URL } } },
    ]);
    expect(html).not.toMatch(/"headers"|Bearer|YOUR_/i);
  });

  it('AC-3: loads no scripts or external resources and uses the consent page style', async () => {
    const { html } = await openIndex();
    const consentStyle =
      '<style>body{font:16px/1.5 system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem}button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}</style>';

    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\s(src|srcset)=/i);
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/url\(/i);
    expect(html).toContain(consentStyle);
  });
});
