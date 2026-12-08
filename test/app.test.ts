import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2, Context } from 'aws-lambda';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handler } from '../src/app.js';

interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

const deleteWorklog: ToolCall = { name: 'delete_worklog', arguments: { tempoWorklogId: 42, confirm: true } };
const getIssues: ToolCall = { name: 'get_issues', arguments: { query: 'PROJ-1' } };

function healthEvent(): APIGatewayProxyEventV2 {
  return {
    rawPath: '/health',
    rawQueryString: '',
    headers: { host: 'example.test' },
    isBase64Encoded: false,
    requestContext: { http: { method: 'GET' }, domainName: 'example.test' },
  } as unknown as APIGatewayProxyEventV2;
}

function event(headers: Record<string, string>, tool: ToolCall = deleteWorklog): APIGatewayProxyEventV2 {
  return {
    rawPath: '/mcp',
    rawQueryString: '',
    headers: {
      host: 'example.test',
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: tool,
    }),
    isBase64Encoded: false,
    requestContext: { http: { method: 'POST' }, domainName: 'example.test' },
  } as unknown as APIGatewayProxyEventV2;
}

async function invoke(headers: Record<string, string>, tool: ToolCall = deleteWorklog) {
  return (await handler(event(headers, tool), {} as Context, () => {})) as APIGatewayProxyStructuredResultV2;
}

const credentials = {
  'x-tempo-token': 'user-token',
  'x-jira-email': 'user@example.com',
  'x-jira-token': 'user-jira-token',
};

function basic(email: string, token: string) {
  return `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
}

describe('Lambda handler', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('AC-3: serves GET /health with 200 and {"status":"ok"} without credential headers', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);

    const response = (await handler(healthEvent(), {} as Context, () => {})) as APIGatewayProxyStructuredResultV2;

    expect(response.statusCode).toBe(200);
    expect(response.headers).toMatchObject({ 'content-type': 'application/json' });
    expect(JSON.parse(response.body ?? '')).toEqual({ status: 'ok' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('AC-4: forwards the caller Tempo token to Tempo', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetcher);

    const response = await invoke(credentials);

    expect(response.statusCode).toBe(200);
    expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: 'Bearer user-token' });
  });

  it('AC-4: forwards the caller Jira credentials to the configured Jira site', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ sections: [] }));
    vi.stubGlobal('fetch', fetcher);
    vi.stubEnv('JIRA_BASE_URL', 'https://example.atlassian.net');

    const response = await invoke(credentials, getIssues);

    expect(response.statusCode).toBe(200);
    expect(fetcher.mock.calls[0]?.[0]).toMatch(/^https:\/\/example\.atlassian\.net\//);
    expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({
      authorization: basic('user@example.com', 'user-jira-token'),
    });
  });

  it.each(Object.keys(credentials))(
    'AC-3: rejects MCP requests without %s and makes no upstream call',
    async (header) => {
      const fetcher = vi.fn();
      vi.stubGlobal('fetch', fetcher);
      const { [header as keyof typeof credentials]: _omitted, ...partial } = credentials;

      const response = await invoke(partial);

      expect(response.statusCode).toBe(401);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
});
