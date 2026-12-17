---
id: CHG-11
title: "Tempo plan tools: recurrence end date on update and start time on create"
project: prj_3d7a81bd
status: Implementing
revision: 25
tier_floor: 1
capabilities: []
requested_by: b00c692c-8051-7061-a3fd-47f37e5c81e4
models:
  implementation: opus
  review: opus
---

## Intent
People use AI agents to keep their Tempo plans up to date through this MCP server. One agent tried to split a recurring weekday plan (plan 1650, 16.11.2026–26.3.2027, 7 h/day, starting 9:30) into two: it shortened the plan to end on 30.12.2026 and created a new one for 1.1.–26.3.2027. Two things went wrong. `update_plan` failed with Tempo's error "Must provide recurrenceEndDate if plan is recurring", because the caller cannot pass `recurrenceEndDate` even when every other field is given. `create_plan` cannot set a start time, so the new plan started at 00:00 instead of 9:30. This change lets callers set `recurrenceEndDate` on update, makes update send it for recurring plans, and lets callers set the start time on create.

## Scope
- `update_plan` accepts an optional `recurrenceEndDate` (YYYY-MM-DD) and sends it to Tempo.
- `update_plan` keeps changing only the fields the caller gives. Every other field, including `recurrenceEndDate`, keeps the plan's current value.
- `update_plan` always sends a `recurrenceEndDate` for a recurring plan (a `rule` other than `NEVER`), using a default when the caller gives none (see Decisions).
- `create_plan` accepts an optional `startTime` (HH:MM, 24-hour) and sends it to Tempo.
- Guidance on daily load in the tool descriptions of `create_plan` and `update_plan` and in the README: before creating or changing a plan, the agent uses `get_plans` to check the assignee's existing plans for the same days, keeps the total planned time on any day at or below 7.5 h, and tells the user about overlaps.
- Tests for both tools and an updated README description of `create_plan` and `update_plan`.

## Out of scope
- A dedicated `split_plan` tool. Splitting a plan is done with `update_plan` and `create_plan`.
- Checking or warning about the 7.5 h daily limit in code. This change only adds guidance to the tool descriptions; whether to add a check is an open question.
- Setting `startTime` through `update_plan`, or `rule` / `recurrenceEndDate` through `create_plan` (open question; today update keeps the plan's existing `startTime` and `rule`).
- `get_plans`, `delete_plan` and the worklog tools.
- Deployment: no change to `factory/deploy.yaml` or `infra/`.

## Decisions
- **Should `update_plan` fill fields the caller leaves out from the plan's current values?** Yes. Update changes only the given fields and the rest stay as they are, including `startTime`, `rule` and `recurrenceEndDate`. *Reason:* the person wants partial updates to be safe. `mergePlan` already works this way; the change keeps it and covers `recurrenceEndDate` in tests.
- **Which `recurrenceEndDate` does `update_plan` send for a recurring plan when the caller gives none?** Confirmed by the person (answer A): when the caller changes `endDate` of a recurring plan without giving `recurrenceEndDate`, `recurrenceEndDate` becomes the new `endDate`. Otherwise it keeps the plan's current `recurrenceEndDate`, or the plan's resulting `endDate` if the plan has none. A value the caller gives always wins. *Reason:* fits splitting a plan.
- **What counts as a recurring plan?** A plan whose `rule` is present and is not `NEVER`. *Reason:* `NEVER` is Tempo's value for a plan that does not repeat (see the `update_plan` test fixture). Plans with `NEVER` or no rule keep today's behaviour, and `recurrenceEndDate` is sent only if the caller or the current plan has one.
- **What format does `startTime` use?** `HH:MM`, 24-hour (00:00–23:59), the same form Tempo returns (e.g. `09:00`). If it is left out, nothing is sent and Tempo's default applies. *Reason:* it matches the existing `TempoPlan.startTime` and `PlanInput.startTime`.
- **Should we also build a dedicated tool for splitting a plan in two?** No. *Reason:* the person says it is enough that `update_plan` and `create_plan` work.
- **How should agents avoid planning more than 7.5 h on one day?** Through guidance in the `create_plan` and `update_plan` tool descriptions and the README: check the assignee's existing plans for the same days with `get_plans` first, keep the daily total at or below 7.5 h, and tell the user about overlaps. *Reason:* the person asked for it. Whether the tools should also check or warn in code is still open, so no check is built in this change.

## Context
- repo: `src/server.ts`. `planFields` (shared zod fields), the `create_plan` and `update_plan` tool registrations (their `description` strings, e.g. "Create a Tempo Planner plan that allocates an assignee time per day…"), `PlanChanges`, and `mergePlan`, which builds the full PUT body from the plan read with `GET /plans/{id}`. `mergePlan` already copies `startTime`, `rule` and `recurrenceEndDate` from the current plan, but the caller cannot override `recurrenceEndDate`, and `JSON.stringify` drops it from the body when the GET response has no value. In the session log, Tempo rejected the PUT for recurring plan 1650 even though every other field was given, so either the GET response had no `recurrenceEndDate` for that plan or Tempo needs one that fits the new dates. The fix must not rely on the GET value alone.
- repo: `src/tempo-client.ts`. `PlanInput` already has the optional `startTime`, `rule` and `recurrenceEndDate` fields, and `TempoPlan` returns them. No client change is expected.
- repo: `test/plan-tools.test.ts`. Tool-level tests with a mocked fetch. The `update_plan` fixture is a non-recurring plan (`rule: 'NEVER'`, `startTime: '09:00'`) and asserts the exact PUT body.
- repo: `test/tempo-client.test.ts`. Client tests for plan requests; no change expected.
- doc: `README.md`, lines 12–14, describe `get_plans`, `create_plan` and `update_plan`.
- spec: `factory/specs/tempo-mcp/spec.md`, requirement "Tempo plan management".
- archive: CHG-5 added the plan tools (commit 13e6e47).

## Requirements
### tempo-mcp

#### MODIFIED Requirement: Tempo plan management

The system SHALL provide `create_plan`, `update_plan` and `delete_plan`. A plan SHALL be targeted either by a Jira issue key, which is resolved to the Jira issue id with plan item type `ISSUE`, or by an explicit Tempo plan item id plus plan item type, and the system SHALL reject requests that supply both or neither (for creation) or only half of the explicit pair. Creation SHALL require `assigneeAccountId`, `startDate`, `endDate` and `secondsPerDay`, and accept optional `includeNonWorkingDays`, `description` and `startTime` (`HH:MM`, 24-hour), and SHALL send a supplied `startTime` to Tempo. Update SHALL change only the fields supplied by the caller and SHALL preserve the plan's current values for all other fields, including `startTime`, `rule` and `recurrenceEndDate`. Update SHALL accept an optional `recurrenceEndDate` (YYYY-MM-DD). For a recurring plan (a `rule` other than `NEVER`), update SHALL always send a `recurrenceEndDate`: the caller's value if given; otherwise the new `endDate` if the caller changes `endDate`; otherwise the plan's current `recurrenceEndDate`; otherwise the plan's resulting `endDate`. The descriptions of `create_plan` and `update_plan` SHALL instruct the caller to check the assignee's existing plans for the same days with `get_plans` before creating or changing a plan, to keep the total planned time on any day at or below 7.5 hours, and to tell the user about overlapping plans. Deletion SHALL require `confirm: true`. Tempo and Jira errors SHALL be returned as MCP tool errors.

##### Scenario: Create a plan for a Jira issue

- **WHEN** a caller supplies an issue key, assignee account id, start and end dates and seconds per day to `create_plan`
- **THEN** the system resolves the Jira issue id, creates the Tempo plan with plan item type `ISSUE`, and returns the created plan with its id

##### Scenario: Create a plan with a start time

- **WHEN** a caller supplies `startTime` `09:30` to `create_plan`
- **THEN** the Tempo create request contains `startTime` `09:30`

##### Scenario: Invalid start time

- **WHEN** a caller supplies a `startTime` that is not a valid 24-hour `HH:MM` time, such as `9:30` or `24:00`
- **THEN** the request is rejected and no Tempo request is made

##### Scenario: Create a plan for a non-issue plan item

- **WHEN** a caller supplies `planItemId` and `planItemType` `PROJECT` instead of an issue key
- **THEN** the system creates the Tempo plan for that plan item without a Jira lookup

##### Scenario: Conflicting targeting

- **WHEN** a caller supplies both an issue key and a plan item id, or a plan item id without a type
- **THEN** the request is rejected and no Tempo request is made

##### Scenario: Update selected plan fields

- **WHEN** a caller invokes `update_plan` with a plan id and fewer than all fields
- **THEN** the current plan is read from Tempo and its other values, including `startTime`, `rule` and `recurrenceEndDate`, are preserved in the update

##### Scenario: Update the recurrence end date

- **WHEN** a caller invokes `update_plan` with `recurrenceEndDate`
- **THEN** the Tempo update request contains that `recurrenceEndDate`

##### Scenario: Shorten a recurring plan by its end date

- **WHEN** a caller changes only `endDate` of a plan whose `rule` is not `NEVER`
- **THEN** the Tempo update request contains `recurrenceEndDate` equal to the new `endDate`

##### Scenario: Recurring plan without a recurrence end date

- **WHEN** a caller updates a plan whose `rule` is not `NEVER`, the plan read from Tempo has no `recurrenceEndDate`, and the caller supplies neither `recurrenceEndDate` nor `endDate`
- **THEN** the Tempo update request contains `recurrenceEndDate` equal to the plan's `endDate`

##### Scenario: Daily load guidance

- **WHEN** a caller lists the server's tools
- **THEN** the descriptions of `create_plan` and `update_plan` tell the caller to check the assignee's existing plans for the same days with `get_plans`, to keep the planned time on any day at or below 7.5 hours, and to tell the user about overlaps

##### Scenario: Delete without confirmation

- **WHEN** `delete_plan` is called without the literal `confirm: true`
- **THEN** the request is rejected and no Tempo deletion is made

##### Scenario: Tempo error

- **WHEN** Tempo responds with an error to a plan request
- **THEN** the tool returns a result with `isError: true` and the error message

## Acceptance criteria
- AC-1: `create_plan` accepts an optional `startTime` in 24-hour `HH:MM` form and sends it unchanged in the Tempo create body. When it is left out, no `startTime` is sent. An invalid value (e.g. `9:30`, `24:00`, `09:60`) is rejected before any Tempo or Jira request. *Verify:* unit test
- AC-2: `update_plan` accepts an optional `recurrenceEndDate` (YYYY-MM-DD) and sends the caller's value in the PUT body, overriding the plan's current value. *Verify:* unit test
- AC-3: For a recurring plan (`rule` other than `NEVER`), the PUT body always contains `recurrenceEndDate`. It is the new `endDate` when the caller changes `endDate` without `recurrenceEndDate`. Otherwise it is the current plan's value, or the plan's resulting `endDate` when the plan has none. This includes the split case: plan with `rule` `WEEKLY`, `recurrenceEndDate` 2027-03-26, updated with `endDate` 2026-12-30 only. *Verify:* unit test
- AC-4: `update_plan` changes only the given fields: a partial update of a recurring plan keeps its `startTime`, `rule` and other fields, and a description-only update of a recurring plan with a `recurrenceEndDate` keeps that value. For a plan with `rule` `NEVER`, the PUT body is unchanged from today's, and the existing `update_plan` tests pass without changes to their expected bodies. *Verify:* unit test
- AC-5: The descriptions of `create_plan` and `update_plan` returned by the server's tool list tell the caller to check the assignee's existing plans for the same days with `get_plans` first, to keep the planned time on any day at or below 7.5 h, and to tell the user about overlaps. No code check of the daily total is added. *Verify:* unit test
- AC-6: The README describes `startTime` on `create_plan`, `recurrenceEndDate` and the recurring-plan default on `update_plan`, and the 7.5 h daily-load guidance; the tool input schemas describe `startTime` and `recurrenceEndDate`. `npm run verify` passes. *Verify:* manual check

## Plan
- [x] 1. In `src/server.ts`, add a `startTime` zod field (regex `^([01]\d|2[0-3]):[0-5]\d$`, described as "Start time of the planned day, HH:MM 24-hour, e.g. 09:30") to the `create_plan` input schema, and pass `input.startTime` to `tempo.createPlan`. In `test/plan-tools.test.ts`, add `create_plan` tests: the start time appears in the POST body; it is absent when left out; invalid values (`9:30`, `24:00`, `09:60`) are rejected with no fetch calls. (AC-1)
- [ ] 2. In `src/server.ts`, add an optional `recurrenceEndDate` (the `date` schema) to the `update_plan` input schema and to `PlanChanges`, so it also counts toward "at least one field". In `mergePlan`, work out `recurrenceEndDate` in this order: the caller's value; for a recurring plan (`current.rule` present and not `NEVER`), the new `changes.endDate` if given; the current value; for a recurring plan, the resulting `endDate`. Leave it out for non-recurring plans with no value. Keep every other field taken from the current plan unless the caller gives it. (AC-2, AC-3, AC-4)
- [ ] 3. In `test/plan-tools.test.ts`, add `update_plan` tests with a recurring fixture (`rule: 'WEEKLY'`, `startTime: '09:30'`, `recurrenceEndDate: '2027-03-26'`). Cover: the caller's `recurrenceEndDate` is sent; the split case (`endDate: '2026-12-30'` only) sends `recurrenceEndDate: '2026-12-30'` and keeps `startTime` and `rule`; a description-only change keeps `recurrenceEndDate: '2027-03-26'`, `startTime` and `rule`; a recurring plan without `recurrenceEndDate` and a description-only change sends the plan's `endDate`. Confirm the existing `NEVER`-rule tests still pass unchanged. (AC-2, AC-3, AC-4)
- [ ] 4. In `src/server.ts`, extend the `description` strings of `create_plan` and `update_plan` with the daily-load guidance: before creating or changing a plan, call `get_plans` for the assignee and the same dates, keep the total planned time on any day at or below 7.5 h (27000 seconds), and tell the user about overlapping plans. Do not add a code check of the daily total. In `test/plan-tools.test.ts`, add a unit test that lists the server's tools and checks that both descriptions mention `get_plans`, 7.5 h and overlaps. (AC-5)
- [ ] 5. Update `README.md` (the `create_plan` and `update_plan` bullets) to describe `startTime` on `create_plan`, `recurrenceEndDate` and the recurring-plan default on `update_plan`, and the 7.5 h daily-load guidance (check `get_plans` first, stay at or below 7.5 h per day, tell the user about overlaps). Check that the tool input schemas describe `startTime` and `recurrenceEndDate`. Run `npm run verify`. (AC-6)

## Risk
Low. The change is limited to the inputs and descriptions of two tools and the PUT body for recurring plans, and non-recurring plans keep today's behaviour. If Tempo treats `startDate`–`endDate` as one occurrence and `recurrenceEndDate` as the end of the series, setting `recurrenceEndDate` to the new `endDate` could end the recurrence differently than a caller meant; callers can always pass `recurrenceEndDate` explicitly, and their value wins. The 7.5 h limit is guidance only: an agent that ignores the tool description can still overbook a day, which stays possible until a code check is decided. Tempo errors are still returned as tool errors. Tier 1: no deployment, data model or authentication change.
