import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTempoMcpHandler, DEFAULT_WORKLOG_INSTRUCTIONS, resolveWorklogInstructions } from '../src/server.js';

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

async function initializeInstructions(): Promise<string | undefined> {
  const handler = createTempoMcpHandler('tempo-token', vi.fn() as unknown as typeof fetch);
  const response = await handler.fetch(
    new Request('https://example.test/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' },
        },
      }),
    }),
  );
  expect(response.status).toBe(200);
  const data = (await response.text())
    .split('\n')
    .find((line) => line.startsWith('data: '))
    ?.slice(6);
  expect(data).toBeDefined();
  await handler.close();
  return (JSON.parse(data!) as { result: { instructions?: string } }).result.instructions;
}

const finnishOverride = 'Kirjaa sisäinen työ näin:\nPalaverit: TAIT-1 Yhteiset kokoukset\nLöydät lomat hakemalla.';

describe('worklog instructions', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('AC-1: resolveWorklogInstructions returns the trimmed override with literal \\n as newlines, or the default', () => {
    expect(resolveWorklogInstructions({})).toBe(DEFAULT_WORKLOG_INSTRUCTIONS);
    expect(resolveWorklogInstructions({ WORKLOG_INSTRUCTIONS: '' })).toBe(DEFAULT_WORKLOG_INSTRUCTIONS);
    expect(resolveWorklogInstructions({ WORKLOG_INSTRUCTIONS: ' \n\t ' })).toBe(DEFAULT_WORKLOG_INSTRUCTIONS);
    expect(resolveWorklogInstructions({ WORKLOG_INSTRUCTIONS: '\\n' })).toBe(DEFAULT_WORKLOG_INSTRUCTIONS);
    expect(resolveWorklogInstructions({ WORKLOG_INSTRUCTIONS: '  Rivi ä\\nRivi ö\nRivi 3  ' })).toBe(
      'Rivi ä\nRivi ö\nRivi 3',
    );
    vi.stubEnv('WORKLOG_INSTRUCTIONS', 'Ympäristöstä');
    expect(resolveWorklogInstructions()).toBe('Ympäristöstä');
  });

  it('AC-2: initialize returns the built-in Finnish default when WORKLOG_INSTRUCTIONS is unset', async () => {
    vi.stubEnv('WORKLOG_INSTRUCTIONS', undefined);
    const instructions = await initializeInstructions();
    expect(instructions).toBe(DEFAULT_WORKLOG_INSTRUCTIONS);
    for (const key of [
      'TAIT-205',
      'TAIT-227',
      'TAIT-167',
      'TAIT-98',
      'TAIT-218',
      'TAIT-148',
      'TAIT-138',
      'TAIT-194',
      'DOIT-238',
      'DOIT-40',
      'TAIT-163',
      'TAIT-105',
      'Lähtölaukaisu',
      'Opiskelu',
    ]) {
      expect(instructions).toContain(key);
    }
    expect(instructions).toContain('kuluvan vuoden "Lomat <vuosi>"');
    expect(instructions).toContain('get_issues');
    expect(instructions).toContain('esimerkki: TAIT-269 Lomat 2026');
  });

  it('AC-3: initialize returns a multi-line Finnish override given with real newlines exactly', async () => {
    vi.stubEnv('WORKLOG_INSTRUCTIONS', finnishOverride);
    const instructions = await initializeInstructions();
    expect(instructions).toBe(finnishOverride);
    expect(instructions).not.toContain('TAIT-205');
  });

  it('AC-3: initialize turns literal \\n sequences in the override into newlines', async () => {
    vi.stubEnv('WORKLOG_INSTRUCTIONS', finnishOverride.replaceAll('\n', '\\n'));
    expect(await initializeInstructions()).toBe(finnishOverride);
  });

  it('AC-3: initialize falls back to the default for an empty or whitespace-only override', async () => {
    for (const value of ['', '   \n  ']) {
      vi.stubEnv('WORKLOG_INSTRUCTIONS', value);
      expect(await initializeInstructions()).toBe(DEFAULT_WORKLOG_INSTRUCTIONS);
    }
  });
});
