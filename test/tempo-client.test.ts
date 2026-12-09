import { describe, expect, it, vi } from 'vitest';
import { TempoApiError, TempoClient, type PlanInput } from '../src/tempo-client.js';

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

  describe('plans', () => {
    const base = 'https://api.tempo.io/4';
    const planInput: PlanInput = {
      assigneeId: 'user-id',
      assigneeType: 'USER',
      planItemId: '10042',
      planItemType: 'ISSUE',
      startDate: '2026-12-14',
      endDate: '2026-12-18',
      plannedSeconds: 14400,
      effortPersistenceType: 'SECONDS_PER_DAY',
    };
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

    it('AC-2: lists plans without a date range and follows metadata.next pages', async () => {
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(
          json({
            results: [{ id: 1, startDate: '2026-12-01', endDate: '2026-12-02' }],
            metadata: { next: `${base}/plans?limit=1000&offset=1000` },
          }),
        )
        .mockResolvedValueOnce(
          json({ results: [{ id: 2, startDate: '2026-12-03', endDate: '2026-12-04' }], metadata: {} }),
        );
      const client = new TempoClient('token', base, fetcher);

      const plans = await client.listPlans();

      expect(plans.map(({ id }) => id)).toEqual([1, 2]);
      const first = new URL(fetcher.mock.calls[0]?.[0] as string);
      expect(first.pathname).toBe('/4/plans');
      expect(first.searchParams.has('from')).toBe(false);
      expect(first.searchParams.has('to')).toBe(false);
      expect(first.searchParams.has('accountIds')).toBe(false);
      expect(fetcher.mock.calls[1]?.[0]).toBe(`${base}/plans?limit=1000&offset=1000`);
    });

    it('AC-2: passes the date range and assignee filters as Tempo query parameters', async () => {
      const fetcher = vi.fn().mockResolvedValue(json({ results: [], metadata: {} }));
      const client = new TempoClient('token', base, fetcher);

      await client.listPlans({ from: '2026-12-01', to: '2026-12-31', assigneeAccountId: 'user-id' });

      const url = new URL(fetcher.mock.calls[0]?.[0] as string);
      expect(url.searchParams.get('from')).toBe('2026-12-01');
      expect(url.searchParams.get('to')).toBe('2026-12-31');
      expect(url.searchParams.getAll('accountIds')).toEqual(['user-id']);
      expect(url.searchParams.getAll('assigneeTypes')).toEqual(['USER']);
    });

    it('AC-3: creates a plan with a PlanInput body', async () => {
      const fetcher = vi.fn().mockResolvedValue(json({ id: 7, startDate: '2026-12-14', endDate: '2026-12-18' }));
      const client = new TempoClient('token', base, fetcher);

      await expect(client.createPlan(planInput)).resolves.toMatchObject({ id: 7 });

      expect(fetcher.mock.calls[0]?.[0]).toBe(`${base}/plans`);
      expect(fetcher.mock.calls[0]?.[1]?.method).toBe('POST');
      expect(JSON.parse(fetcher.mock.calls[0]?.[1]?.body as string)).toEqual(planInput);
    });

    it('AC-4: gets a plan and updates it with PUT', async () => {
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(json({ id: 7, startDate: '2026-12-14', endDate: '2026-12-18' }))
        .mockResolvedValueOnce(json({ id: 7, startDate: '2026-12-14', endDate: '2026-12-19' }));
      const client = new TempoClient('token', base, fetcher);

      await expect(client.getPlan(7)).resolves.toMatchObject({ id: 7 });
      await client.updatePlan(7, { ...planInput, endDate: '2026-12-19' });

      expect(fetcher.mock.calls[0]?.[0]).toBe(`${base}/plans/7`);
      expect(fetcher.mock.calls[1]?.[0]).toBe(`${base}/plans/7`);
      expect(fetcher.mock.calls[1]?.[1]?.method).toBe('PUT');
      expect(JSON.parse(fetcher.mock.calls[1]?.[1]?.body as string).endDate).toBe('2026-12-19');
    });

    it('AC-5: deletes a plan and accepts a 204 response without a body', async () => {
      const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
      const client = new TempoClient('token', base, fetcher);

      await expect(client.deletePlan(7)).resolves.toBeUndefined();
      expect(fetcher.mock.calls[0]?.[0]).toBe(`${base}/plans/7`);
      expect(fetcher.mock.calls[0]?.[1]?.method).toBe('DELETE');
    });

    it('AC-6: throws a TempoApiError with the status and message for plan errors', async () => {
      const fetcher = vi.fn().mockResolvedValue(new Response('{"errors":[{"message":"Forbidden"}]}', { status: 403 }));
      const client = new TempoClient('token', base, fetcher);

      const error = await client.getPlan(7).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(TempoApiError);
      expect((error as TempoApiError).status).toBe(403);
      expect((error as TempoApiError).message).toContain('Tempo API returned 403');
    });
  });
});
