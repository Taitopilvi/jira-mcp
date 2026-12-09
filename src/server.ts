import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { JiraClient, type JiraConfig } from './jira-client.js';
import { summarize } from './summary.js';
import { TempoClient, type TempoPlan } from './tempo-client.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const time = z.string().regex(/^\d{2}:\d{2}:\d{2}$/, 'Use HH:mm:ss');
const attributes = z.array(z.object({ key: z.string().min(1), value: z.string() })).optional();
const worklogFilters = z
  .object({
    from: date,
    to: date,
    authorAccountId: z.string().min(1).optional(),
    projectKey: z.string().min(1).optional(),
    issueKeys: z.array(z.string().min(2)).max(50).optional(),
  })
  .refine(({ from, to }) => from <= to, { message: '`from` must not be after `to`' });

export function createTempoMcpHandler(token: string, fetcher: typeof fetch = fetch, jiraConfig: JiraConfig = {}) {
  return createMcpHandler(
    () => {
      const server = new McpServer({ name: 'tempo-mcp', version: '0.1.0' });
      const tempo = new TempoClient(token, undefined, fetcher);
      const jira = new JiraClient(jiraConfig, fetcher);

      server.registerTool(
        'get_issues',
        {
          title: 'Search Jira issues',
          description:
            'Search Jira issues by issue key or summary text and return issue ID, key, and summary mappings.',
          inputSchema: z.object({
            query: z.string().min(1).describe('Issue key or words from the issue summary'),
            projectKey: z
              .string()
              .regex(/^[A-Za-z][A-Za-z0-9_]*$/)
              .optional(),
            limit: z.number().int().min(1).max(100).default(50),
          }),
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
        },
        async ({ query, projectKey, limit }) => {
          try {
            const issues = await jira.getIssues(query, limit, projectKey);
            const result = { query, issueCount: issues.length, issues };
            return {
              content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
              structuredContent: result,
            };
          } catch (error) {
            return toolError(error);
          }
        },
      );

      server.registerTool(
        'get_users',
        {
          title: 'Get Jira users',
          description:
            'Find Jira users and return display-name, email, and Atlassian account-ID mappings for Tempo operations.',
          inputSchema: z.object({
            query: z.string().optional().describe('Optional partial display name, email address, or account ID'),
            limit: z.number().int().min(1).max(200).default(50),
          }),
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
        },
        async ({ query, limit }) => {
          try {
            const users = await jira.getUsers(query, limit);
            const result = { query: query ?? null, userCount: users.length, users };
            return {
              content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
              structuredContent: result,
            };
          } catch (error) {
            return toolError(error);
          }
        },
      );

      server.registerTool(
        'create_worklog',
        {
          title: 'Create Tempo worklog',
          description: 'Create one worklog in Tempo Timesheets for a Jira issue.',
          inputSchema: z.object({
            issueKey: z
              .string()
              .regex(/^[A-Za-z][A-Za-z0-9_]*-\d+$/)
              .describe('Jira issue key, for example PROJ-123'),
            timeSpentSeconds: z.number().int().positive(),
            startDate: date,
            startTime: time.optional().default('09:00:00'),
            authorAccountId: z.string().min(1).describe('Atlassian account ID of the worklog author'),
            description: z.string().max(4000).optional(),
            billableSeconds: z.number().int().nonnegative().optional(),
            attributes,
          }),
          annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: true },
        },
        async (input) => {
          try {
            const issueId = await jira.getIssueId(input.issueKey);
            const { issueKey, ...worklogInput } = input;
            const worklog = await tempo.createWorklog({ ...worklogInput, issueId });
            return {
              content: [{ type: 'text', text: `Created Tempo worklog ${worklog.tempoWorklogId} on ${issueKey}.` }],
              structuredContent: worklog,
            };
          } catch (error) {
            return toolError(error);
          }
        },
      );

      server.registerTool(
        'update_worklog',
        {
          title: 'Update Tempo worklog',
          description: 'Update selected fields of an existing Tempo worklog while preserving its other values.',
          inputSchema: z
            .object({
              tempoWorklogId: z.number().int().positive(),
              issueKey: z
                .string()
                .regex(/^[A-Za-z][A-Za-z0-9_]*-\d+$/)
                .optional(),
              timeSpentSeconds: z.number().int().positive().optional(),
              startDate: date.optional(),
              startTime: time.optional(),
              authorAccountId: z.string().min(1).optional(),
              description: z.string().max(4000).optional(),
              billableSeconds: z.number().int().nonnegative().optional(),
              attributes,
            })
            .refine((input) => Object.keys(input).some((key) => key !== 'tempoWorklogId'), {
              message: 'Provide at least one field to update',
            }),
          annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: true },
        },
        async ({ tempoWorklogId, issueKey, ...changes }) => {
          try {
            const current = await tempo.getWorklog(tempoWorklogId);
            const issueId = issueKey
              ? await jira.getIssueId(issueKey)
              : current.issue?.id !== undefined
                ? String(current.issue.id)
                : undefined;
            const authorAccountId = changes.authorAccountId ?? current.author?.accountId;
            if (!issueId) throw new Error(`Tempo worklog ${tempoWorklogId} has no Jira issue ID`);
            if (!authorAccountId) throw new Error(`Tempo worklog ${tempoWorklogId} has no author account ID`);

            const updated = await tempo.updateWorklog(tempoWorklogId, {
              issueId,
              authorAccountId,
              timeSpentSeconds: changes.timeSpentSeconds ?? current.timeSpentSeconds,
              billableSeconds: changes.billableSeconds ?? current.billableSeconds,
              startDate: changes.startDate ?? current.startDate,
              startTime: changes.startTime ?? current.startTime,
              description: changes.description ?? current.description,
              attributes: changes.attributes ?? current.attributes,
            });
            const result = await enrichIssueKeys([updated], jira);
            return {
              content: [{ type: 'text', text: `Updated Tempo worklog ${tempoWorklogId}.` }],
              structuredContent: result[0]!,
            };
          } catch (error) {
            return toolError(error);
          }
        },
      );

      server.registerTool(
        'delete_worklog',
        {
          title: 'Delete Tempo worklog',
          description: 'Permanently delete an existing Tempo worklog. Requires explicit confirmation.',
          inputSchema: z.object({
            tempoWorklogId: z.number().int().positive(),
            confirm: z.literal(true).describe('Must be true to confirm permanent deletion'),
          }),
          annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: true },
        },
        async ({ tempoWorklogId }) => {
          try {
            await tempo.deleteWorklog(tempoWorklogId);
            const result = { tempoWorklogId, deleted: true };
            return {
              content: [{ type: 'text', text: `Deleted Tempo worklog ${tempoWorklogId}.` }],
              structuredContent: result,
            };
          } catch (error) {
            return toolError(error);
          }
        },
      );

      server.registerTool(
        'get_worklogs',
        {
          title: 'Get Tempo worklogs',
          description:
            'Fetch individual Tempo worklogs, including descriptions and other worklog details, for a date range.',
          inputSchema: worklogFilters,
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
        },
        async (filters) => {
          try {
            const worklogs = await enrichIssueKeys(await tempo.listWorklogs(filters), jira);
            const result = { from: filters.from, to: filters.to, worklogCount: worklogs.length, worklogs };
            return {
              content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
              structuredContent: result,
            };
          } catch (error) {
            return toolError(error);
          }
        },
      );

      server.registerTool(
        'summarize_worklogs',
        {
          title: 'Summarize Tempo worklogs',
          description: 'Fetch worklogs for a date range and total them by issue, author, or day.',
          inputSchema: worklogFilters.safeExtend({
            groupBy: z.enum(['issue', 'author', 'day']).default('issue'),
          }),
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
        },
        async ({ groupBy, ...filters }) => {
          try {
            const worklogs = await enrichIssueKeys(await tempo.listWorklogs(filters), jira);
            const result = summarize(worklogs, filters.from, filters.to, groupBy);
            return {
              content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
              structuredContent: result,
            };
          } catch (error) {
            return toolError(error);
          }
        },
      );

      server.registerTool(
        'get_plans',
        {
          title: 'Get Tempo plans',
          description:
            'Fetch Tempo Planner plans (time allocated to people on Jira issues or other plan items such as projects), optionally filtered by date range and assignee.',
          inputSchema: z
            .object({
              from: date.optional().describe('Only plans ending on or after this date'),
              to: date.optional().describe('Only plans starting on or before this date'),
              assigneeAccountId: z.string().min(1).optional().describe('Atlassian account ID of the plan assignee'),
            })
            .refine(({ from, to }) => !from || !to || from <= to, { message: '`from` must not be after `to`' }),
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
        },
        async (filters) => {
          try {
            const plans = await enrichPlanIssueKeys(await tempo.listPlans(filters), jira);
            const result = {
              from: filters.from ?? null,
              to: filters.to ?? null,
              assigneeAccountId: filters.assigneeAccountId ?? null,
              planCount: plans.length,
              plans,
            };
            return {
              content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
              structuredContent: result,
            };
          } catch (error) {
            return toolError(error);
          }
        },
      );

      return server;
    },
    { legacy: 'stateless', responseMode: 'json', onerror: (error) => console.error(error) },
  );
}

function toolError(error: unknown) {
  const message = error instanceof Error ? error.message : 'Unknown Tempo error';
  return { isError: true as const, content: [{ type: 'text' as const, text: message }] };
}

async function enrichIssueKeys<T extends { issue?: { id?: string | number; key?: string } }>(
  worklogs: T[],
  jira: JiraClient,
): Promise<T[]> {
  const issueIds = [
    ...new Set(
      worklogs
        .filter((worklog) => !worklog.issue?.key && worklog.issue?.id !== undefined)
        .map((worklog) => String(worklog.issue!.id)),
    ),
  ];
  const keys = await jira.getIssueKeys(issueIds);
  return worklogs.map((worklog) => {
    if (!worklog.issue?.id || worklog.issue.key) return worklog;
    const key = keys.get(String(worklog.issue.id));
    return key ? { ...worklog, issue: { ...worklog.issue, key } } : worklog;
  });
}

async function enrichPlanIssueKeys(plans: TempoPlan[], jira: JiraClient): Promise<TempoPlan[]> {
  const isUnkeyedIssue = (plan: TempoPlan) =>
    plan.planItem?.type === 'ISSUE' && plan.planItem.id !== undefined && !plan.planItem.key;
  const issueIds = [...new Set(plans.filter(isUnkeyedIssue).map((plan) => String(plan.planItem!.id)))];
  const keys = await jira.getIssueKeys(issueIds);
  return plans.map((plan) => {
    if (!isUnkeyedIssue(plan)) return plan;
    const key = keys.get(String(plan.planItem!.id));
    return key ? { ...plan, planItem: { ...plan.planItem!, key } } : plan;
  });
}
