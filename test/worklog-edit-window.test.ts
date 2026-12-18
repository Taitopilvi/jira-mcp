import { describe, expect, it } from 'vitest';
import {
  isWithinWorklogEditWindow,
  WORKLOG_EDIT_WINDOW_DAYS,
  worklogEditCutoff,
  worklogEditWindowMessage,
  worklogStart,
} from '../src/server.js';

const now = new Date('2026-12-18T12:00:00Z');

describe('worklog edit window helper', () => {
  it('AC-4: uses a fixed 14-day window counted as 14 × 24 hours before now', () => {
    expect(WORKLOG_EDIT_WINDOW_DAYS).toBe(14);
    expect(worklogEditCutoff(now).toISOString()).toBe('2026-12-04T12:00:00.000Z');
  });

  it('AC-4: treats a start exactly at the cutoff as within the window and one second earlier as outside', () => {
    expect(isWithinWorklogEditWindow('2026-12-04', '12:00:00', now)).toBe(true);
    expect(isWithinWorklogEditWindow('2026-12-04', '11:59:59', now)).toBe(false);
    expect(isWithinWorklogEditWindow('2026-12-18', '09:00:00', now)).toBe(true);
  });

  it('AC-4: treats a worklog without startTime as starting at 00:00:00 UTC', () => {
    expect(worklogStart('2026-12-04').toISOString()).toBe('2026-12-04T00:00:00.000Z');
    const midnight = new Date('2026-12-18T00:00:00Z');
    expect(isWithinWorklogEditWindow('2026-12-04', undefined, midnight)).toBe(true);
    expect(isWithinWorklogEditWindow('2026-12-04', undefined, new Date('2026-12-18T00:00:01Z'))).toBe(false);
  });

  it('AC-1: builds a refusal naming the worklog, its start date, the 14-day limit and the earliest allowed start', () => {
    const message = worklogEditWindowMessage(42, '2026-11-01', '08:00:00', now);
    expect(message).toContain('Tempo worklog 42');
    expect(message).toContain('2026-11-01');
    expect(message).toContain('14-day edit window');
    expect(message).toContain('2026-12-04 12:00:00 UTC');
  });
});
