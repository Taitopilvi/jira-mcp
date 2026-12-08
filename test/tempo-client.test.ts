import { describe, expect, it, vi } from 'vitest';
import { TempoClient } from '../src/tempo-client.js';

describe('TempoClient', () => {
  it('AC-4: creates a v4 worklog using issueId', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          tempoWorklogId: 42,
          issue: { id: 10042 },
          timeSpentSeconds: 3600,
          startDate: '2026-08-01',
        }),
        { status: 200 },
      ),
    );
    const client = new TempoClient('token', 'https://api.tempo.io/4', fetcher);

    await client.createWorklog({
      issueId: '10042',
      authorAccountId: 'user-id',
      timeSpentSeconds: 3600,
      startDate: '2026-08-01',
    });

    const body = JSON.parse(fetcher.mock.calls[0]?.[1]?.body as string);
    expect(body.issueId).toBe('10042');
    expect(body).not.toHaveProperty('issueKey');
  });

  it('AC-4: gets and updates a worklog with the Tempo ID', async () => {
    const worklog = {
      tempoWorklogId: 42,
      issue: { id: 10042 },
      author: { accountId: 'user-id' },
      timeSpentSeconds: 3600,
      startDate: '2026-09-04',
    };
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(worklog), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...worklog, timeSpentSeconds: 7200 }), { status: 200 }));
    const client = new TempoClient('token', 'https://api.tempo.io/4', fetcher);

    await expect(client.getWorklog(42)).resolves.toMatchObject({ tempoWorklogId: 42 });
    await client.updateWorklog(42, {
      issueId: '10042',
      authorAccountId: 'user-id',
      timeSpentSeconds: 7200,
      startDate: '2026-09-04',
    });

    expect(fetcher.mock.calls[0]?.[0]).toBe('https://api.tempo.io/4/worklogs/42');
    expect(fetcher.mock.calls[1]?.[1]?.method).toBe('PUT');
  });

  it('AC-4: handles Tempo delete responses without a JSON body', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const client = new TempoClient('token', 'https://api.tempo.io/4', fetcher);

    await expect(client.deleteWorklog(42)).resolves.toBeUndefined();
    expect(fetcher.mock.calls[0]?.[1]?.method).toBe('DELETE');
  });

  it('AC-4: follows pagination links', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [{ tempoWorklogId: 1, timeSpentSeconds: 3600, startDate: '2026-08-01' }],
            metadata: { next: 'https://api.tempo.io/4/worklogs?offset=1000' },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [{ tempoWorklogId: 2, timeSpentSeconds: 1800, startDate: '2026-08-02' }],
            metadata: {},
          }),
          { status: 200 },
        ),
      );

    const client = new TempoClient('token', 'https://api.tempo.io/4', fetcher);
    const result = await client.listWorklogs({ from: '2026-08-01', to: '2026-08-02' });

    expect(result).toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]?.[0]).toContain('limit=1000');
  });

  it('AC-4: uses the dedicated user endpoint and rejects unrelated authors', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            { tempoWorklogId: 1, author: { accountId: 'wanted' }, timeSpentSeconds: 3600, startDate: '2026-08-01' },
            {
              tempoWorklogId: 2,
              author: { accountId: 'someone-else' },
              timeSpentSeconds: 3600,
              startDate: '2026-08-01',
            },
          ],
          metadata: {},
        }),
        { status: 200 },
      ),
    );
    const client = new TempoClient('token', 'https://api.tempo.io/4', fetcher);

    const result = await client.listWorklogs({
      from: '2026-08-01',
      to: '2026-08-07',
      authorAccountId: 'wanted',
    });

    expect(fetcher.mock.calls[0]?.[0]).toContain('/worklogs/user/wanted?');
    expect(fetcher.mock.calls[0]?.[0]).not.toContain('worker=');
    expect(result.map(({ tempoWorklogId }) => tempoWorklogId)).toEqual([1]);
  });
});
