---
id: CHG-10
title: Ohjeistus saldovapaan merkitsemiseen
project: prj_3d7a81bd
status: Implementing
revision: 18
tier_floor: 1
capabilities: []
requested_by: b00c692c-8051-7061-a3fd-47f37e5c81e4
models:
  implementation: opus
  review: opus
---

## Intent
Taitopilvi people who use an AI assistant through the Jira MCP server to record their time need the assistant to know the company's rule for saldovapaa (time off taken from the flexitime balance): absences of a few hours need no entry, because they are deducted from the flexitime balance automatically, and a full day of saldovapaa is recorded as a Tempo Plan Time entry of 7,5 h on TAIT-214 for that day. Today the server's worklog instructions don't mention saldovapaa, so an assistant might log it as a worklog, put it on the wrong ticket, or record short absences that need no entry.

## Scope
- Add a saldovapaa line to the built-in Finnish worklog instructions (`DEFAULT_WORKLOG_INSTRUCTIONS` in `src/server.ts`), which reach clients in the MCP `initialize` response's `instructions` field, the same way as the other leave categories (Vuosilomat, Palkattomat vapaat).
- The line says that saldovapaa of a few hours needs no entry, and that full-day saldovapaa is recorded with the existing `create_plan` tool (Tempo Plan Time) on TAIT-214 at 7,5 h per day (`secondsPerDay` 27000), not as a worklog: a single day with `startDate` = `endDate` = the day, and several consecutive days as one plan from the first to the last day with `includeNonWorkingDays` false, so weekends and other non-working days get no hours.
- Tests that check the new line and confirm that the other lines of the default text are unchanged.
- A README update so that the worklog-instructions description mentions saldovapaa among the covered categories.

## Out of scope
- New tools or a dedicated saldovapaa helper tool. The existing `create_plan` already creates the needed Tempo plan.
- Any change to how `create_plan`, `create_worklog` or other tools validate or create entries. The guidance does not restrict them.
- Reading or showing the person's flexitime balance (liukumasaldo).
- Changes to the `WORKLOG_INSTRUCTIONS` override mechanism, `infra/config.ts` or deployment. `factory/deploy.yaml` is unchanged.
- Changes to the public index page (`GET /`).

## Decisions
- **Where does the guidance appear?** As a new line in the built-in worklog instructions sent in the MCP `initialize` response, next to the other leave lines. *Reason:* the repository already gives all its company time-recording guidance this way (CHG-7, CHG-8), and no other mechanism, such as MCP prompts or resources, exists.
- **Which tool records full-day saldovapaa?** The existing `create_plan` with `issueKey` TAIT-214 and `secondsPerDay` 27000 (7,5 h). For a single day, `startDate` = `endDate` = the day; for several consecutive days, `startDate` is the first day and `endDate` the last day. *Reason:* the company guidance says "Tempo Plan Time" on TAIT-214, and `create_plan` creates Tempo Planner plans for a Jira issue. A worklog (`create_worklog`) would be the wrong kind of entry.
- **Is guidance enough, or also a dedicated tool for full-day saldovapaa?** Guidance only; the assistant uses the existing create_plan tool. *Reason:* create_plan already creates the needed Tempo Plan Time entry, so a new tool is not needed.
- **Several full saldovapaa days in a row: one plan per day or one plan for the range?** One plan with `create_plan` on TAIT-214 covering the whole range (`startDate` = first day, `endDate` = last day), `secondsPerDay` 27000, non-working days excluded (`includeNonWorkingDays` false). *Reason:* the person chose it; one plan is simpler to create and manage.

## Context
- repo: `src/server.ts`: `DEFAULT_WORKLOG_INSTRUCTIONS` (one `- <category>: <ticket>` line per category; the leave lines are `- Vuosilomat:` and `- Palkattomat vapaat:`), `resolveWorklogInstructions()` (the `WORKLOG_INSTRUCTIONS` env override replaces the whole default), and the `create_plan` tool (`issueKey`, `assigneeAccountId`, `startDate`, `endDate`, `secondsPerDay`, `includeNonWorkingDays`, `description`).
- repo: `test/server.test.ts`: the `worklog instructions` and `CHG-8 vacation season holiday guidance` suites. `previousDefaultLines` checks that the earlier lines stay unchanged.
- repo: `README.md`: the "### Worklog instructions" section lists the covered categories. `test/docs.test.ts` checks the README.
- repo: `infra/config.ts`: `WORKLOG_INSTRUCTIONS` override is `undefined`, so production uses the built-in default.
- spec: `factory/specs/tempo-mcp/spec.md`: requirements "Worklog guidance instructions" and "Tempo plan management".
- doc: `factory/changes/archive/2026-12-09-CHG-7-add-taitopilvi-worklog-instructions-to-the-mcp-ser/change.md` and `factory/changes/archive/2026-12-10-CHG-8-log-vacation-hours-to-the-current-vacation-seasons/change.md`: earlier changes to the same instructions.
- Company guidance (verbatim): "Saldovapaat — Jos pidät saldovapaita, ne vähennetään automaatisesti liukumasaldostasi. Muutaman tunnin poissaoloja ei tarvitse erikseen merkitä kalenteriin. Jos pidät koko päivän saldovapaita, merkitse ne Tempo Plan Time -toiminnolla siten, että laitat kyseiselle päivälle 7,5 tunnin merkinnän tiketille: TAIT-214"

## Requirements
### tempo-mcp

#### MODIFIED Requirement: Worklog guidance instructions

The system SHALL return an `instructions` text in its MCP `initialize` response that tells clients which Jira issue Taitopilvi's internal work categories are logged to. The system SHALL take the text from the environment variable `WORKLOG_INSTRUCTIONS` when it holds non-whitespace content, keeping its UTF-8 characters and newlines, turning literal `\n` sequences into newlines and trimming surrounding whitespace. Otherwise it SHALL use a built-in Finnish default text. The default text SHALL cover every category in the agreed mapping:

- TAIT-205 for Biweekly and recurring meetings (Asiakkuuspalaveri, Retro, Työhyvinvointipalaveri, DOIT-palaveri).
- TAIT-227 for other and smaller internal meetings, announcements, emails and other non-billable mandatory communication.
- TAIT-167 for internal systems and computer updates.
- For annual leave, the "Lomat <vuosi>" issue of the vacation season (lomakausi, 1 April to 31 March) that the leave day belongs to. The season year is the leave day's year for April–December and the previous year for January–March. The client finds the issue with the issue search. The text gives worked examples that include 31.3. and 1.4., and gives TAIT-269 Lomat 2026 only as an example.
- TAIT-98 for unpaid leave, with a reminder to notify payroll.
- For saldovapaa (time off taken from the flexitime balance): absences of a few hours are deducted from the flexitime balance automatically and need no entry. Full-day saldovapaa is recorded as a Tempo plan (Tempo Plan Time) with the `create_plan` tool on TAIT-214 at 7,5 h per day (`secondsPerDay` 27000), and not as a worklog. A single day is one plan with `startDate` = `endDate` = the day. Several consecutive full days are one plan covering the whole range (`startDate` = first day, `endDate` = last day) with `includeNonWorkingDays` false, so that only working days get the 7,5 h.
- TAIT-218 for strategy work.
- TAIT-148 for recruitment.
- The person's own LAU ticket made by their mentor (project Lähtölaukaisu) for onboarding.
- The person's own OP ticket (project Opiskelu) for studying.
- TAIT-138 for sales, unless a customer-specific ticket exists.
- TAIT-194 for marketing.
- DOIT-238 for Tietotiistai.
- DOIT-40 for Touhutorstai.
- TAIT-163 for running the office.
- TAIT-105 for travel expenses, receipts and other non-project financial administration.

For annual leave, the default text SHALL also tell the client what to do before logging: total the person's own hours already logged on that season's issue over the season with the `summarize_worklogs` tool. When those hours plus the new hours exceed 187,5 h (5 weeks of 25 working days × 7,5 h), the client tells the person and still logs the leave if they want it, never refusing it. The instructions SHALL be guidance only and SHALL NOT change how any tool validates or creates worklogs or plans.

##### Scenario: Client connects with the default text

- **WHEN** `WORKLOG_INSTRUCTIONS` is unset or empty and an MCP client sends a valid `initialize` request to `/mcp`
- **THEN** the response's `result.instructions` is the built-in Finnish default. It includes the issue keys TAIT-205, TAIT-227, TAIT-167, TAIT-98, TAIT-214, TAIT-218, TAIT-148, TAIT-138, TAIT-194, DOIT-238, DOIT-40, TAIT-163 and TAIT-105, the projects Lähtölaukaisu and Opiskelu, the guidance to find the vacation season's "Lomat <vuosi>" issue with TAIT-269 as an example, the 187,5 h (5 viikkoa) warning, and the saldovapaa guidance.

##### Scenario: Instructions overridden by configuration

- **WHEN** `WORKLOG_INSTRUCTIONS` holds a multi-line Finnish text, given with real newlines or with literal `\n` sequences, and a client sends `initialize`
- **THEN** `result.instructions` is that text with its newlines and Finnish characters (such as ä and ö) intact, and the built-in default is not sent.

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
- **THEN** the instructions direct it to tell the person that the season's leave would exceed 187,5 h (5 weeks). When the person still wants it, the worklog is created with `create_worklog` as usual.

##### Scenario: Leave at or under 5 weeks in the season

- **WHEN** a client follows the default instructions to log leave so that the person's total on the season's issue, existing plus new, is at most 187,5 h
- **THEN** the instructions give no warning and the client logs the leave.

##### Scenario: Full-day saldovapaa

- **WHEN** a client follows the default instructions to record a full day of saldovapaa on a given day
- **THEN** the instructions direct it to create one Tempo plan with `create_plan` on TAIT-214 with `startDate` = `endDate` = that day and 7,5 h (`secondsPerDay` 27000), and not to create a worklog.

##### Scenario: Several consecutive full days of saldovapaa

- **WHEN** a client follows the default instructions to record full-day saldovapaa from a Thursday to the following Tuesday
- **THEN** the instructions direct it to create one Tempo plan with `create_plan` on TAIT-214 with `startDate` = the Thursday, `endDate` = the Tuesday, `secondsPerDay` 27000 and `includeNonWorkingDays` false, so that each working day gets 7,5 h and the weekend gets none, rather than one plan per day.

##### Scenario: Saldovapaa of a few hours

- **WHEN** a person tells the client they took a few hours of saldovapaa
- **THEN** the instructions tell the client that no entry is needed, because the hours are deducted from the flexitime balance automatically.

##### Scenario: Tools unchanged

- **WHEN** a client logs time with `create_worklog` to an issue that is not in the guidance, logs leave that takes a season's total over 187,5 h, or creates a plan on TAIT-214 with other hours
- **THEN** the worklog or plan is created as before. The instructions do not restrict the tools.

## Acceptance criteria
- AC-1: `DEFAULT_WORKLOG_INSTRUCTIONS` has one line starting with `- Saldovapaat:`. The line says in Finnish that saldovapaa of a few hours is deducted automatically from the flexitime balance (liukumasaldo) and needs no entry. It also says that full-day saldovapaa is recorded with `create_plan` (Tempo Plan Time) on TAIT-214 at 7,5 h per day (`secondsPerDay` 27000), for the person's own account, and not with `create_worklog`: a single day with `startDate` = `endDate` = the day, and several consecutive days as one plan from the first to the last day with `includeNonWorkingDays` false, not one plan per day. *Verify:* unit test
- AC-2: An MCP `initialize` request without `WORKLOG_INSTRUCTIONS` returns the default text, including TAIT-214 and the saldovapaa line. An override still replaces the whole default. *Verify:* integration test
- AC-3: All earlier lines of the default text (`previousDefaultLines` and the `- Vuosilomat:` line) are unchanged, and no tool's input schema or behaviour changes. *Verify:* unit test
- AC-4: README's "Worklog instructions" section mentions saldovapaa among the covered categories, and `npm run build` (type-check, lint, tests, synth) passes. *Verify:* unit test

## Plan
- [x] 1. In `src/server.ts`, add a `- Saldovapaat:` line to `DEFAULT_WORKLOG_INSTRUCTIONS` directly after the `- Palkattomat vapaat:` line. Base the wording on the company guidance: a few hours need no entry because they are deducted from liukumasaldo automatically; for full days, use `create_plan` with issueKey TAIT-214, `secondsPerDay` 27000 (7,5 h per day) and the person's own `assigneeAccountId` (found with `get_users`); a single day has `startDate` = `endDate` = the day; several consecutive days are one plan with `startDate` = first day, `endDate` = last day and `includeNonWorkingDays` false (set explicitly, so weekends and other non-working days get no hours), not one plan per day; do not use `create_worklog`. Leave all other lines unchanged. (AC-1, AC-3)
- [x] 2. In `test/server.test.ts`, add a `CHG-10 saldovapaa guidance` suite. It checks the saldovapaa line's content (TAIT-214, `create_plan`, 27000 / 7,5 h, no entry for a few hours, not `create_worklog`, one plan for a range of consecutive days with first and last day, `includeNonWorkingDays` false), adds TAIT-214 to the issue keys checked in the `initialize` default-text test, keeps the override and `previousDefaultLines` tests passing, and checks that the `tools/list` schemas of `create_plan` and `create_worklog` are unchanged. (AC-1, AC-2, AC-3)
- [ ] 3. In `README.md`, mention saldovapaa in the "### Worklog instructions" category list, add a `test/docs.test.ts` check for it, and run `npm run build`. (AC-4)

## Risk
Low (tier 1). The change only adds one line of guidance text and its tests. No tool logic, infrastructure or deployment changes. The main risk is wording: an assistant could misread the line, for example by creating a worklog instead of a plan, or by recording a short absence. Clear Finnish wording that names the tool and its parameters, and the tests, reduce this. When a production override is set through `WORKLOG_INSTRUCTIONS`, it hides the new default. Today none is set.
