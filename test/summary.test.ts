import { describe, expect, it } from 'vitest';
import { summarize } from '../src/summary.js';

describe('summarize', () => {
  it('AC-4: totals and groups worklogs', () => {
    const result = summarize(
      [
        {
          tempoWorklogId: 1,
          issue: { key: 'APP-1' },
          timeSpentSeconds: 3600,
          billableSeconds: 1800,
          startDate: '2026-08-01',
        },
        { tempoWorklogId: 2, issue: { key: 'APP-1' }, timeSpentSeconds: 1800, startDate: '2026-08-02' },
        { tempoWorklogId: 3, issue: { key: 'APP-2' }, timeSpentSeconds: 900, startDate: '2026-08-02' },
      ],
      '2026-08-01',
      '2026-08-31',
      'issue',
    );

    expect(result.totalHours).toBe(1.75);
    expect(result.billableHours).toBe(1.25);
    expect(result.groups).toEqual([
      { key: 'APP-1', seconds: 5400, worklogCount: 2, hours: 1.5 },
      { key: 'APP-2', seconds: 900, worklogCount: 1, hours: 0.25 },
    ]);
  });
});
