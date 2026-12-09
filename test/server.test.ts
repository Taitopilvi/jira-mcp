import { describe, expect, it, vi } from 'vitest';
import { createTempoMcpHandler } from '../src/server.js';

describe('MCP server', () => {
  it('AC-5: advertises the eleven existing tools followed by get_project and get_projects over stateless Streamable HTTP', async () => {
    const handler = createTempoMcpHandler('tempo-token', vi.fn() as unknown as typeof fetch);
    const response = await handler.fetch(
      new Request('https://example.test/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      }),
    );

    expect(response.status).toBe(200);
    const body = await response.text();
    const data = body
      .split('\n')
      .find((line) => line.startsWith('data: '))
      ?.slice(6);
    expect(data).toBeDefined();
    const payload = JSON.parse(data!) as {
      result: { tools: Array<{ name: string; annotations?: Record<string, boolean> }> };
    };
    expect(payload.result.tools.map(({ name }) => name)).toEqual([
      'get_issues',
      'get_users',
      'create_worklog',
      'update_worklog',
      'delete_worklog',
      'get_worklogs',
      'summarize_worklogs',
      'get_plans',
      'create_plan',
      'update_plan',
      'delete_plan',
      'get_project',
      'get_projects',
    ]);
    const annotations = Object.fromEntries(payload.result.tools.map(({ name, annotations }) => [name, annotations]));
    expect(annotations.get_plans).toMatchObject({ readOnlyHint: true, idempotentHint: true });
    expect(annotations.create_plan).toMatchObject({ destructiveHint: false, idempotentHint: false });
    expect(annotations.update_plan).toMatchObject({ destructiveHint: true, idempotentHint: true });
    expect(annotations.delete_plan).toMatchObject({ destructiveHint: true, idempotentHint: true });
    expect(annotations.delete_plan).toEqual(annotations.delete_worklog);
    for (const tool of ['get_project', 'get_projects']) {
      expect(annotations[tool]).toMatchObject({ readOnlyHint: true, idempotentHint: true, openWorldHint: true });
    }
    await handler.close();
  });
});
