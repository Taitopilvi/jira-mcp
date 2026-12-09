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
    for (const seasonRule of ['1.4.–31.3.', 'tammi–maaliskuussa', 'edellinen vuosi', 'lomapäivän']) {
      expect(instructions).toContain(seasonRule);
    }
    for (const example of ['31.12.2026 → Lomat 2026', '15.1.2027', '31.3.2027 → Lomat 2026', '1.4.2027 → Lomat 2027']) {
      expect(instructions).toContain(example);
    }
    expect(instructions).not.toContain('kuluvan vuoden');
    for (const warning of ['summarize_worklogs', '187,5 h', '5 viikkoa', 'Älä estä kirjausta']) {
      expect(instructions).toContain(warning);
    }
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

const holidayLine = DEFAULT_WORKLOG_INSTRUCTIONS.split('\n').find((line) => line.startsWith('- Vuosilomat:')) ?? '';

const previousDefaultLines = [
  'Taitopilven sisäisen, ei-laskutettavan työajan kirjausohjeet. Kun käyttäjä kirjaa sisäistä työtä, käytä seuraavia Jira-tikettejä:',
  '- Biweekly ja kiertävät palaverit (Asiakkuuspalaveri, Retro, Työhyvinvointipalaveri ja DOIT-palaveri): TAIT-205 Biweekly',
  '- Sisäiset muut palaverit, myös pienemmän porukan palaverit (ei Biweekly, Retro, Projektipalaveri tai DOIT), sisäiset kokoukset ja tiedotukset: TAIT-227 Sisäiset kokoukset ja tiedotukset ja ei-laskutettava viestintä',
  '- E-mailit ja muu ei-laskutettava pakollinen viestintä: TAIT-227',
  '- Sisäiset järjestelmät, koneen päivitys ym.: TAIT-167 Yleinen IT',
  '- Palkattomat vapaat: TAIT-98 Palkattomat vapaat. Muistuta käyttäjää ilmoittamaan palkattomasta vapaasta palkanmaksuun.',
  '- Strategiatyö: TAIT-218 Strategia',
  '- Rekrytointi: TAIT-148 Rekrytointi',
  '- Perehdytys: käyttäjän oma LAU-tiketti, jonka mentori on tehnyt (projekti Lähtölaukaisu)',
  '- Opiskelu: käyttäjän oma OP-tiketti (projekti Opiskelu)',
  '- Myynti: TAIT-138 Myynti - Yleinen. Jos asiakaskohtainen myyntitiketti on olemassa, valitse se.',
  '- Markkinointi: TAIT-194 Markkinointi ja mainostus',
  '- Tietotiistai: DOIT-238',
  '- Touhutorstai: DOIT-40',
  '- Toimiston pyöritys (kauppatilaukset, huolto, kukkien kastelu): TAIT-163 Toimiston ylläpito',
  '- Matkalaskut, kuitit ja muu projekteihin liittymätön taloushallinto: TAIT-105 Taloushallinto',
];

describe('CHG-8 vacation season holiday guidance', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('AC-1: the holiday line states the 1.4.–31.3. vacation season rule chosen by the leave day', () => {
    expect(holidayLine).toContain('lomakauden "Lomat <vuosi>" -tiketti');
    expect(holidayLine).toContain('Lomakausi on 1.4.–31.3.');
    expect(holidayLine).toContain('jos lomapäivä on huhti–joulukuussa, vuosi on lomapäivän vuosi');
    expect(holidayLine).toContain('jos lomapäivä on tammi–maaliskuussa, vuosi on edellinen vuosi');
    expect(holidayLine).toContain('Valitse tiketti lomapäivän, ei kirjauspäivän, mukaan');
    expect(DEFAULT_WORKLOG_INSTRUCTIONS).not.toContain('kuluvan vuoden');
    expect(DEFAULT_WORKLOG_INSTRUCTIONS).not.toContain('kuluvalla vuodella');
  });

  it('AC-2: the holiday line gives worked examples for the 31.3. and 1.4. boundaries and January–March', () => {
    expect(holidayLine).toContain('1.4.2026–31.12.2026 → Lomat 2026');
    expect(holidayLine).toContain('15.1.2027 ja 31.3.2027 → Lomat 2026');
    expect(holidayLine).toContain('1.4.2027 → Lomat 2027');
  });

  it('AC-3: initialize with WORKLOG_INSTRUCTIONS unset returns the season line with get_issues search and other lines unchanged', async () => {
    vi.stubEnv('WORKLOG_INSTRUCTIONS', undefined);
    const instructions = await initializeInstructions();
    expect(instructions).toBe(DEFAULT_WORKLOG_INSTRUCTIONS);
    const lines = instructions!.split('\n');
    expect(lines.filter((line) => line !== holidayLine)).toEqual(previousDefaultLines);
    expect(lines[5]).toBe(holidayLine);
    expect(holidayLine).toContain('Hae tiketti get_issues-työkalulla hakusanalla "Lomat" ja lomakauden vuodella');
    expect(holidayLine).toContain('esimerkki: TAIT-269 Lomat 2026');
    expect(holidayLine).toContain('Älä käytä aina TAIT-269:ää.');
  });

  it('AC-4: create_worklog still creates leave on any issue, with or without an override, without consulting the guidance', async () => {
    for (const override of [undefined, 'Kirjaa lomat minne haluat.']) {
      vi.stubEnv('WORKLOG_INSTRUCTIONS', override);
      const fetcher = vi.fn(async (url: string | URL | Request) => {
        const href = String(url);
        if (href.includes('/rest/api/3/search/jql')) {
          return new Response(JSON.stringify({ issues: [{ id: '10500', key: 'OTHER-1' }] }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            tempoWorklogId: 77,
            issue: { id: 10500 },
            author: { accountId: 'user-id' },
            timeSpentSeconds: 27000,
            startDate: '2027-03-31',
          }),
          { status: 200 },
        );
      });
      const handler = createTempoMcpHandler('tempo-token', fetcher as unknown as typeof fetch, {
        baseUrl: 'https://api.atlassian.com/ex/jira/cloud',
        accessToken: 'jira-token',
      });
      const response = await handler.fetch(
        new Request('https://example.test/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'create_worklog',
              arguments: {
                issueKey: 'OTHER-1',
                timeSpentSeconds: 27000,
                startDate: '2027-03-31',
                authorAccountId: 'user-id',
              },
            },
          }),
        }),
      );
      expect(response.status).toBe(200);
      const data = (await response.text())
        .split('\n')
        .find((line) => line.startsWith('data: '))
        ?.slice(6);
      const payload = JSON.parse(data!) as { result: { isError?: boolean; content: Array<{ text: string }> } };
      expect(payload.result.isError).not.toBe(true);
      expect(payload.result.content[0]?.text).toBe('Created Tempo worklog 77 on OTHER-1.');
      const urls = fetcher.mock.calls.map(([url]) => String(url));
      expect(urls.some((url) => url.endsWith('/worklogs'))).toBe(true);
      expect(urls.some((url) => url.includes('/worklogs/user/'))).toBe(false);
      await handler.close();
    }
  });

  it('AC-6: the holiday line tells the client to check season hours with summarize_worklogs and warn over 187,5 h without blocking', () => {
    expect(holidayLine).toContain('Ennen loman kirjausta tarkista summarize_worklogs-työkalulla');
    for (const filter of [
      'issueKeys',
      'authorAccountId',
      'get_users',
      'from = lomakauden 1.4.',
      'to = seuraavan vuoden 31.3.',
    ]) {
      expect(holidayLine).toContain(filter);
    }
    expect(holidayLine).toContain('ylittävät yhteensä 187,5 h (5 viikkoa = 25 työpäivää × 7,5 h)');
    expect(holidayLine).toContain('kerro siitä käyttäjälle ja kysy, kirjataanko silti');
    expect(holidayLine).toContain('Älä estä kirjausta: jos käyttäjä haluaa, kirjaa loma.');
  });
});
