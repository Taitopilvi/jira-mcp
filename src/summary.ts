import type { TempoWorklog } from './tempo-client.js';

export type GroupBy = 'issue' | 'author' | 'day';

export interface WorklogSummary {
  from: string;
  to: string;
  worklogCount: number;
  totalSeconds: number;
  totalHours: number;
  billableSeconds: number;
  billableHours: number;
  groups: Array<{ key: string; seconds: number; hours: number; worklogCount: number }>;
}

export function summarize(worklogs: TempoWorklog[], from: string, to: string, groupBy: GroupBy): WorklogSummary {
  const groups = new Map<string, { seconds: number; worklogCount: number }>();
  let totalSeconds = 0;
  let billableSeconds = 0;

  for (const worklog of worklogs) {
    totalSeconds += worklog.timeSpentSeconds;
    billableSeconds += worklog.billableSeconds ?? worklog.timeSpentSeconds;
    const key =
      groupBy === 'day'
        ? worklog.startDate
        : groupBy === 'author'
          ? (worklog.author?.displayName ?? worklog.author?.accountId ?? 'unknown')
          : (worklog.issue?.key ?? String(worklog.issue?.id ?? 'unknown'));
    const group = groups.get(key) ?? { seconds: 0, worklogCount: 0 };
    group.seconds += worklog.timeSpentSeconds;
    group.worklogCount += 1;
    groups.set(key, group);
  }

  return {
    from,
    to,
    worklogCount: worklogs.length,
    totalSeconds,
    totalHours: secondsToHours(totalSeconds),
    billableSeconds,
    billableHours: secondsToHours(billableSeconds),
    groups: [...groups.entries()]
      .map(([key, value]) => ({ key, ...value, hours: secondsToHours(value.seconds) }))
      .sort((a, b) => b.seconds - a.seconds || a.key.localeCompare(b.key)),
  };
}

function secondsToHours(seconds: number): number {
  return Math.round((seconds / 3600) * 100) / 100;
}
