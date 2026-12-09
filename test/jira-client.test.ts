import { describe, expect, it, vi } from 'vitest';
import { JiraClient } from '../src/jira-client.js';

describe('JiraClient', () => {
  it('AC-4: returns filtered user and account ID mappings', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify([
          { accountId: 'id-alice', displayName: 'Alice Example', emailAddress: 'alice@example.com', active: true },
          { accountId: 'id-bob', displayName: 'Bob Example', emailAddress: 'bob@example.com', active: true },
        ]),
        { status: 200 },
      ),
    );
    const client = new JiraClient(
      {
        baseUrl: 'https://example.atlassian.net/',
        accessToken: 'user-access-token',
      },
      fetcher,
    );

    await expect(client.getUsers('alice')).resolves.toEqual([
      { accountId: 'id-alice', displayName: 'Alice Example', emailAddress: 'alice@example.com', active: true },
    ]);
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      'https://example.atlassian.net/rest/api/3/users/search?startAt=0&maxResults=1000',
    );
    expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: 'Bearer user-access-token' });
  });

  it('AC-4: explains a missing Atlassian sign-in', async () => {
    await expect(new JiraClient({}).getUsers()).rejects.toThrow('signed-in Atlassian account');
  });

  it('AC-4: searches and deduplicates issue picker results', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          sections: [
            { issues: [{ id: 101, key: 'APP-1', summaryText: 'Build search' }] },
            {
              issues: [
                { id: 101, key: 'APP-1', summaryText: 'Build search' },
                { id: 102, key: 'APP-2', summaryText: 'Fix search' },
              ],
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const client = new JiraClient({ baseUrl: 'https://jira.example', accessToken: 'token' }, fetcher);

    await expect(client.getIssues('search', 10, 'APP')).resolves.toEqual([
      { id: '101', key: 'APP-1', summary: 'Build search' },
      { id: '102', key: 'APP-2', summary: 'Fix search' },
    ]);
    expect(fetcher.mock.calls[0]?.[0]).toContain('currentJQL=project+%3D+%22APP%22');
  });

  it('AC-4: resolves issue IDs to keys in one JQL request', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          issues: [
            { id: '101', key: 'APP-1' },
            { id: '102', key: 'APP-2' },
          ],
        }),
        { status: 200 },
      ),
    );
    const client = new JiraClient({ baseUrl: 'https://jira.example', accessToken: 'token' }, fetcher);

    const result = await client.getIssueKeys(['101', '102']);

    expect(Object.fromEntries(result)).toEqual({ '101': 'APP-1', '102': 'APP-2' });
    expect(JSON.parse(fetcher.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      jql: 'id in (101,102)',
      fields: [],
      maxResults: 2,
    });
  });

  it('AC-4: resolves an issue key to its Jira ID', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          issues: [{ id: '10042', key: 'SOM-2' }],
        }),
        { status: 200 },
      ),
    );
    const client = new JiraClient({ baseUrl: 'https://jira.example', accessToken: 'token' }, fetcher);

    await expect(client.getIssueId('SOM-2')).resolves.toBe('10042');
    expect(JSON.parse(fetcher.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      jql: 'key = "SOM-2"',
      fields: [],
      maxResults: 1,
    });
  });
});

describe('JiraClient projects', () => {
  const jiraProject = {
    self: 'https://jira.example/rest/api/3/project/10001',
    id: '10001',
    key: 'APP',
    name: 'App',
    projectTypeKey: 'software',
    lead: { accountId: 'id-alice', displayName: 'Alice Example', active: true },
    avatarUrls: {},
  };
  const mapped = {
    id: '10001',
    key: 'APP',
    name: 'App',
    projectTypeKey: 'software',
    lead: { accountId: 'id-alice', displayName: 'Alice Example' },
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it.each(['10001', 'APP'])('AC-1: gets one project by id or key (%s) with the user token', async (idOrKey) => {
    const fetcher = vi.fn().mockResolvedValue(json(jiraProject));
    const client = new JiraClient({ baseUrl: 'https://jira.example/', accessToken: 'token' }, fetcher);

    await expect(client.getProject(idOrKey)).resolves.toEqual(mapped);
    expect(fetcher.mock.calls[0]?.[0]).toBe(`https://jira.example/rest/api/3/project/${idOrKey}`);
    expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: 'Bearer token' });
  });

  it('AC-1: URL-encodes the project id or key and omits a missing lead', async () => {
    const fetcher = vi.fn().mockResolvedValue(json({ id: 5, key: 'A B', name: 'Odd', projectTypeKey: 'business' }));
    const client = new JiraClient({ baseUrl: 'https://jira.example', accessToken: 'token' }, fetcher);

    await expect(client.getProject('A B')).resolves.toEqual({
      id: '5',
      key: 'A B',
      name: 'Odd',
      projectTypeKey: 'business',
    });
    expect(fetcher.mock.calls[0]?.[0]).toBe('https://jira.example/rest/api/3/project/A%20B');
  });

  it('AC-1: throws the not-found message for a 404', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('{"errorMessages":["No project"]}', { status: 404 }));
    const client = new JiraClient({ baseUrl: 'https://jira.example', accessToken: 'token' }, fetcher);

    await expect(client.getProject('NOPE')).rejects.toThrow(
      'Jira project NOPE was not found or is not visible to your Jira account',
    );
  });

  it('AC-1: throws the Jira API error for other failures', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('Unauthorized', { status: 401 }));
    const client = new JiraClient({ baseUrl: 'https://jira.example', accessToken: 'token' }, fetcher);

    await expect(client.getProject('APP')).rejects.toThrow('Jira API returned 401: Unauthorized');
  });

  it('AC-2: requests project search with startAt, maxResults and expand=lead and no query', async () => {
    const fetcher = vi.fn().mockResolvedValue(json({ values: [jiraProject], isLast: true }));
    const client = new JiraClient({ baseUrl: 'https://jira.example', accessToken: 'token' }, fetcher);

    await expect(client.getProjects()).resolves.toEqual([mapped]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const url = new URL(fetcher.mock.calls[0]?.[0] as string);
    expect(url.pathname).toBe('/rest/api/3/project/search');
    expect(url.searchParams.get('startAt')).toBe('0');
    expect(url.searchParams.get('maxResults')).toBe('50');
    expect(url.searchParams.get('expand')).toBe('lead');
    expect(url.searchParams.has('query')).toBe(false);
    expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: 'Bearer token' });
  });

  it('AC-2: follows pages until isLast', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json({ values: [jiraProject, { ...jiraProject, id: '10002', key: 'WEB' }], isLast: false }),
      )
      .mockResolvedValueOnce(json({ values: [{ ...jiraProject, id: '10003', key: 'OPS' }], isLast: true }));
    const client = new JiraClient({ baseUrl: 'https://jira.example', accessToken: 'token' }, fetcher);

    const projects = await client.getProjects(50);

    expect(projects.map(({ key }) => key)).toEqual(['APP', 'WEB', 'OPS']);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new URL(fetcher.mock.calls[1]?.[0] as string).searchParams.get('startAt')).toBe('2');
  });

  it('AC-2: stops reading pages once the limit is reached', async () => {
    const page = (start: number) =>
      json({
        values: Array.from({ length: 2 }, (_, i) => ({ ...jiraProject, id: String(start + i), key: `P${start + i}` })),
        isLast: false,
      });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(page(0))
      .mockResolvedValueOnce(page(2))
      .mockResolvedValueOnce(page(4));
    const client = new JiraClient({ baseUrl: 'https://jira.example', accessToken: 'token' }, fetcher);

    const projects = await client.getProjects(3);

    expect(projects.map(({ key }) => key)).toEqual(['P0', 'P1', 'P2']);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
