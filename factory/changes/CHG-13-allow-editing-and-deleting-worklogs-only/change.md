---
id: CHG-13
title: Allow editing and deleting worklogs only within two weeks
project: prj_3d7a81bd
status: Implementing
revision: 14
tier_floor: 1
capabilities: []
requested_by: b00c692c-8051-7061-a3fd-47f37e5c81e4
models:
  implementation: opus
  review: opus
---

## Intent
Taitopilvi's people log their working time in Tempo through AI agents connected to this MCP server. An agent shouldn't be able to change or remove old time entries that may already be approved, reported or invoiced. The server should therefore let the `update_worklog` and `delete_worklog` tools change only worklogs from the last two weeks. For older ones, the tools refuse with a clear error the agent can pass on to the person. Creating and reading worklogs stay as they are.

## Scope
- `update_worklog` refuses when the existing worklog started more than 14 days ago. It makes no Tempo update.
- `update_worklog` refuses when the update would move the worklog's start to more than 14 days ago.
- `delete_worklog` first reads the worklog from Tempo. It refuses, and makes no Tempo deletion, when the worklog started more than 14 days ago.
- The refusal is an MCP tool error (`isError: true`) with a message that names the worklog, its start date, the 14-day limit and the earliest allowed start date.
- The tool descriptions of `update_worklog` and `delete_worklog` mention the limit, so agents know it before they call.
- The README tool list mentions the limit.
- Tests for the limit, including the boundary.

## Out of scope
- `create_worklog`: it may still create worklogs for any date, including dates more than 14 days ago.
- `get_worklogs` and `summarize_worklogs`: reading and summaries are unchanged.
- Tempo plan tools (`create_plan`, `update_plan`, `delete_plan`) and the Jira tools.
- Making the 14-day limit configurable: the limit is fixed in code (see Decisions).
- An override or admin bypass, and per-user rules.
- Any UI, and changes to `factory/deploy.yaml` or the infrastructure.
- Restricting edits made directly in Tempo or Jira: the limit applies only to this MCP server's tools.

## Decisions
- **What is the worklog's age measured from?** From its start: `startDate` plus `startTime` (00:00:00 when there is no start time), read as UTC. Tempo's `createdAt` is not used. *Reason:* it is the day the work was logged for, which is what timesheet approval and invoicing follow. Confirmed by the person.
- **How is "two weeks" counted?** It is a fixed 14 days, set in code and not configurable. The cutoff is the current time minus 14 × 24 hours. A worklog whose start is at or after the cutoff may be changed; an older one may not. *Reason:* simple and predictable. Confirmed by the person.
- **May an update move a worklog's start to older than two weeks?** No. The new start date and time must also be within the limit. *Reason:* otherwise an agent could create an entry today and move it into the closed period, which gets around the rule. Confirmed by the person.
- **Does the limit apply to `create_worklog`?** No. *Reason:* the person asked only about editing and deleting. Creating and reading are unaffected.

## Context
- repo: `src/server.ts`: `update_worklog` (around lines 184–240) already reads the current worklog with `tempo.getWorklog` and merges the changes. `delete_worklog` (around lines 242–264) calls `tempo.deleteWorklog` directly without reading the worklog. Errors are returned through `toolError()` (around line 529) as `{ isError: true, content: [{ type: 'text', text }] }`.
- repo: `src/tempo-client.ts`: `TempoWorklog` has `startDate` (`YYYY-MM-DD`), an optional `startTime` (`HH:MM:SS`), and `createdAt`/`updatedAt`. It also has `getWorklog`, `updateWorklog` and `deleteWorklog`.
- repo: `test/plan-tools.test.ts`: the pattern for tool tests, with a `mockFetch` route mock and a `callTool` helper going through `createTempoMcpHandler`. `test/client-sign-in.test.ts` uses `vi.useFakeTimers({ toFake: ['Date'] })` to fix the clock.
- repo: `test/server.test.ts`: checks the tool list and annotations. `test/docs.test.ts` checks that the README lists the tools.
- doc: `README.md`: the tool list (lines 7–11).
- spec: `factory/specs/tempo-mcp/spec.md`, requirement "Tempo worklog management".

## Requirements
### tempo-mcp

#### MODIFIED Requirement: Tempo worklog management

The system SHALL provide `create_worklog`, `update_worklog`, and `delete_worklog`. Creation SHALL resolve the supplied Jira issue key before creating the Tempo worklog. Update SHALL preserve existing values for fields not supplied by the caller. Deletion SHALL require `confirm: true`. A worklog's start is its `startDate` and `startTime` (00:00:00 when there is no start time), read as UTC. The edit window is the 14 days (14 × 24 hours) before the current time. `update_worklog` and `delete_worklog` SHALL change only worklogs whose start is within the edit window. `update_worklog` SHALL NOT move a worklog's start outside the edit window. When these tools refuse, they SHALL make no change in Tempo and SHALL return a tool error that names the worklog ID, its start date, the 14-day limit and the earliest allowed start date. `create_worklog` SHALL NOT be limited by the edit window.

##### Scenario: Create a worklog

- **WHEN** a caller supplies a valid Jira issue key, author account ID, time, and start date to `create_worklog`
- **THEN** the system resolves the Jira issue ID, creates the Tempo worklog, and returns its Tempo worklog ID.

##### Scenario: Create an old worklog

- **WHEN** a caller invokes `create_worklog` with a start date more than 14 days ago
- **THEN** the worklog is created as before.

##### Scenario: Update selected fields

- **WHEN** a caller updates fewer than all fields of an existing worklog whose start is within the edit window
- **THEN** the remaining fields are read from Tempo and preserved in the update.

##### Scenario: Update an old worklog

- **WHEN** a caller invokes `update_worklog` for a worklog whose start is more than 14 days ago
- **THEN** the system returns a tool error saying the worklog is outside the 14-day edit window, and no Tempo update is made.

##### Scenario: Move a worklog outside the edit window

- **WHEN** a caller invokes `update_worklog` for a recent worklog with a `startDate` and `startTime` more than 14 days ago
- **THEN** the system returns a tool error saying the new start is outside the 14-day edit window, and no Tempo update is made.

##### Scenario: Delete a recent worklog

- **WHEN** `delete_worklog` is called with `confirm: true` for a worklog whose start is within the edit window
- **THEN** the system reads the worklog from Tempo, deletes it, and reports it as deleted.

##### Scenario: Delete an old worklog

- **WHEN** `delete_worklog` is called with `confirm: true` for a worklog whose start is more than 14 days ago
- **THEN** the system returns a tool error saying the worklog is outside the 14-day edit window, and no Tempo deletion is made.

##### Scenario: Delete without confirmation

- **WHEN** `delete_worklog` is called without the literal `confirm: true`
- **THEN** the request is rejected and no Tempo deletion is made.

##### Scenario: Edit window boundary

- **WHEN** a worklog's start is exactly 14 × 24 hours before the current time
- **THEN** `update_worklog` and `delete_worklog` treat it as within the edit window.

## Acceptance criteria
- AC-1: `update_worklog` on a worklog whose start is more than 14 × 24 h ago returns `isError: true` with a message naming the worklog ID, its start date, the 14-day limit and the earliest allowed start date, and sends no `PUT /worklogs/{id}` to Tempo. *Verify:* unit test
- AC-2: `update_worklog` on a recent worklog with a new `startDate`/`startTime` more than 14 × 24 h ago returns `isError: true` and sends no `PUT` to Tempo. With a new start inside the window, the update goes through and unchanged fields are preserved. *Verify:* unit test
- AC-3: `delete_worklog` reads the worklog first (`GET /worklogs/{id}`). For a worklog whose start is more than 14 × 24 h ago, it returns `isError: true` with the same kind of message and sends no `DELETE` to Tempo. For a recent worklog, it deletes as before. *Verify:* unit test
- AC-4: A worklog whose start is exactly 14 × 24 h before the current time (fixed clock) may be updated and deleted. One second earlier, it is refused. A worklog without `startTime` is treated as starting at 00:00:00 UTC. *Verify:* unit test
- AC-5: `create_worklog` still creates a worklog with a start date more than 14 days ago, and the input schemas of `create_worklog`, `get_worklogs` and `summarize_worklogs` are unchanged. *Verify:* unit test
- AC-6: The `update_worklog` and `delete_worklog` tool descriptions and the README tool list say that only worklogs that started within the last 14 days can be updated or deleted. *Verify:* unit test
- AC-7: `npm run build`, lint and the full test suite pass. *Verify:* integration test

## Plan
- [x] 1. In `src/server.ts`, add a small exported helper with a constant `WORKLOG_EDIT_WINDOW_DAYS = 14`. It computes a worklog's start instant from `startDate` + `startTime` (default `00:00:00`, read as UTC) and checks it against `now − 14 × 24 h`, with an injectable `now` for tests. It also builds the refusal message: worklog ID, start date, 14-day limit, earliest allowed start date. Add unit tests for the helper, including the exact boundary, one second past it, and a missing `startTime` (AC-4).
- [x] 2. In `update_worklog`, after `tempo.getWorklog`, refuse with `toolError` when the current start is outside the window. Also refuse when the merged new `startDate`/`startTime` is outside it. Do this before resolving the issue or calling `tempo.updateWorklog`. Add the limit to the tool description. Add tool tests in a new `test/worklog-tools.test.ts`, following the `mockFetch`/`callTool` pattern of `test/plan-tools.test.ts` and fixing the clock with `vi.useFakeTimers({ toFake: ['Date'] })`. Cover an old worklog with no PUT, a move outside the window with no PUT, and a valid update that preserves fields (AC-1, AC-2, AC-4).
- [x] 3. In `delete_worklog`, call `tempo.getWorklog` first and refuse with `toolError` when its start is outside the window. Delete only otherwise. Add the limit to the tool description. Add tool tests for an old worklog with no DELETE, a recent worklog that is deleted, and the boundary (AC-3, AC-4).
- [x] 4. Add a test that `create_worklog` still creates a worklog more than 14 days old and that the create and read tool input schemas are unchanged. Update the `update_worklog` and `delete_worklog` lines in the `README.md` tool list to state the 14-day limit, with tests for the descriptions and the README (AC-5, AC-6).
- [ ] 5. Run `npm run build`, lint and the full test suite, and fix any failures (AC-7).

## Risk
Low. The change only adds a refusal path to two existing tools and one extra Tempo read in `delete_worklog`. No infrastructure, authentication or deployment changes. Possible issues:
- Time zone: the start is read as UTC, but people work in Finnish time (UTC+2/+3). Near the boundary, a worklog may be refused or allowed up to about three hours differently from what a person in Finland expects.
- Agents that used to delete old worklogs will now get errors. That is the intended behaviour.
- The limit only applies through this MCP server. People can still edit old worklogs directly in Tempo.
