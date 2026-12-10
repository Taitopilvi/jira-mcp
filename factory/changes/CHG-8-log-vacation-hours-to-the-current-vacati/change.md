---
id: CHG-8
title: Log vacation hours to the current vacation season's ticket
project: prj_3d7a81bd
status: Implementing
revision: 24
tier_floor: 1
capabilities: []
requested_by: b00c692c-8051-7061-a3fd-47f37e5c81e4
models:
  implementation: opus
  review: opus
---

## Intent
Taitopilvi people log annual leave (loma) through an AI client connected to the Jira MCP server, and the AI picks the Jira ticket from the server's worklog instructions. Today those instructions say to use the current *calendar* year's "Lomat <vuosi>" ticket, but leave is logged by vacation season (lomakausi), which runs from 1 April to 31 March. So leave taken in January–March, for example 1.3.–31.3.2027, would wrongly go to "Lomat 2027" instead of "Lomat 2026". The instructions should tell the AI to log leave to the ticket of the vacation season the leave day belongs to. They should also tell the AI to check, before logging leave, how many hours the person has already logged on that season's ticket and warn them when the new entry would take the total over 5 weeks (187.5 h), while still logging the leave if the person wants.

## Scope
- Change the annual leave line of the built-in Finnish worklog instructions (`DEFAULT_WORKLOG_INSTRUCTIONS` in `src/server.ts`) so the AI picks the "Lomat <vuosi>" ticket of the vacation season: the season year is the leave day's year for April–December and the previous year for January–March.
- Give worked examples in the text, including the boundaries 31.3. and 1.4. and a January–March case, and keep TAIT-269 Lomat 2026 only as an example.
- Add a 5-week warning to the same line: before logging leave, the AI totals the person's own hours on that season ticket over the season (1.4.–31.3.) with the existing `summarize_worklogs` tool (filters `issueKeys`, `authorAccountId`, `from`, `to`; account id from `get_users`), and if existing + new hours exceed 187,5 h (5 viikkoa = 25 työpäivää × 7,5 h), it tells the person but still logs the leave if they want; it never refuses.
- Update the tests of the default instructions in `test/server.test.ts`.
- Update the README's worklog instructions paragraph only if it describes the holiday rule (today it does not name it, so likely no change).

## Out of scope
- Ticket selection in code: no tool computes or enforces the vacation ticket; `create_worklog` and the other tools keep accepting any issue.
- Any code enforcement or warning of the 5-week limit in `create_worklog` or any other tool; the warning exists only in the guidance text.
- The other categories of the worklog instructions and the `WORKLOG_INSTRUCTIONS` override mechanism (production uses the built-in default; `infra/config.ts` sets no override).
- Unpaid leave (TAIT-98) and other absence types.
- Creating or renaming "Lomat <vuosi>" tickets in Jira.

## Decisions
- **Is the vacation season 1 April–31 March?** Yes, the season runs 1.4.–31.3., so January–March are logged to the previous year's ticket. *Reason:* the person confirmed it.
- **Is ticket selection done in code or only in guidance?** Only in the guidance text. *Reason:* the repository has no ticket-selection logic; the holiday rule lives only in `DEFAULT_WORKLOG_INSTRUCTIONS`, and the existing requirement says the instructions are guidance only and do not change how tools validate or create worklogs.
- **Which year names the season's ticket?** The year the season starts (1 April): leave from 1.4.YYYY to 31.3.(YYYY+1) goes to "Lomat YYYY"; from 1.4.2027 on, "Lomat 2027". *Reason:* the person's rule and example (1.3.–31.3.2027 and January/February 2027 → the 2026 ticket).
- **Is the season decided by the leave day or by the day it is logged?** By the leave day: March leave logged in April still goes to the earlier season's ticket. *Reason:* the person confirmed it (option A).
- **Where does the 5-week warning come from?** From the guidance text only: the AI fetches the user's existing worklogs on the season's "Lomat <vuosi>" ticket and warns the user itself; no code change in create_worklog. *Reason:* person chose this (option A); keeps the instructions guidance-only.
- **How are 5 weeks counted?** 25 working days × 7.5 h = 187.5 h. *Reason:* person's choice.
- **Which existing tool gives the user's hours on the season ticket?** `summarize_worklogs` with `issueKeys` = [the season ticket], `authorAccountId` = the user's account id (found with `get_users`), `from` = 1.4. of the season year and `to` = 31.3. of the next year; its result has `totalHours`. *Reason:* the tool already accepts these filters (`worklogFilters` in `src/server.ts`) and totals hours (`src/summary.ts`), so no new tool is needed; `get_worklogs` with the same filters is a fallback.

## Context
- repo: `src/server.ts` — `DEFAULT_WORKLOG_INSTRUCTIONS`, the built-in Finnish worklog guidance sent in the MCP `initialize` response. Its holiday line today: `- Vuosilomat: kuluvan vuoden "Lomat <vuosi>" -tiketti. Hae se get_issues-työkalulla hakusanalla "Lomat" ja kuluvalla vuodella (esimerkki: TAIT-269 Lomat 2026). Älä käytä aina TAIT-269:ää.`
- repo: `src/server.ts` — tools `summarize_worklogs` and `get_worklogs` take `worklogFilters` (`from`, `to`, `authorAccountId`, `projectKey`, `issueKeys`); `get_users` maps a name or email to the Atlassian account id. `create_worklog` stays unchanged.
- repo: `src/summary.ts` — `summarize` returns `totalHours` (and per-issue `groups[].hours`), which the AI compares with 187,5 h.
- repo: `src/tempo-client.ts` — `listWorklogs` filters by author via `/worklogs/user/{accountId}` and by issue, so the total covers only the user's own leave on that ticket.
- repo: `test/server.test.ts` — the AC-2 test of CHG-7 asserts the default contains `kuluvan vuoden "Lomat <vuosi>"`, `get_issues` and `esimerkki: TAIT-269 Lomat 2026`; the first assertion must change with the text.
- repo: `infra/config.ts` — `WORKLOG_INSTRUCTIONS` is `undefined`, so production uses the built-in default and the change reaches users with a normal release.
- repo: `README.md` — "Worklog instructions" section; describes the mechanism, not the holiday rule.
- spec: `factory/specs/tempo-mcp/spec.md` — requirement "Worklog guidance instructions" (from CHG-7), including the scenario "Holiday issue for the current year".
- change: `factory/changes/archive/2026-12-09-CHG-7-add-taitopilvi-worklog-instructions-to-the-mcp-ser/change.md` — introduced the instructions.
- Proposed new holiday line (Finnish, may be worded slightly differently but must keep the rule, examples and warning): `- Vuosilomat: lomakauden "Lomat <vuosi>" -tiketti. Lomakausi on 1.4.–31.3., ja tiketin vuosi on lomakauden alkamisvuosi: jos lomapäivä on huhti–joulukuussa, vuosi on lomapäivän vuosi; jos lomapäivä on tammi–maaliskuussa, vuosi on edellinen vuosi. Valitse tiketti lomapäivän, ei kirjauspäivän, mukaan. Esimerkit: 1.4.2026–31.12.2026 → Lomat 2026; 15.1.2027 ja 31.3.2027 → Lomat 2026; 1.4.2027 → Lomat 2027. Hae tiketti get_issues-työkalulla hakusanalla "Lomat" ja lomakauden vuodella (esimerkki: TAIT-269 Lomat 2026). Älä käytä aina TAIT-269:ää. Ennen loman kirjausta tarkista summarize_worklogs-työkalulla käyttäjän omat jo kirjatut tunnit tälle tiketille koko lomakaudelta (issueKeys = tiketti, authorAccountId = käyttäjän tili get_users-työkalulla, from = lomakauden 1.4., to = seuraavan vuoden 31.3.). Jos jo kirjatut ja uudet tunnit ylittävät yhteensä 187,5 h (5 viikkoa = 25 työpäivää × 7,5 h), kerro siitä käyttäjälle ja kysy, kirjataanko silti. Älä estä kirjausta: jos käyttäjä haluaa, kirjaa loma.`

## Requirements
### tempo-mcp

#### MODIFIED Requirement: Worklog guidance instructions

The system SHALL return an `instructions` text in its MCP `initialize` response that tells clients which Jira issue Taitopilvi's internal work categories are logged to. The system SHALL take the text from the environment variable `WORKLOG_INSTRUCTIONS` when it holds non-whitespace content, keeping its UTF-8 characters and newlines, turning literal `\n` sequences into newlines and trimming surrounding whitespace; otherwise it SHALL use a built-in Finnish default text. The default text SHALL cover every category in the agreed mapping: TAIT-205 for Biweekly and recurring meetings (Asiakkuuspalaveri, Retro, Työhyvinvointipalaveri, DOIT-palaveri); TAIT-227 for other and smaller internal meetings, announcements, emails and other non-billable mandatory communication; TAIT-167 for internal systems and computer updates; for annual leave, the "Lomat <vuosi>" issue of the vacation season (lomakausi, 1 April to 31 March) that the leave day belongs to, where the season year is the leave day's year for April–December and the previous year for January–March, which the client finds with the issue search, with worked examples including 31.3. and 1.4. and TAIT-269 Lomat 2026 given only as an example; TAIT-98 for unpaid leave with a reminder to notify payroll; TAIT-218 for strategy work; TAIT-148 for recruitment; the person's own LAU ticket made by their mentor (project Lähtölaukaisu) for onboarding; the person's own OP ticket (project Opiskelu) for studying; TAIT-138 for sales unless a customer-specific ticket exists; TAIT-194 for marketing; DOIT-238 for Tietotiistai; DOIT-40 for Touhutorstai; TAIT-163 for running the office; and TAIT-105 for travel expenses, receipts and other non-project financial administration. For annual leave, the default text SHALL also tell the client, before logging, to total the person's own hours already logged on that season's issue over the season with the `summarize_worklogs` tool, and, when those hours plus the new hours exceed 187,5 h (5 weeks of 25 working days × 7,5 h), to tell the person and still log the leave if they want, never refusing it. The instructions SHALL be guidance only and SHALL NOT change how any tool validates or creates worklogs.

##### Scenario: Client connects with the default text

- **WHEN** `WORKLOG_INSTRUCTIONS` is unset or empty and an MCP client sends a valid `initialize` request to `/mcp`
- **THEN** the response's `result.instructions` is the built-in Finnish default, including the issue keys TAIT-205, TAIT-227, TAIT-167, TAIT-98, TAIT-218, TAIT-148, TAIT-138, TAIT-194, DOIT-238, DOIT-40, TAIT-163 and TAIT-105, the projects Lähtölaukaisu and Opiskelu, the guidance to find the vacation season's "Lomat <vuosi>" issue with TAIT-269 as an example, and the 187,5 h (5 viikkoa) warning.

##### Scenario: Instructions overridden by configuration

- **WHEN** `WORKLOG_INSTRUCTIONS` holds a multi-line Finnish text, given with real newlines or with literal `\n` sequences, and a client sends `initialize`
- **THEN** `result.instructions` is that text with newlines and Finnish characters (such as ä and ö) intact, and the built-in default is not sent.

##### Scenario: Leave in April–December

- **WHEN** a client follows the default instructions to log annual leave taken on 1.4.2026 or 31.12.2026
- **THEN** the instructions direct it to the "Lomat 2026" issue.

##### Scenario: Leave in January–March

- **WHEN** a client follows the default instructions to log annual leave taken on 15.1.2027 or on any day 1.3.–31.3.2027
- **THEN** the instructions direct it to the "Lomat 2026" issue, not "Lomat 2027".

##### Scenario: New season starts on 1 April

- **WHEN** a client follows the default instructions to log annual leave taken on 1.4.2027
- **THEN** the instructions direct it to the "Lomat 2027" issue.

##### Scenario: Season follows the leave day

- **WHEN** a client follows the default instructions to log, in April 2027, leave taken on 31.3.2027
- **THEN** the instructions direct it to the "Lomat 2026" issue, because the leave day decides the season.

##### Scenario: Leave over 5 weeks in the season

- **WHEN** a client follows the default instructions to log 7,5 h of leave on "Lomat 2026" for a person who already has 187,5 h logged on that issue between 1.4.2026 and 31.3.2027
- **THEN** the instructions direct it to tell the person that the season's leave would exceed 187,5 h (5 weeks), and when the person still wants it, the worklog is created with `create_worklog` as usual.

##### Scenario: Leave at or under 5 weeks in the season

- **WHEN** a client follows the default instructions to log leave so that the person's total on the season's issue, existing plus new, is at most 187,5 h
- **THEN** the instructions give no warning and the client logs the leave.

##### Scenario: Tools unchanged

- **WHEN** a client logs time with `create_worklog` to an issue that is not in the guidance, or logs leave that takes a season's total over 187,5 h
- **THEN** the worklog is created as before; the instructions do not restrict the tool.

## Acceptance criteria
- AC-1: `DEFAULT_WORKLOG_INSTRUCTIONS` states the vacation season rule for annual leave: season 1.4.–31.3., ticket year = leave day's year for April–December and the previous year for January–March, chosen by the leave day rather than the logging day; it no longer says "kuluvan vuoden" for the holiday ticket. *Verify:* unit test
- AC-2: The default text gives worked examples covering the boundaries and January–March: 31.12.2026 → Lomat 2026, 15.1.2027 → Lomat 2026, 31.3.2027 → Lomat 2026, 1.4.2027 → Lomat 2027 (and 1.4.2026 → Lomat 2026). *Verify:* unit test
- AC-3: The default text still tells the client to find the "Lomat <vuosi>" ticket with `get_issues`, keeps "esimerkki: TAIT-269 Lomat 2026" and "Älä käytä aina TAIT-269:ää", and every other category line is unchanged; an `initialize` request with `WORKLOG_INSTRUCTIONS` unset returns this text. *Verify:* integration test
- AC-4: Override behaviour and tools are unchanged: existing override tests and `create_worklog` tests pass (no code change in `create_worklog`), and `npm run check` and `npm test` pass. *Verify:* integration test
- AC-5: An AI client connected to the deployed server, asked to log leave for 31.3.2027 and 1.4.2027, picks "Lomat 2026" and "Lomat 2027" respectively. *Verify:* manual check
- AC-6: The default holiday line tells the client to check the person's own logged hours on the season ticket with `summarize_worklogs` before logging, names the limit "187,5 h" and "5 viikkoa", tells it to warn the person when existing + new hours exceed it, and states that logging is not blocked (e.g. "Älä estä kirjausta"). *Verify:* unit test
- AC-7: On the deployed server, an AI client asked to log leave that takes a test user's season total over 187,5 h warns the user and, when the user confirms, creates the worklog; leave that keeps the total at or under 187,5 h is logged without a warning. *Verify:* manual check

## Plan
- [x] 1. In `src/server.ts`, replace only the `- Vuosilomat:` line of `DEFAULT_WORKLOG_INSTRUCTIONS` with the vacation season line proposed in Context (season 1.4.–31.3.; season year rule for April–December and January–March; choose by leave day, not logging day; examples 1.4.2026–31.12.2026 → Lomat 2026, 15.1.2027 and 31.3.2027 → Lomat 2026, 1.4.2027 → Lomat 2027; search with `get_issues` for "Lomat" and the season year; keep "esimerkki: TAIT-269 Lomat 2026" and "Älä käytä aina TAIT-269:ää"; then the 5-week check: total the user's own hours on the ticket over the season with `summarize_worklogs` (`issueKeys`, `authorAccountId` from `get_users`, `from`/`to` = season), warn when existing + new exceed 187,5 h (5 viikkoa = 25 työpäivää × 7,5 h), ask whether to log anyway, and "Älä estä kirjausta"). Leave all other lines and all tool code, including `create_worklog`, unchanged. (AC-1, AC-2, AC-3, AC-6)
- [x] 2. In `test/server.test.ts`, update the AC-2 `initialize` default test: replace the `kuluvan vuoden "Lomat <vuosi>"` assertion with assertions for the season rule (`1.4.–31.3.`, `tammi–maaliskuussa`, `edellinen vuosi`, `lomapäivän`), the examples for 31.12.2026, 15.1.2027, 31.3.2027 and 1.4.2027, and assert `kuluvan vuoden` no longer appears; add assertions for `summarize_worklogs`, `187,5 h`, `5 viikkoa` and `Älä estä kirjausta`; keep the `get_issues` and TAIT-269 assertions. Check `test/docs.test.ts` and `README.md` still match (update the README only if it mentions the holiday rule). Run `npm run check` and `npm test`. (AC-1, AC-2, AC-3, AC-4, AC-6)
- [x] 3. After release, connect an AI client to the deployed server: ask it to log leave for 31.3.2027 and 1.4.2027 and confirm it picks Lomat 2026 and Lomat 2027; then, for a test user, log leave that keeps the season total at or under 187,5 h (no warning) and leave that takes it over (warning, then the worklog is created after confirmation). Remove the test worklogs afterwards and record the results in the pull request. (AC-5, AC-7)

## Risk
Low (tier 1). Only a guidance text and its tests change; no tool behaviour, infrastructure or deployment changes. The AI client still applies the rules itself, so it can misread a date or fail to find a ticket that does not exist yet (e.g. "Lomat 2027" before it is created); the worked examples reduce the first risk, and the client may ask the person in the second case. The 5-week warning depends on the AI calling `summarize_worklogs` with the right account id, ticket and season range and adding the new hours correctly; it can skip the check or miscount (e.g. wrong `from`/`to`, or the user's account id not found with `get_users`), so the warning is best-effort and not a guarantee. Because nothing is enforced in `create_worklog`, a missed or wrong warning never blocks or loses a worklog. The check adds one read call before each leave entry.
