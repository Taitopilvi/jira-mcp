import { describe, expect, it, vi } from 'vitest';
import { createTempoMcpHandler } from '../src/server.js';

const jiraBase = 'https://api.atlassian.com/ex/jira/cloud-id';
const jiraConfig = { baseUrl: jiraBase, accessToken: 'jira-token' };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
}

type Route = (url: URL, init: RequestInit) => Response | undefined;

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

const jiraProject = (id: string, key: string) => ({
  self: `${jiraBase}/rest/api/3/project/${id}`,
  id,
  key,
  name: `Project ${key}`,
  projectTypeKey: 'software',
  lead: { accountId: 'id-alice', displayName: 'Alice Example', active: true },
});
const mapped = (id: string, key: string) => ({
  id,
  key,
  name: `Project ${key}`,
  projectTypeKey: 'software',
  lead: { accountId: 'id-alice', displayName: 'Alice Example' },
});

const projectById: Route = (url) => {
  const match = /^\/ex\/jira\/cloud-id\/rest\/api\/3\/project\/([^/]+)$/.exec(url.pathname);
  if (!match || match[1] === 'search') return undefined;
  return match[1] === '10001' || match[1] === 'APP'
    ? json(jiraProject('10001', 'APP'))
    : json({ errorMessages: ['No project could be found'] }, 404);
};

describe('get_project', () => {
  it.each(['10001', 'APP'])(
    'AC-3: returns the project for id or key %s as text and structuredContent',
    async (idOrKey) => {
      const fetcher = mockFetch(projectById);

      const result = await callTool(fetcher, 'get_project', { projectIdOrKey: idOrKey });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual(mapped('10001', 'APP'));
      expect(JSON.parse(result.content[0]!.text)).toEqual(mapped('10001', 'APP'));
      expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: 'Bearer jira-token' });
    },
  );

  it('AC-3: returns isError with the not-found message for an unknown project', async () => {
    const fetcher = mockFetch(projectById);

    const result = await callTool(fetcher, 'get_project', { projectIdOrKey: 'NOPE' });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe('Jira project NOPE was not found or is not visible to your Jira account');
  });

  it('AC-3: returns other Jira errors as tool errors', async () => {
    const fetcher = mockFetch(() => new Response('Unauthorized', { status: 401 }));
    const result = await callTool(fetcher, 'get_project', { projectIdOrKey: 'APP' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Jira API returned 401');
  });

  it.each([[''], ['APP/../x'], ['1-2']])(
    'AC-3: rejects the invalid project id or key %j without calling Jira',
    async (value) => {
      const fetcher = mockFetch();
      const result = await callTool(fetcher, 'get_project', { projectIdOrKey: value });
      expect(result.isError).toBe(true);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
});

describe('get_projects', () => {
  const searchPages =
    (pageSize: number, total: number): Route =>
    (url) => {
      if (url.pathname !== '/ex/jira/cloud-id/rest/api/3/project/search') return undefined;
      const startAt = Number(url.searchParams.get('startAt'));
      const count = Math.min(pageSize, Number(url.searchParams.get('maxResults')), total - startAt);
      const values = Array.from({ length: Math.max(0, count) }, (_, i) =>
        jiraProject(String(10000 + startAt + i), `P${startAt + i}`),
      );
      return json({ startAt, values, isLast: startAt + values.length >= total });
    };
  const searchCalls = (fetcher: ReturnType<typeof mockFetch>) =>
    fetcher.mock.calls.map(([input]) => new URL(String(input)).searchParams);

  it('AC-4: lists up to 50 projects by default across Jira pages with the project count', async () => {
    const fetcher = mockFetch(searchPages(30, 70));

    const result = await callTool(fetcher, 'get_projects', {});

    expect(result.isError).toBeFalsy();
    const content = result.structuredContent as { projectCount: number; projects: unknown[] };
    expect(content.projectCount).toBe(50);
    expect(content.projects).toHaveLength(50);
    expect(content.projects[0]).toEqual(mapped('10000', 'P0'));
    expect(JSON.parse(result.content[0]!.text)).toEqual(content);
    expect(searchCalls(fetcher).map((params) => params.get('startAt'))).toEqual(['0', '30']);
    expect(searchCalls(fetcher).every((params) => !params.has('query'))).toBe(true);
  });

  it('AC-4: returns exactly the limit without reading further pages', async () => {
    const fetcher = mockFetch(searchPages(100, 500));

    const result = await callTool(fetcher, 'get_projects', { limit: 10 });

    expect(result.structuredContent).toMatchObject({ projectCount: 10 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('AC-4: returns fewer projects when Jira has no more pages', async () => {
    const fetcher = mockFetch(searchPages(100, 3));
    const result = await callTool(fetcher, 'get_projects', {});
    expect(result.structuredContent).toMatchObject({ projectCount: 3 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([[0], [101], [1.5]])('AC-4: rejects limit %j without calling Jira', async (limit) => {
    const fetcher = mockFetch();
    const result = await callTool(fetcher, 'get_projects', { limit });
    expect(result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('AC-4: returns Jira errors as tool errors', async () => {
    const fetcher = mockFetch(() => new Response('Forbidden', { status: 403 }));
    const result = await callTool(fetcher, 'get_projects', {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Jira API returned 403');
  });
});
