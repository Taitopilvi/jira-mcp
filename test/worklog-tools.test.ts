import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTempoMcpHandler } from '../src/server.js';

const tempoBase = 'https://api.tempo.io/4';
const jiraBase = 'https://api.atlassian.com/ex/jira/cloud-id';
const jiraConfig = { baseUrl: jiraBase, accessToken: 'jira-token' };
const now = new Date('2026-12-18T12:00:00Z');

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

const tempo =
  (method: string, path: string, response: (init: RequestInit) => Response): Route =>
  (url, init) =>
    (init.method ?? 'GET') === method && url.pathname === `/4${path}` ? response(init) : undefined;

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

const jiraIssues =
  (issues: Array<{ id: string; key: string }>): Route =>
  (url) =>
    url.href === `${jiraBase}/rest/api/3/search/jql` ? json({ issues }) : undefined;

async function listTools(): Promise<Array<{ name: string; description: string; inputSchema: unknown }>> {
  const handler = createTempoMcpHandler('tempo-token', vi.fn() as unknown as typeof fetch, jiraConfig);
  const response = await handler.fetch(
    new Request('https://example.test/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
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
  return (
    JSON.parse(data!) as { result: { tools: Array<{ name: string; description: string; inputSchema: unknown }> } }
  ).result.tools;
}

const tempoCalls = (fetcher: ReturnType<typeof mockFetch>) =>
  fetcher.mock.calls
    .map(([input, init]) => ({ url: new URL(String(input)), method: init?.method ?? 'GET', init: init ?? {} }))
    .filter(({ url }) => url.href.startsWith(tempoBase));

const callsWith = (fetcher: ReturnType<typeof mockFetch>, method: string) =>
  tempoCalls(fetcher).filter((call) => call.method === method);

const worklog = (startDate: string, startTime?: string) => ({
  tempoWorklogId: 7,
  issue: { id: 10001, key: 'PROJ-1' },
  author: { accountId: 'acc-1' },
  timeSpentSeconds: 3600,
  billableSeconds: 1800,
  startDate,
  ...(startTime === undefined ? {} : { startTime }),
  description: 'Original description',
  attributes: [{ key: '_Account_', value: 'ACC' }],
});

/** Tempo routes for worklog 7: GET returns the given worklog, PUT echoes the body, DELETE returns 204. */
const worklogRoutes = (current: ReturnType<typeof worklog>) => [
  tempo('GET', '/worklogs/7', () => json(current)),
  tempo('PUT', '/worklogs/7', (init) => json({ ...current, ...JSON.parse(init.body as string) })),
  tempo('DELETE', '/worklogs/7', () => new Response(null, { status: 204 })),
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('update_worklog edit window', () => {
  it('AC-1: refuses a worklog that started more than 14 × 24 h ago and sends no PUT', async () => {
    const fetcher = mockFetch(...worklogRoutes(worklog('2026-11-20', '09:00:00')));

    const result = await callTool(fetcher, 'update_worklog', { tempoWorklogId: 7, description: 'Changed' });

    expect(result.isError).toBe(true);
    const text = result.content[0]!.text;
    expect(text).toContain('Tempo worklog 7');
    expect(text).toContain('2026-11-20');
    expect(text).toContain('14-day edit window');
    expect(text).toContain('2026-12-04 12:00:00 UTC');
    expect(callsWith(fetcher, 'GET').map(({ url }) => url.pathname)).toEqual(['/4/worklogs/7']);
    expect(callsWith(fetcher, 'PUT')).toHaveLength(0);
  });

  it('AC-2: refuses moving a recent worklog to a start more than 14 × 24 h ago and sends no PUT', async () => {
    const fetcher = mockFetch(...worklogRoutes(worklog('2026-12-17', '09:00:00')));

    const result = await callTool(fetcher, 'update_worklog', {
      tempoWorklogId: 7,
      startDate: '2026-12-01',
      startTime: '09:00:00',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Tempo worklog 7 would start on 2026-12-01');
    expect(result.content[0]!.text).toContain('14-day edit window');
    expect(callsWith(fetcher, 'PUT')).toHaveLength(0);
  });

  it('AC-2: refuses moving only the start time of a boundary-day worklog before the cutoff', async () => {
    const fetcher = mockFetch(...worklogRoutes(worklog('2026-12-04', '13:00:00')));

    const result = await callTool(fetcher, 'update_worklog', { tempoWorklogId: 7, startTime: '11:59:59' });

    expect(result.isError).toBe(true);
    expect(callsWith(fetcher, 'PUT')).toHaveLength(0);
  });

  it('AC-2: updates a recent worklog moved within the window and preserves unchanged fields', async () => {
    const fetcher = mockFetch(...worklogRoutes(worklog('2026-12-17', '09:00:00')));

    const result = await callTool(fetcher, 'update_worklog', { tempoWorklogId: 7, startDate: '2026-12-10' });

    expect(result.isError).toBeFalsy();
    const puts = callsWith(fetcher, 'PUT');
    expect(puts).toHaveLength(1);
    expect(JSON.parse(puts[0]!.init.body as string)).toMatchObject({
      issueId: '10001',
      authorAccountId: 'acc-1',
      timeSpentSeconds: 3600,
      billableSeconds: 1800,
      startDate: '2026-12-10',
      startTime: '09:00:00',
      description: 'Original description',
      attributes: [{ key: '_Account_', value: 'ACC' }],
    });
  });

  it('AC-4: updates a worklog that started exactly 14 × 24 h ago and refuses one a second earlier', async () => {
    const atCutoff = mockFetch(...worklogRoutes(worklog('2026-12-04', '12:00:00')));
    const allowed = await callTool(atCutoff, 'update_worklog', { tempoWorklogId: 7, description: 'Changed' });
    expect(allowed.isError).toBeFalsy();
    expect(callsWith(atCutoff, 'PUT')).toHaveLength(1);

    const pastCutoff = mockFetch(...worklogRoutes(worklog('2026-12-04', '11:59:59')));
    const refused = await callTool(pastCutoff, 'update_worklog', { tempoWorklogId: 7, description: 'Changed' });
    expect(refused.isError).toBe(true);
    expect(callsWith(pastCutoff, 'PUT')).toHaveLength(0);
  });

  it('AC-4: treats an existing worklog without startTime as starting at 00:00:00 UTC', async () => {
    vi.setSystemTime(new Date('2026-12-18T00:00:01Z'));
    const fetcher = mockFetch(...worklogRoutes(worklog('2026-12-04')));

    const result = await callTool(fetcher, 'update_worklog', { tempoWorklogId: 7, description: 'Changed' });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('2026-12-04 at 00:00:00 UTC');
    expect(callsWith(fetcher, 'PUT')).toHaveLength(0);
  });
});

describe('delete_worklog edit window', () => {
  it('AC-3: refuses a worklog that started more than 14 × 24 h ago after reading it, and sends no DELETE', async () => {
    const fetcher = mockFetch(...worklogRoutes(worklog('2026-11-20', '09:00:00')));

    const result = await callTool(fetcher, 'delete_worklog', { tempoWorklogId: 7, confirm: true });

    expect(result.isError).toBe(true);
    const text = result.content[0]!.text;
    expect(text).toContain('Tempo worklog 7');
    expect(text).toContain('2026-11-20');
    expect(text).toContain('14-day edit window');
    expect(text).toContain('2026-12-04 12:00:00 UTC');
    expect(callsWith(fetcher, 'GET').map(({ url }) => url.pathname)).toEqual(['/4/worklogs/7']);
    expect(callsWith(fetcher, 'DELETE')).toHaveLength(0);
  });

  it('AC-3: reads a recent worklog first and then deletes it', async () => {
    const fetcher = mockFetch(...worklogRoutes(worklog('2026-12-17', '09:00:00')));

    const result = await callTool(fetcher, 'delete_worklog', { tempoWorklogId: 7, confirm: true });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ tempoWorklogId: 7, deleted: true });
    expect(tempoCalls(fetcher).map(({ method, url }) => `${method} ${url.pathname}`)).toEqual([
      'GET /4/worklogs/7',
      'DELETE /4/worklogs/7',
    ]);
  });

  it('AC-3: still rejects a deletion without confirm: true and makes no Tempo request', async () => {
    const fetcher = mockFetch(...worklogRoutes(worklog('2026-12-17', '09:00:00')));

    const result = await callTool(fetcher, 'delete_worklog', { tempoWorklogId: 7 });

    expect(result.isError).toBe(true);
    expect(callsWith(fetcher, 'DELETE')).toHaveLength(0);
  });

  it('AC-4: deletes a worklog that started exactly 14 × 24 h ago and refuses one a second earlier', async () => {
    const atCutoff = mockFetch(...worklogRoutes(worklog('2026-12-04', '12:00:00')));
    const allowed = await callTool(atCutoff, 'delete_worklog', { tempoWorklogId: 7, confirm: true });
    expect(allowed.isError).toBeFalsy();
    expect(callsWith(atCutoff, 'DELETE')).toHaveLength(1);

    const pastCutoff = mockFetch(...worklogRoutes(worklog('2026-12-04', '11:59:59')));
    const refused = await callTool(pastCutoff, 'delete_worklog', { tempoWorklogId: 7, confirm: true });
    expect(refused.isError).toBe(true);
    expect(callsWith(pastCutoff, 'DELETE')).toHaveLength(0);
  });

  it('AC-4: treats a worklog without startTime as starting at 00:00:00 UTC when deleting', async () => {
    vi.setSystemTime(new Date('2026-12-18T00:00:00Z'));
    const atMidnight = mockFetch(...worklogRoutes(worklog('2026-12-04')));
    expect((await callTool(atMidnight, 'delete_worklog', { tempoWorklogId: 7, confirm: true })).isError).toBeFalsy();
    expect(callsWith(atMidnight, 'DELETE')).toHaveLength(1);
  });
});

const dateSchema = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const filterProperties = {
  from: dateSchema,
  to: dateSchema,
  authorAccountId: { type: 'string', minLength: 1 },
  projectKey: { type: 'string', minLength: 1 },
  issueKeys: { maxItems: 50, type: 'array', items: { type: 'string', minLength: 2 } },
};
const expectedSchemas: Record<string, unknown> = {
  create_worklog: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: {
      issueKey: {
        type: 'string',
        pattern: '^[A-Za-z][A-Za-z0-9_]*-\\d+$',
        description: 'Jira issue key, for example PROJ-123',
      },
      timeSpentSeconds: { type: 'integer', exclusiveMinimum: 0, maximum: 9007199254740991 },
      startDate: dateSchema,
      startTime: { default: '09:00:00', type: 'string', pattern: '^\\d{2}:\\d{2}:\\d{2}$' },
      authorAccountId: { type: 'string', minLength: 1, description: 'Atlassian account ID of the worklog author' },
      description: { type: 'string', maxLength: 4000 },
      billableSeconds: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
      attributes: {
        type: 'array',
        items: {
          type: 'object',
          properties: { key: { type: 'string', minLength: 1 }, value: { type: 'string' } },
          required: ['key', 'value'],
        },
      },
    },
    required: ['issueKey', 'timeSpentSeconds', 'startDate', 'authorAccountId'],
  },
  get_worklogs: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: filterProperties,
    required: ['from', 'to'],
  },
  summarize_worklogs: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: {
      ...filterProperties,
      groupBy: { default: 'issue', type: 'string', enum: ['issue', 'author', 'day'] },
    },
    required: ['from', 'to'],
  },
};

describe('create and read worklog tools', () => {
  it('AC-5: create_worklog still creates a worklog that starts more than 14 days ago', async () => {
    const fetcher = mockFetch(
      jiraIssues([{ id: '10001', key: 'PROJ-1' }]),
      tempo('POST', '/worklogs', (init) => json({ tempoWorklogId: 99, ...JSON.parse(init.body as string) })),
    );

    const result = await callTool(fetcher, 'create_worklog', {
      issueKey: 'PROJ-1',
      timeSpentSeconds: 3600,
      startDate: '2026-10-01',
      authorAccountId: 'acc-1',
    });

    expect(result.isError).toBeFalsy();
    expect(result.content[0]!.text).toBe('Created Tempo worklog 99 on PROJ-1.');
    const posts = callsWith(fetcher, 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0]!.init.body as string)).toMatchObject({ startDate: '2026-10-01', issueId: '10001' });
  });

  it('AC-5: keeps the create_worklog, get_worklogs and summarize_worklogs input schemas unchanged', async () => {
    const tools = await listTools();
    for (const [name, schema] of Object.entries(expectedSchemas)) {
      expect(tools.find((tool) => tool.name === name)?.inputSchema).toEqual(schema);
    }
  });
});

describe('edit window documentation', () => {
  it('AC-6: the update_worklog and delete_worklog descriptions state the 14-day limit', async () => {
    const tools = await listTools();
    for (const name of ['update_worklog', 'delete_worklog']) {
      expect(tools.find((tool) => tool.name === name)?.description).toContain(
        'Only worklogs that started within the last 14 days',
      );
    }
    expect(tools.find((tool) => tool.name === 'create_worklog')?.description).not.toContain('14 days');
  });

  it('AC-6: the README tool list states the 14-day limit for update_worklog and delete_worklog', () => {
    const readme = readFileSync(join(resolve(import.meta.dirname, '..'), 'README.md'), 'utf8');
    for (const name of ['update_worklog', 'delete_worklog']) {
      const line = readme.split('\n').find((entry) => entry.startsWith(`- \`${name}\``)) ?? '';
      expect(line).toMatch(/only worklogs that started within the last 14 days/i);
    }
  });
});
