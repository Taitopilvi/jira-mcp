import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { JiraClient, type JiraConfig } from './jira-client.js';
import { summarize } from './summary.js';
import { TempoClient, type PlanInput, type TempoPlan } from './tempo-client.js';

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
const issueKey = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*-\d+$/);
const planTarget = {
  issueKey: issueKey.optional().describe('Jira issue key to plan against, for example PROJ-123'),
  planItemId: z
    .string()
    .regex(/^\d+$/)
    .optional()
    .describe('Tempo plan item ID, for example a Jira project ID; use with planItemType instead of issueKey'),
  planItemType: z.enum(['ISSUE', 'PROJECT']).optional().describe('Tempo plan item type for planItemId'),
};
const planFields = {
  startDate: date,
  endDate: date,
  secondsPerDay: z.number().int().positive().max(86_400).describe('Planned seconds per day'),
  includeNonWorkingDays: z.boolean().optional(),
  description: z.string().max(4000).optional(),
};
const dailyLoadGuidance =
  ' Before creating or changing a plan, call get_plans for the assignee and the same dates to check their existing plans for those days. Keep the total planned time on any day at or below 7.5 h (27000 seconds), and tell the user about any overlapping plans.';
const planStartTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM, 24-hour')
  .optional()
  .describe('Start time of the planned day, HH:MM 24-hour, e.g. 09:30');
type PlanTargetInput = { issueKey?: string; planItemId?: string; planItemType?: 'ISSUE' | 'PROJECT' };
const hasCompletePlanItemPair = ({ planItemId, planItemType }: PlanTargetInput) =>
  (planItemId === undefined) === (planItemType === undefined);
const hasSingleTarget = ({ issueKey, planItemId, planItemType }: PlanTargetInput) =>
  !(issueKey !== undefined && (planItemId !== undefined || planItemType !== undefined));
const targetingMessage =
  'Target the plan with either issueKey or both planItemId and planItemType, not both or only half of the pair';
const datesInOrder = ({ startDate, endDate }: { startDate?: string; endDate?: string }) =>
  !startDate || !endDate || startDate <= endDate;

/** Worklogs that started more than this many days (× 24 h) ago cannot be updated or deleted through this server. */
export const WORKLOG_EDIT_WINDOW_DAYS = 14;
const editWindowMs = WORKLOG_EDIT_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/** A worklog's start instant: `startDate` plus `startTime` (00:00:00 when missing), read as UTC. */
export function worklogStart(startDate: string, startTime?: string): Date {
  return new Date(`${startDate}T${startTime ?? '00:00:00'}Z`);
}

/** The earliest start that may still be changed: `now` minus 14 × 24 hours. */
export function worklogEditCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - editWindowMs);
}

/** Whether a worklog starting at `startDate`/`startTime` is within the edit window (start at or after the cutoff). */
export function isWithinWorklogEditWindow(startDate: string, startTime?: string, now: Date = new Date()): boolean {
  return worklogStart(startDate, startTime).getTime() >= worklogEditCutoff(now).getTime();
}

const editWindowDescription = ` Only worklogs that started within the last ${WORKLOG_EDIT_WINDOW_DAYS} days (${WORKLOG_EDIT_WINDOW_DAYS} × 24 h before now, start read as UTC) can be updated or deleted; older worklogs are refused with a tool error.`;

const formatUtc = (instant: Date) => `${instant.toISOString().slice(0, 19).replace('T', ' ')} UTC`;

/** The refusal message for a worklog start outside the edit window. */
export function worklogEditWindowMessage(
  tempoWorklogId: number,
  startDate: string,
  startTime: string | undefined,
  now: Date = new Date(),
  subject: 'starts' | 'would start' = 'starts',
): string {
  return (
    `Tempo worklog ${tempoWorklogId} ${subject} on ${startDate} at ${startTime ?? '00:00:00'} UTC, ` +
    `which is outside the ${WORKLOG_EDIT_WINDOW_DAYS}-day edit window: only worklogs that started within the last ` +
    `${WORKLOG_EDIT_WINDOW_DAYS} days can be updated or deleted through this server. ` +
    `The earliest allowed start date is ${formatUtc(worklogEditCutoff(now))}.`
  );
}

/**
 * Built-in Finnish worklog guidance sent to MCP clients in the `initialize` response. Override it with the
 * `WORKLOG_INSTRUCTIONS` environment variable.
 */
export const DEFAULT_WORKLOG_INSTRUCTIONS = `Taitopilven sisäisen, ei-laskutettavan työajan kirjausohjeet. Kun käyttäjä kirjaa sisäistä työtä, käytä seuraavia Jira-tikettejä:
- Biweekly ja kiertävät palaverit (Asiakkuuspalaveri, Retro, Työhyvinvointipalaveri ja DOIT-palaveri): TAIT-205 Biweekly
- Sisäiset muut palaverit, myös pienemmän porukan palaverit (ei Biweekly, Retro, Projektipalaveri tai DOIT), sisäiset kokoukset ja tiedotukset: TAIT-227 Sisäiset kokoukset ja tiedotukset ja ei-laskutettava viestintä
- E-mailit ja muu ei-laskutettava pakollinen viestintä: TAIT-227
- Sisäiset järjestelmät, koneen päivitys ym.: TAIT-167 Yleinen IT
- Vuosilomat: lomakauden "Lomat <vuosi>" -tiketti. Lomakausi on 1.4.–31.3., ja tiketin vuosi on lomakauden alkamisvuosi: jos lomapäivä on huhti–joulukuussa, vuosi on lomapäivän vuosi; jos lomapäivä on tammi–maaliskuussa, vuosi on edellinen vuosi. Valitse tiketti lomapäivän, ei kirjauspäivän, mukaan. Esimerkit: 1.4.2026–31.12.2026 → Lomat 2026; 15.1.2027 ja 31.3.2027 → Lomat 2026; 1.4.2027 → Lomat 2027. Hae tiketti get_issues-työkalulla hakusanalla "Lomat" ja lomakauden vuodella (esimerkki: TAIT-269 Lomat 2026). Älä käytä aina TAIT-269:ää. Ennen loman kirjausta tarkista summarize_worklogs-työkalulla käyttäjän omat jo kirjatut tunnit tälle tiketille koko lomakaudelta (issueKeys = tiketti, authorAccountId = käyttäjän tili get_users-työkalulla, from = lomakauden 1.4., to = seuraavan vuoden 31.3.). Jos jo kirjatut ja uudet tunnit ylittävät yhteensä 187,5 h (5 viikkoa = 25 työpäivää × 7,5 h), kerro siitä käyttäjälle ja kysy, kirjataanko silti. Älä estä kirjausta: jos käyttäjä haluaa, kirjaa loma.
- Palkattomat vapaat: TAIT-98 Palkattomat vapaat. Muistuta käyttäjää ilmoittamaan palkattomasta vapaasta palkanmaksuun.
- Saldovapaat: muutaman tunnin saldovapaita ei tarvitse merkitä, koska ne vähennetään automaattisesti liukumasaldosta. Koko päivän saldovapaa merkitään Tempo Plan Time -suunnitelmana create_plan-työkalulla, ei worklogina: älä käytä create_worklog-työkalua. Käytä issueKey = TAIT-214, assigneeAccountId = käyttäjän oma tili get_users-työkalulla ja secondsPerDay = 27000 (7,5 h päivässä). Yksi päivä: startDate = endDate = saldovapaapäivä. Useampi peräkkäinen päivä: yksi suunnitelma, jossa startDate = ensimmäinen päivä, endDate = viimeinen päivä ja includeNonWorkingDays = false (aseta aina erikseen, jotta viikonloput ja muut vapaapäivät eivät saa tunteja), ei yhtä suunnitelmaa per päivä.
- Strategiatyö: TAIT-218 Strategia
- Rekrytointi: TAIT-148 Rekrytointi
- Perehdytys: käyttäjän oma LAU-tiketti, jonka mentori on tehnyt (projekti Lähtölaukaisu)
- Opiskelu: käyttäjän oma OP-tiketti (projekti Opiskelu)
- Myynti: TAIT-138 Myynti - Yleinen. Jos asiakaskohtainen myyntitiketti on olemassa, valitse se.
- Markkinointi: TAIT-194 Markkinointi ja mainostus
- Tietotiistai: DOIT-238
- Touhutorstai: DOIT-40
- Toimiston pyöritys (kauppatilaukset, huolto, kukkien kastelu): TAIT-163 Toimiston ylläpito
- Matkalaskut, kuitit ja muu projekteihin liittymätön taloushallinto: TAIT-105 Taloushallinto`;

/**
 * Returns the `WORKLOG_INSTRUCTIONS` text with literal `\n` turned into newlines and surrounding whitespace
 * trimmed, or the built-in default when the variable is unset, empty or only whitespace.
 */
export function resolveWorklogInstructions(env: NodeJS.ProcessEnv = process.env): string {
  const text = (env.WORKLOG_INSTRUCTIONS ?? '').replaceAll('\\n', '\n').trim();
  return text || DEFAULT_WORKLOG_INSTRUCTIONS;
}

export function createTempoMcpHandler(token: string, fetcher: typeof fetch = fetch, jiraConfig: JiraConfig = {}) {
  const instructions = resolveWorklogInstructions();
  return createMcpHandler(
    () => {
      const server = new McpServer({ name: 'tempo-mcp', version: '0.1.0' }, { instructions });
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
          description:
            'Update selected fields of an existing Tempo worklog while preserving its other values.' +
            editWindowDescription +
            ` The new start date and time must also be within the last ${WORKLOG_EDIT_WINDOW_DAYS} days.`,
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
            const now = new Date();
            if (!isWithinWorklogEditWindow(current.startDate, current.startTime, now)) {
              return toolError(
                new Error(worklogEditWindowMessage(tempoWorklogId, current.startDate, current.startTime, now)),
              );
            }
            const newStartDate = changes.startDate ?? current.startDate;
            const newStartTime = changes.startTime ?? current.startTime;
            if (!isWithinWorklogEditWindow(newStartDate, newStartTime, now)) {
              return toolError(
                new Error(worklogEditWindowMessage(tempoWorklogId, newStartDate, newStartTime, now, 'would start')),
              );
            }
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
              startDate: newStartDate,
              startTime: newStartTime,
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
          description:
            'Permanently delete an existing Tempo worklog. Requires explicit confirmation.' + editWindowDescription,
          inputSchema: z.object({
            tempoWorklogId: z.number().int().positive(),
            confirm: z.literal(true).describe('Must be true to confirm permanent deletion'),
          }),
          annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: true },
        },
        async ({ tempoWorklogId }) => {
          try {
            const current = await tempo.getWorklog(tempoWorklogId);
            const now = new Date();
            if (!isWithinWorklogEditWindow(current.startDate, current.startTime, now)) {
              return toolError(
                new Error(worklogEditWindowMessage(tempoWorklogId, current.startDate, current.startTime, now)),
              );
            }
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

      server.registerTool(
        'create_plan',
        {
          title: 'Create Tempo plan',
          description:
            'Create a Tempo Planner plan that allocates an assignee time per day on a Jira issue (issueKey) or another Tempo plan item such as a project (planItemId + planItemType).' +
            dailyLoadGuidance,
          inputSchema: z
            .object({
              ...planTarget,
              assigneeAccountId: z.string().min(1).describe('Atlassian account ID of the plan assignee'),
              ...planFields,
              startTime: planStartTime,
            })
            .refine(
              (input) =>
                hasCompletePlanItemPair(input) &&
                hasSingleTarget(input) &&
                (input.issueKey !== undefined || input.planItemId !== undefined),
              { message: targetingMessage },
            )
            .refine(datesInOrder, { message: '`startDate` must not be after `endDate`' }),
          annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: true },
        },
        async (input) => {
          try {
            const target = await resolvePlanTarget(input, jira);
            const plan = await tempo.createPlan({
              assigneeId: input.assigneeAccountId,
              assigneeType: 'USER',
              planItemId: target!.planItemId,
              planItemType: target!.planItemType,
              startDate: input.startDate,
              endDate: input.endDate,
              plannedSeconds: input.secondsPerDay,
              effortPersistenceType: 'SECONDS_PER_DAY',
              includeNonWorkingDays: input.includeNonWorkingDays,
              description: input.description,
              startTime: input.startTime,
            });
            const [result] = await enrichPlanIssueKeys([plan], jira);
            const targetLabel = input.issueKey ?? `${target!.planItemType} ${target!.planItemId}`;
            return {
              content: [{ type: 'text', text: `Created Tempo plan ${plan.id} on ${targetLabel}.` }],
              structuredContent: result!,
            };
          } catch (error) {
            return toolError(error);
          }
        },
      );

      server.registerTool(
        'update_plan',
        {
          title: 'Update Tempo plan',
          description:
            'Update selected fields of an existing Tempo Planner plan while preserving its other values. Retarget it with issueKey or planItemId + planItemType.' +
            dailyLoadGuidance,
          inputSchema: z
            .object({
              planId: z.number().int().positive(),
              ...planTarget,
              assigneeAccountId: z.string().min(1).optional().describe('Atlassian account ID of the new assignee'),
              startDate: planFields.startDate.optional(),
              endDate: planFields.endDate.optional(),
              secondsPerDay: planFields.secondsPerDay.optional(),
              includeNonWorkingDays: planFields.includeNonWorkingDays,
              description: planFields.description,
              recurrenceEndDate: date
                .optional()
                .describe(
                  'Last date of the recurrence series, YYYY-MM-DD. For a recurring plan (rule other than NEVER) it defaults to the new endDate when endDate changes, otherwise to the current recurrenceEndDate or the endDate',
                ),
            })
            .refine((input) => Object.keys(input).some((key) => key !== 'planId'), {
              message: 'Provide at least one field to update',
            })
            .refine((input) => hasCompletePlanItemPair(input) && hasSingleTarget(input), { message: targetingMessage })
            .refine(datesInOrder, { message: '`startDate` must not be after `endDate`' }),
          annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: true },
        },
        async ({ planId, ...changes }) => {
          try {
            const current = await tempo.getPlan(planId);
            const updated = await tempo.updatePlan(planId, await mergePlan(planId, current, changes, jira));
            const [result] = await enrichPlanIssueKeys([updated], jira);
            return {
              content: [{ type: 'text', text: `Updated Tempo plan ${planId}.` }],
              structuredContent: result!,
            };
          } catch (error) {
            return toolError(error);
          }
        },
      );

      server.registerTool(
        'delete_plan',
        {
          title: 'Delete Tempo plan',
          description: 'Permanently delete an existing Tempo Planner plan. Requires explicit confirmation.',
          inputSchema: z.object({
            planId: z.number().int().positive(),
            confirm: z.literal(true).describe('Must be true to confirm permanent deletion'),
          }),
          annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: true },
        },
        async ({ planId }) => {
          try {
            await tempo.deletePlan(planId);
            const result = { planId, deleted: true };
            return {
              content: [{ type: 'text', text: `Deleted Tempo plan ${planId}.` }],
              structuredContent: result,
            };
          } catch (error) {
            return toolError(error);
          }
        },
      );

      server.registerTool(
        'get_project',
        {
          title: 'Get Jira project',
          description:
            'Get one Jira project by numeric project ID (for example the planItem.id of a PROJECT plan) or project key, and return its ID, key, name, project type, and lead.',
          inputSchema: z.object({
            projectIdOrKey: z
              .string()
              .regex(/^(\d+|[A-Za-z][A-Za-z0-9_]*)$/, 'Use a numeric Jira project ID or a project key')
              .describe('Numeric Jira project ID, for example 10001, or project key, for example APP'),
          }),
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
        },
        async ({ projectIdOrKey }) => {
          try {
            const project = await jira.getProject(projectIdOrKey);
            return {
              content: [{ type: 'text', text: JSON.stringify(project, null, 2) }],
              structuredContent: { ...project },
            };
          } catch (error) {
            return toolError(error);
          }
        },
      );

      server.registerTool(
        'get_projects',
        {
          title: 'Get Jira projects',
          description:
            'List the Jira projects visible to you and return their ID, key, name, project type, and lead, for example to find a project ID for a PROJECT plan.',
          inputSchema: z.object({
            limit: z.number().int().min(1).max(100).default(50),
          }),
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
        },
        async ({ limit }) => {
          try {
            const projects = await jira.getProjects(limit);
            const result = { projectCount: projects.length, projects };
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
  const keyed = plans.map((plan) => {
    if (!isUnkeyedIssue(plan)) return plan;
    const key = keys.get(String(plan.planItem!.id));
    return key ? { ...plan, planItem: { ...plan.planItem!, key } } : plan;
  });
  return enrichPlanProjects(keyed, jira);
}

/** Adds the Jira project key and name to `PROJECT` plan items; a failed lookup leaves the item unchanged. */
async function enrichPlanProjects(plans: TempoPlan[], jira: JiraClient): Promise<TempoPlan[]> {
  const isProject = (plan: TempoPlan) => plan.planItem?.type === 'PROJECT' && plan.planItem.id !== undefined;
  const projectIds = [...new Set(plans.filter(isProject).map((plan) => String(plan.planItem!.id)))];
  const projects = new Map(
    await Promise.all(projectIds.map(async (id) => [id, await jira.getProject(id).catch(() => undefined)] as const)),
  );
  return plans.map((plan) => {
    if (!isProject(plan)) return plan;
    const project = projects.get(String(plan.planItem!.id));
    return project ? { ...plan, planItem: { ...plan.planItem!, key: project.key, name: project.name } } : plan;
  });
}

/** Resolves an issue key (Jira lookup, type `ISSUE`) or an explicit plan item pair; undefined when neither is given. */
async function resolvePlanTarget(
  { issueKey, planItemId, planItemType }: PlanTargetInput,
  jira: JiraClient,
): Promise<{ planItemId: string; planItemType: 'ISSUE' | 'PROJECT' } | undefined> {
  if (issueKey) return { planItemId: await jira.getIssueId(issueKey), planItemType: 'ISSUE' };
  if (planItemId && planItemType) return { planItemId, planItemType };
  return undefined;
}

interface PlanChanges extends PlanTargetInput {
  assigneeAccountId?: string;
  startDate?: string;
  endDate?: string;
  secondsPerDay?: number;
  includeNonWorkingDays?: boolean;
  description?: string;
  recurrenceEndDate?: string;
}

/** Builds the full PUT body from the current plan, overriding only the fields the caller supplied. */
async function mergePlan(
  planId: number,
  current: TempoPlan,
  changes: PlanChanges,
  jira: JiraClient,
): Promise<PlanInput> {
  const currentItemType = current.planItem?.type;
  const target =
    (await resolvePlanTarget(changes, jira)) ??
    (current.planItem?.id !== undefined && (currentItemType === 'ISSUE' || currentItemType === 'PROJECT')
      ? { planItemId: String(current.planItem.id), planItemType: currentItemType }
      : undefined);
  if (!target) throw new Error(`Tempo plan ${planId} has no supported plan item (ISSUE or PROJECT)`);

  const assigneeId = changes.assigneeAccountId ?? current.assignee?.id;
  if (!assigneeId) throw new Error(`Tempo plan ${planId} has no assignee`);
  const assigneeType = changes.assigneeAccountId || current.assignee?.type !== 'GENERIC' ? 'USER' : 'GENERIC';

  let effort: Pick<PlanInput, 'plannedSeconds' | 'effortPersistenceType'>;
  if (changes.secondsPerDay !== undefined) {
    effort = { plannedSeconds: changes.secondsPerDay, effortPersistenceType: 'SECONDS_PER_DAY' };
  } else if (current.effortPersistenceType === 'TOTAL_SECONDS' && current.totalPlannedSeconds !== undefined) {
    effort = { plannedSeconds: current.totalPlannedSeconds, effortPersistenceType: 'TOTAL_SECONDS' };
  } else if (current.plannedSecondsPerDay !== undefined) {
    effort = { plannedSeconds: current.plannedSecondsPerDay, effortPersistenceType: 'SECONDS_PER_DAY' };
  } else {
    throw new Error(`Tempo plan ${planId} has no planned time`);
  }

  const endDate = changes.endDate ?? current.endDate;
  // Tempo rejects updates of a recurring plan without a recurrenceEndDate, so always send one for those.
  const recurring = Boolean(current.rule) && current.rule !== 'NEVER';
  const recurrenceEndDate =
    changes.recurrenceEndDate ??
    (recurring ? changes.endDate : undefined) ??
    current.recurrenceEndDate ??
    (recurring ? endDate : undefined);

  return {
    assigneeId,
    assigneeType,
    ...target,
    startDate: changes.startDate ?? current.startDate,
    endDate,
    ...effort,
    includeNonWorkingDays: changes.includeNonWorkingDays ?? current.includeNonWorkingDays,
    description: changes.description ?? current.description,
    startTime: current.startTime,
    rule: current.rule,
    recurrenceEndDate,
  };
}
