import { describe, expect, it, vi } from 'vitest';
import { createTempoMcpHandler } from '../src/server.js';

const tempoBase = 'https://api.tempo.io/4';
const jiraBase = 'https://api.atlassian.com/ex/jira/cloud-id';
const jiraConfig = { baseUrl: jiraBase, accessToken: 'jira-token' };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
}

type Route = (url: URL, init: RequestInit) => Response | undefined;

/** A fetch mock that answers Tempo and Jira requests through the given routes and records every call. */
function mockFetch(...routes: Route[]) {
  return vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    for (const route of routes) {
      const response = route(url, init);
      if (response) return response;
    }
    throw new Error(`Unexpected request ${init.method ?? 'GET'} ${url}`);
  });
}

const jiraIssues =
  (issues: Array<{ id: string; key: string }>): Route =>
  (url) =>
    url.href === `${jiraBase}/rest/api/3/search/jql` ? json({ issues }) : undefined;

const tempo =
  (method: string, path: string, response: () => Response): Route =>
  (url, init) =>
    (init.method ?? 'GET') === method && url.pathname === `/4${path}` ? response() : undefined;

async function callTool(fetcher: ReturnType<typeof mockFetch>, name: string, args: Record<string, unknown>) {
  const handler = createTempoMcpHandler('tempo-token', fetcher as unknown as typeof fetch, jiraConfig);
  const response = await handler.fetch(
    new Request('https://example.test/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    }),
  );
  const body = await response.text();
  await handler.close();
  const data = body.startsWith('{')
    ? body
    : body
        .split('\n')
        .find((line) => line.startsWith('data: '))
        ?.slice(6);
  const payload = JSON.parse(data!) as { result?: ToolResult; error?: { message: string } };
  if (payload.error) return { isError: true, content: [{ type: 'text', text: payload.error.message }] } as ToolResult;
  return payload.result!;
}

const tempoCalls = (fetcher: ReturnType<typeof mockFetch>) =>
  fetcher.mock.calls
    .map(([input, init]) => ({ url: new URL(String(input)), init: init ?? {} }))
    .filter(({ url }) => url.href.startsWith(tempoBase));

const bodyOf = (init: RequestInit) => JSON.parse(init.body as string) as Record<string, unknown>;

describe('get_plans', () => {
  it('AC-2: lists plans without a date range across all pages and enriches issue plan items with Jira keys', async () => {
    let page = 0;
    const fetcher = mockFetch(
      tempo('GET', '/plans', () =>
        page++ === 0
          ? json({
              results: [
                { id: 1, planItem: { id: '10042', type: 'ISSUE' }, startDate: '2026-12-01', endDate: '2026-12-02' },
              ],
              metadata: { next: `${tempoBase}/plans?limit=1000&offset=1000` },
            })
          : json({
              results: [
                { id: 2, planItem: { id: '20', type: 'PROJECT' }, startDate: '2026-12-03', endDate: '2026-12-04' },
              ],
              metadata: {},
            }),
      ),
      jiraIssues([{ id: '10042', key: 'PROJ-42' }]),
    );

    const result = await callTool(fetcher, 'get_plans', {});

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      from: null,
      to: null,
      planCount: 2,
      plans: [
        { id: 1, planItem: { id: '10042', type: 'ISSUE', key: 'PROJ-42' } },
        { id: 2, planItem: { id: '20', type: 'PROJECT' } },
      ],
    });
    expect((result.structuredContent!.plans as Array<{ planItem: object }>)[1]!.planItem).not.toHaveProperty('key');
    const calls = tempoCalls(fetcher);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url.searchParams.has('from')).toBe(false);
    expect(calls[0]!.url.searchParams.has('to')).toBe(false);
    const jiraCall = fetcher.mock.calls.find(([input]) => String(input).startsWith(jiraBase));
    expect(bodyOf(jiraCall![1]!).jql).toBe('id in (10042)');
  });

  it('AC-2: passes from, to and assigneeAccountId to Tempo', async () => {
    const fetcher = mockFetch(
      tempo('GET', '/plans', () =>
        json({
          results: [
            {
              id: 3,
              assignee: { id: 'user-id', type: 'USER' },
              planItem: { id: '10042', type: 'ISSUE' },
              startDate: '2026-12-07',
              endDate: '2026-12-08',
            },
          ],
          metadata: {},
        }),
      ),
      jiraIssues([{ id: '10042', key: 'PROJ-42' }]),
    );

    const result = await callTool(fetcher, 'get_plans', {
      from: '2026-12-01',
      to: '2026-12-31',
      assigneeAccountId: 'user-id',
    });

    expect(result.structuredContent).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-31',
      assigneeAccountId: 'user-id',
      planCount: 1,
      plans: [{ id: 3, planItem: { key: 'PROJ-42' } }],
    });
    const { searchParams } = tempoCalls(fetcher)[0]!.url;
    expect(searchParams.get('from')).toBe('2026-12-01');
    expect(searchParams.get('to')).toBe('2026-12-31');
    expect(searchParams.getAll('accountIds')).toEqual(['user-id']);
  });

  it('AC-2: rejects a range where from is after to without calling Tempo', async () => {
    const fetcher = mockFetch();
    const result = await callTool(fetcher, 'get_plans', { from: '2026-12-31', to: '2026-12-01' });
    expect(result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('AC-6: returns Tempo errors as tool errors', async () => {
    const fetcher = mockFetch(
      tempo('GET', '/plans', () => new Response('Forbidden: missing Plans permission', { status: 403 })),
    );
    const result = await callTool(fetcher, 'get_plans', {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Tempo API returned 403');
  });
});
