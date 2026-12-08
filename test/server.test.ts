import { describe, expect, it, vi } from 'vitest';
import { createTempoMcpHandler } from '../src/server.js';

describe('MCP server', () => {
  it('AC-4: advertises exactly the seven existing tools over stateless Streamable HTTP', async () => {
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
    const payload = JSON.parse(data!) as { result: { tools: Array<{ name: string }> } };
    expect(payload.result.tools.map(({ name }) => name)).toEqual([
      'get_issues',
      'get_users',
      'create_worklog',
      'update_worklog',
      'delete_worklog',
      'get_worklogs',
      'summarize_worklogs',
    ]);
    await handler.close();
  });
});
