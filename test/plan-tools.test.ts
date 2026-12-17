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

const jiraProjects =
  (projects: Array<{ id: string; key: string; name: string }>): Route =>
  (url) => {
    const match = /^\/ex\/jira\/cloud-id\/rest\/api\/3\/project\/([^/]+)$/.exec(url.pathname);
    if (!match) return undefined;
    const project = projects.find(({ id }) => id === match[1]);
    return project
      ? json({ ...project, projectTypeKey: 'software' })
      : new Response('{"errorMessages":["No project could be found"]}', { status: 404 });
  };

const projectCalls = (fetcher: ReturnType<typeof mockFetch>) =>
  fetcher.mock.calls.map(([input]) => new URL(String(input))).filter(({ pathname }) => pathname.includes('/project/'));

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

  const projectPlans = () =>
    tempo('GET', '/plans', () =>
      json({
        results: [
          { id: 1, planItem: { id: '10000', type: 'PROJECT' }, startDate: '2026-12-01', endDate: '2026-12-02' },
          { id: 2, planItem: { id: '10042', type: 'ISSUE' }, startDate: '2026-12-01', endDate: '2026-12-02' },
          { id: 3, planItem: { id: '10000', type: 'PROJECT' }, startDate: '2026-12-03', endDate: '2026-12-04' },
          { id: 4, planItem: { id: '10001', type: 'PROJECT' }, startDate: '2026-12-05', endDate: '2026-12-06' },
        ],
        metadata: {},
      }),
    );

  it('AC-6: adds key and name to PROJECT plan items, asking Jira once per distinct project id', async () => {
    const fetcher = mockFetch(
      projectPlans(),
      jiraIssues([{ id: '10042', key: 'PROJ-42' }]),
      jiraProjects([
        { id: '10000', key: 'APP', name: 'App' },
        { id: '10001', key: 'WEB', name: 'Web' },
      ]),
    );

    const result = await callTool(fetcher, 'get_plans', {});

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      planCount: 4,
      plans: [
        { id: 1, planItem: { id: '10000', type: 'PROJECT', key: 'APP', name: 'App' } },
        { id: 2, planItem: { id: '10042', type: 'ISSUE', key: 'PROJ-42' } },
        { id: 3, planItem: { id: '10000', type: 'PROJECT', key: 'APP', name: 'App' } },
        { id: 4, planItem: { id: '10001', type: 'PROJECT', key: 'WEB', name: 'Web' } },
      ],
    });
    expect((result.structuredContent!.plans as Array<{ planItem: object }>)[1]!.planItem).not.toHaveProperty('name');
    expect(
      projectCalls(fetcher)
        .map(({ pathname }) => pathname)
        .sort(),
    ).toEqual(['/ex/jira/cloud-id/rest/api/3/project/10000', '/ex/jira/cloud-id/rest/api/3/project/10001']);
    const jiraCall = fetcher.mock.calls.find(([input]) => String(input).includes('/search/jql'));
    expect(bodyOf(jiraCall![1]!).jql).toBe('id in (10042)');
  });

  it.each([
    ['404', () => new Response('{"errorMessages":["No project could be found"]}', { status: 404 })],
    ['500', () => new Response('Internal error', { status: 500 })],
  ])(
    'AC-8: still returns PROJECT plans without key and name when the project lookup fails with %s',
    async (_c, fail) => {
      const fetcher = mockFetch(
        projectPlans(),
        jiraIssues([{ id: '10042', key: 'PROJ-42' }]),
        (url) => (url.pathname.endsWith('/project/10001') ? fail() : undefined),
        jiraProjects([{ id: '10000', key: 'APP', name: 'App' }]),
      );

      const result = await callTool(fetcher, 'get_plans', {});

      expect(result.isError).toBeFalsy();
      const plans = result.structuredContent!.plans as Array<{ id: number; planItem: Record<string, unknown> }>;
      expect(plans).toHaveLength(4);
      expect(plans[0]!.planItem).toMatchObject({ key: 'APP', name: 'App' });
      expect(plans[3]!.planItem).toEqual({ id: '10001', type: 'PROJECT' });
    },
  );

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

describe('create_plan', () => {
  const createdPlan = (body: Record<string, unknown>) => ({
    id: 77,
    assignee: { id: body.assigneeId, type: 'USER' },
    planItem: { id: body.planItemId, type: body.planItemType },
    startDate: body.startDate,
    endDate: body.endDate,
    plannedSecondsPerDay: body.plannedSeconds,
  });

  it('AC-3: resolves an issue key to the Jira issue id and creates an ISSUE plan', async () => {
    const fetcher = mockFetch(
      (url, init) =>
        url.pathname === '/4/plans' && init.method === 'POST' ? json(createdPlan(bodyOf(init))) : undefined,
      jiraIssues([{ id: '10042', key: 'PROJ-42' }]),
    );

    const result = await callTool(fetcher, 'create_plan', {
      issueKey: 'PROJ-42',
      assigneeAccountId: 'user-id',
      startDate: '2026-12-14',
      endDate: '2026-12-18',
      secondsPerDay: 14400,
      includeNonWorkingDays: false,
      description: 'Implementation',
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      id: 77,
      planItem: { id: '10042', type: 'ISSUE', key: 'PROJ-42' },
    });
    expect(result.content[0]!.text).toBe('Created Tempo plan 77 on PROJ-42.');
    const calls = tempoCalls(fetcher);
    expect(calls).toHaveLength(1);
    expect(bodyOf(calls[0]!.init)).toEqual({
      assigneeId: 'user-id',
      assigneeType: 'USER',
      planItemId: '10042',
      planItemType: 'ISSUE',
      startDate: '2026-12-14',
      endDate: '2026-12-18',
      plannedSeconds: 14400,
      effortPersistenceType: 'SECONDS_PER_DAY',
      includeNonWorkingDays: false,
      description: 'Implementation',
    });
  });

  it('AC-3: creates a plan for an explicit PROJECT plan item without a Jira issue lookup', async () => {
    const fetcher = mockFetch((url, init) =>
      url.pathname === '/4/plans' && init.method === 'POST' ? json(createdPlan(bodyOf(init))) : undefined,
    );

    const result = await callTool(fetcher, 'create_plan', {
      planItemId: '10000',
      planItemType: 'PROJECT',
      assigneeAccountId: 'user-id',
      startDate: '2026-12-14',
      endDate: '2026-12-18',
      secondsPerDay: 7200,
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ id: 77, planItem: { id: '10000', type: 'PROJECT' } });
    expect(tempoCalls(fetcher)).toHaveLength(1);
    expect(fetcher.mock.calls.some(([input]) => String(input).includes('/search/jql'))).toBe(false);
    expect(bodyOf(tempoCalls(fetcher)[0]!.init)).toMatchObject({ planItemId: '10000', planItemType: 'PROJECT' });
  });

  it('AC-7: returns the created PROJECT plan item with the project key and name', async () => {
    const fetcher = mockFetch(
      (url, init) =>
        url.pathname === '/4/plans' && init.method === 'POST' ? json(createdPlan(bodyOf(init))) : undefined,
      jiraProjects([{ id: '10000', key: 'APP', name: 'App' }]),
    );

    const result = await callTool(fetcher, 'create_plan', {
      planItemId: '10000',
      planItemType: 'PROJECT',
      assigneeAccountId: 'user-id',
      startDate: '2026-12-14',
      endDate: '2026-12-18',
      secondsPerDay: 7200,
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      id: 77,
      planItem: { id: '10000', type: 'PROJECT', key: 'APP', name: 'App' },
    });
    expect(projectCalls(fetcher).map(({ pathname }) => pathname)).toEqual([
      '/ex/jira/cloud-id/rest/api/3/project/10000',
    ]);
  });

  const base = { assigneeAccountId: 'user-id', startDate: '2026-12-14', endDate: '2026-12-18', secondsPerDay: 3600 };
  it.each([
    [
      'both an issue key and a plan item',
      { ...base, issueKey: 'PROJ-42', planItemId: '10000', planItemType: 'PROJECT' },
    ],
    ['an issue key and a plan item type', { ...base, issueKey: 'PROJ-42', planItemType: 'PROJECT' }],
    ['a plan item id without a type', { ...base, planItemId: '10000' }],
    ['a plan item type without an id', { ...base, planItemType: 'PROJECT' }],
    ['no target', base],
    ['no assignee', { issueKey: 'PROJ-42', startDate: '2026-12-14', endDate: '2026-12-18', secondsPerDay: 3600 }],
    ['an end date before the start date', { ...base, issueKey: 'PROJ-42', endDate: '2026-12-01' }],
  ])('AC-3: rejects %s without calling Tempo or Jira', async (_case, args) => {
    const fetcher = mockFetch();
    const result = await callTool(fetcher, 'create_plan', args);
    expect(result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  const createServer = () =>
    mockFetch((url, init) =>
      url.pathname === '/4/plans' && init.method === 'POST' ? json(createdPlan(bodyOf(init))) : undefined,
    );
  const projectTarget = { ...base, planItemId: '10000', planItemType: 'PROJECT' };

  it('AC-1: sends a supplied startTime unchanged in the Tempo create body', async () => {
    const fetcher = createServer();
    const result = await callTool(fetcher, 'create_plan', { ...projectTarget, startTime: '09:30' });
    expect(result.isError).toBeFalsy();
    expect(bodyOf(tempoCalls(fetcher)[0]!.init)).toMatchObject({ startTime: '09:30' });
  });

  it('AC-1: sends no startTime when it is left out', async () => {
    const fetcher = createServer();
    const result = await callTool(fetcher, 'create_plan', projectTarget);
    expect(result.isError).toBeFalsy();
    expect(bodyOf(tempoCalls(fetcher)[0]!.init)).not.toHaveProperty('startTime');
  });

  it.each(['9:30', '24:00', '09:60', '09:30:00', 'noon'])(
    'AC-1: rejects the invalid startTime %s without calling Tempo or Jira',
    async (startTime) => {
      const fetcher = mockFetch();
      const result = await callTool(fetcher, 'create_plan', { ...base, issueKey: 'PROJ-42', startTime });
      expect(result.isError).toBe(true);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it('AC-6: returns Tempo errors as tool errors', async () => {
    const fetcher = mockFetch(tempo('POST', '/plans', () => new Response('Plan cannot be created', { status: 400 })));
    const result = await callTool(fetcher, 'create_plan', { ...base, planItemId: '10000', planItemType: 'PROJECT' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Tempo API returned 400: Plan cannot be created');
  });

  it('AC-6: returns Jira lookup errors as tool errors without calling Tempo', async () => {
    const fetcher = mockFetch(jiraIssues([]));
    const result = await callTool(fetcher, 'create_plan', { ...base, issueKey: 'PROJ-404' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('PROJ-404 was not found');
    expect(tempoCalls(fetcher)).toHaveLength(0);
  });
});

describe('update_plan', () => {
  const currentPlan = {
    id: 77,
    assignee: { id: 'user-id', type: 'USER' },
    planItem: { id: '10042', type: 'ISSUE' },
    startDate: '2026-12-14',
    endDate: '2026-12-18',
    startTime: '09:00',
    effortPersistenceType: 'SECONDS_PER_DAY',
    plannedSecondsPerDay: 14400,
    includeNonWorkingDays: false,
    description: 'Implementation',
    rule: 'NEVER',
  };

  function planServer(current: Record<string, unknown> = currentPlan, ...extra: Route[]) {
    return mockFetch(
      ...extra,
      tempo('GET', '/plans/77', () => json(current)),
      (url, init) =>
        url.pathname === '/4/plans/77' && init.method === 'PUT'
          ? json({ ...current, id: 77, planItem: { id: bodyOf(init).planItemId, type: bodyOf(init).planItemType } })
          : undefined,
      jiraIssues([
        { id: '10042', key: 'PROJ-42' },
        { id: '10099', key: 'PROJ-99' },
      ]),
    );
  }
  const putBody = (fetcher: ReturnType<typeof mockFetch>) =>
    bodyOf(tempoCalls(fetcher).find(({ init }) => init.method === 'PUT')!.init);

  it('AC-4: reads the plan and PUTs it with untouched fields preserved and supplied fields changed', async () => {
    const fetcher = planServer();

    const result = await callTool(fetcher, 'update_plan', { planId: 77, endDate: '2026-12-19', secondsPerDay: 7200 });

    expect(result.isError).toBeFalsy();
    expect(result.content[0]!.text).toBe('Updated Tempo plan 77.');
    expect(result.structuredContent).toMatchObject({ id: 77, planItem: { id: '10042', key: 'PROJ-42' } });
    const calls = tempoCalls(fetcher);
    expect(calls.map(({ init }) => init.method ?? 'GET')).toEqual(['GET', 'PUT']);
    expect(putBody(fetcher)).toEqual({
      assigneeId: 'user-id',
      assigneeType: 'USER',
      planItemId: '10042',
      planItemType: 'ISSUE',
      startDate: '2026-12-14',
      endDate: '2026-12-19',
      plannedSeconds: 7200,
      effortPersistenceType: 'SECONDS_PER_DAY',
      includeNonWorkingDays: false,
      description: 'Implementation',
      startTime: '09:00',
      rule: 'NEVER',
    });
  });

  it('AC-4: preserves the planned time and changes the assignee', async () => {
    const fetcher = planServer();
    await callTool(fetcher, 'update_plan', { planId: 77, assigneeAccountId: 'other-user' });
    expect(putBody(fetcher)).toMatchObject({
      assigneeId: 'other-user',
      assigneeType: 'USER',
      plannedSeconds: 14400,
      effortPersistenceType: 'SECONDS_PER_DAY',
      startDate: '2026-12-14',
      endDate: '2026-12-18',
    });
  });

  it('AC-4: preserves total-seconds planning when secondsPerDay is not supplied', async () => {
    const fetcher = planServer({
      ...currentPlan,
      effortPersistenceType: 'TOTAL_SECONDS',
      plannedSecondsPerDay: undefined,
      totalPlannedSeconds: 36000,
    });
    await callTool(fetcher, 'update_plan', { planId: 77, description: 'Review' });
    expect(putBody(fetcher)).toMatchObject({
      plannedSeconds: 36000,
      effortPersistenceType: 'TOTAL_SECONDS',
      description: 'Review',
    });
  });

  it('AC-4: retargets the plan by issue key', async () => {
    const fetcher = planServer();
    const result = await callTool(fetcher, 'update_plan', { planId: 77, issueKey: 'PROJ-99' });
    expect(putBody(fetcher)).toMatchObject({
      planItemId: '10099',
      planItemType: 'ISSUE',
      description: 'Implementation',
    });
    expect(result.structuredContent).toMatchObject({ planItem: { id: '10099', type: 'ISSUE', key: 'PROJ-99' } });
  });

  it('AC-4: retargets the plan to an explicit PROJECT plan item', async () => {
    const fetcher = planServer();
    await callTool(fetcher, 'update_plan', { planId: 77, planItemId: '10000', planItemType: 'PROJECT' });
    expect(putBody(fetcher)).toMatchObject({ planItemId: '10000', planItemType: 'PROJECT', plannedSeconds: 14400 });
  });

  it('AC-7: returns the updated PROJECT plan item with the project key and name', async () => {
    const fetcher = planServer(currentPlan, jiraProjects([{ id: '10000', key: 'APP', name: 'App' }]));
    const result = await callTool(fetcher, 'update_plan', { planId: 77, planItemId: '10000', planItemType: 'PROJECT' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      id: 77,
      planItem: { id: '10000', type: 'PROJECT', key: 'APP', name: 'App' },
    });
  });

  const recurringPlan = {
    ...currentPlan,
    startDate: '2026-11-16',
    endDate: '2027-03-26',
    startTime: '09:30',
    plannedSecondsPerDay: 25200,
    rule: 'WEEKLY',
    recurrenceEndDate: '2027-03-26',
  };
  const recurringBody = {
    assigneeId: 'user-id',
    assigneeType: 'USER',
    planItemId: '10042',
    planItemType: 'ISSUE',
    startDate: '2026-11-16',
    endDate: '2027-03-26',
    plannedSeconds: 25200,
    effortPersistenceType: 'SECONDS_PER_DAY',
    includeNonWorkingDays: false,
    description: 'Implementation',
    startTime: '09:30',
    rule: 'WEEKLY',
    recurrenceEndDate: '2027-03-26',
  };

  it("AC-2: sends the caller's recurrenceEndDate, overriding the plan's current value", async () => {
    const fetcher = planServer(recurringPlan);
    const result = await callTool(fetcher, 'update_plan', { planId: 77, recurrenceEndDate: '2027-02-26' });
    expect(result.isError).toBeFalsy();
    expect(putBody(fetcher)).toEqual({ ...recurringBody, recurrenceEndDate: '2027-02-26' });
  });

  it("AC-2: the caller's recurrenceEndDate wins over the new endDate", async () => {
    const fetcher = planServer(recurringPlan);
    await callTool(fetcher, 'update_plan', { planId: 77, endDate: '2026-12-30', recurrenceEndDate: '2027-01-15' });
    expect(putBody(fetcher)).toMatchObject({ endDate: '2026-12-30', recurrenceEndDate: '2027-01-15' });
  });

  it('AC-2: sends a recurrenceEndDate given for a NEVER-rule plan', async () => {
    const fetcher = planServer();
    await callTool(fetcher, 'update_plan', { planId: 77, recurrenceEndDate: '2026-12-31' });
    expect(putBody(fetcher)).toMatchObject({ rule: 'NEVER', recurrenceEndDate: '2026-12-31' });
  });

  it('AC-3: splitting a recurring plan by endDate sends the new endDate as recurrenceEndDate', async () => {
    const fetcher = planServer(recurringPlan);
    const result = await callTool(fetcher, 'update_plan', { planId: 77, endDate: '2026-12-30' });
    expect(result.isError).toBeFalsy();
    expect(putBody(fetcher)).toEqual({ ...recurringBody, endDate: '2026-12-30', recurrenceEndDate: '2026-12-30' });
  });

  it("AC-3: sends the plan's endDate for a recurring plan without a recurrenceEndDate", async () => {
    const fetcher = planServer({ ...recurringPlan, recurrenceEndDate: undefined });
    await callTool(fetcher, 'update_plan', { planId: 77, description: 'Review' });
    expect(putBody(fetcher)).toEqual({ ...recurringBody, description: 'Review', recurrenceEndDate: '2027-03-26' });
  });

  it("AC-3: sends the plan's endDate when Tempo returns a null recurrenceEndDate", async () => {
    const fetcher = planServer({ ...recurringPlan, endDate: '2027-03-19', recurrenceEndDate: null });
    await callTool(fetcher, 'update_plan', { planId: 77, secondsPerDay: 3600 });
    expect(putBody(fetcher)).toMatchObject({ endDate: '2027-03-19', recurrenceEndDate: '2027-03-19' });
  });

  it('AC-4: a description-only update of a recurring plan keeps recurrenceEndDate, startTime and rule', async () => {
    const fetcher = planServer(recurringPlan);
    await callTool(fetcher, 'update_plan', { planId: 77, description: 'Review' });
    expect(putBody(fetcher)).toEqual({ ...recurringBody, description: 'Review' });
  });

  it('AC-4: a NEVER-rule plan without recurrenceEndDate gets none in the PUT body', async () => {
    const fetcher = planServer();
    await callTool(fetcher, 'update_plan', { planId: 77, endDate: '2026-12-19' });
    expect(putBody(fetcher)).not.toHaveProperty('recurrenceEndDate');
  });

  it.each([
    ['an invalid recurrenceEndDate', { planId: 77, recurrenceEndDate: '26.3.2027' }],
    ['no fields to update', { planId: 77 }],
    [
      'both an issue key and a plan item',
      { planId: 77, issueKey: 'PROJ-99', planItemId: '10000', planItemType: 'PROJECT' },
    ],
    ['a plan item id without a type', { planId: 77, planItemId: '10000' }],
    ['a plan item type without an id', { planId: 77, planItemType: 'PROJECT' }],
  ])('AC-4: rejects %s without calling Tempo', async (_case, args) => {
    const fetcher = mockFetch();
    const result = await callTool(fetcher, 'update_plan', args);
    expect(result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('AC-6: returns Tempo errors as tool errors', async () => {
    const fetcher = mockFetch(tempo('GET', '/plans/77', () => new Response('Plan not found', { status: 404 })));
    const result = await callTool(fetcher, 'update_plan', { planId: 77, description: 'x' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Tempo API returned 404: Plan not found');
    expect(tempoCalls(fetcher)).toHaveLength(1);
  });
});

describe('delete_plan', () => {
  it('AC-5: sends DELETE /plans/{id} when confirmed and returns planId and deleted', async () => {
    const fetcher = mockFetch(tempo('DELETE', '/plans/77', () => new Response(null, { status: 204 })));

    const result = await callTool(fetcher, 'delete_plan', { planId: 77, confirm: true });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ planId: 77, deleted: true });
    expect(tempoCalls(fetcher).map(({ url, init }) => `${init.method} ${url.pathname}`)).toEqual([
      'DELETE /4/plans/77',
    ]);
  });

  it.each([
    ['confirm missing', { planId: 77 }],
    ['confirm false', { planId: 77, confirm: false }],
    ['confirm as a string', { planId: 77, confirm: 'true' }],
  ])('AC-5: rejects deletion with %s without calling Tempo', async (_case, args) => {
    const fetcher = mockFetch();
    const result = await callTool(fetcher, 'delete_plan', args);
    expect(result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('AC-6: returns Tempo errors as tool errors', async () => {
    const fetcher = mockFetch(tempo('DELETE', '/plans/77', () => new Response('Plan not found', { status: 404 })));
    const result = await callTool(fetcher, 'delete_plan', { planId: 77, confirm: true });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Tempo API returned 404');
  });
});

describe('plan tool descriptions', () => {
  it('AC-5: create_plan and update_plan descriptions give the daily-load guidance', async () => {
    const fetcher = mockFetch();
    const handler = createTempoMcpHandler('tempo-token', fetcher as unknown as typeof fetch, jiraConfig);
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
    const { result } = JSON.parse(data!) as { result: { tools: Array<{ name: string; description?: string }> } };

    for (const name of ['create_plan', 'update_plan']) {
      const description = result.tools.find((tool) => tool.name === name)?.description ?? '';
      expect(description).toContain('get_plans');
      expect(description).toContain('7.5 h');
      expect(description).toMatch(/overlap/i);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
