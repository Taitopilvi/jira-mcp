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
        email: 'service@example.com',
        apiToken: 'token',
      },
      fetcher,
    );

    await expect(client.getUsers('alice')).resolves.toEqual([
      { accountId: 'id-alice', displayName: 'Alice Example', emailAddress: 'alice@example.com', active: true },
    ]);
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      'https://example.atlassian.net/rest/api/3/users/search?startAt=0&maxResults=1000',
    );
    expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: expect.stringMatching(/^Basic /) });
  });

  it('AC-4: explains missing Jira configuration', async () => {
    await expect(new JiraClient({}).getUsers()).rejects.toThrow('JiraBaseUrl');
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
    const client = new JiraClient({ baseUrl: 'https://jira.example', email: 'a@b.c', apiToken: 'token' }, fetcher);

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
    const client = new JiraClient({ baseUrl: 'https://jira.example', email: 'a@b.c', apiToken: 'token' }, fetcher);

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
    const client = new JiraClient({ baseUrl: 'https://jira.example', email: 'a@b.c', apiToken: 'token' }, fetcher);

    await expect(client.getIssueId('SOM-2')).resolves.toBe('10042');
    expect(JSON.parse(fetcher.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      jql: 'key = "SOM-2"',
      fields: [],
      maxResults: 1,
    });
  });
});
