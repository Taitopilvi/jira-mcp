---
id: CHG-5
title: Add Tempo plan tools for reading, creating and editing plans
project: prj_3d7a81bd
status: Implementing
revision: 11
tier_floor: 1
capabilities: []
requested_by: b00c692c-8051-7061-a3fd-47f37e5c81e4
models:
  implementation: opus
  review: opus
---

## Intent
People who use the Jira MCP server from an AI client can already read and manage Tempo worklogs, but they cannot see or change Tempo Planner plans (the allocated time people are scheduled to spend on issues or projects). They need MCP tools to read plans for any assignee, create plans against Jira issues or other Tempo plan items such as projects, edit existing plans without losing untouched values, and delete plans with an explicit confirmation, so that capacity planning can be done in the same conversation as time tracking.

## Scope
- New MCP tools `get_plans`, `create_plan`, `update_plan` and `delete_plan`, registered after the existing seven tools.
- `TempoClient` plan methods and types for the Tempo Planner API (`/plans` list, create, get, update, delete) with pagination via `metadata.next`.
- Targeting plans either by Jira issue key (resolved to the issue id, type `ISSUE`) or by an explicit Tempo plan item id plus type (e.g. `PROJECT`).
- Any assignee via `assigneeAccountId`; `get_plans` with optional date range and optional assignee filter.
- Jira issue-key enrichment of issue plan items in tool results.
- Unit tests for the client and tools, updated tool-list test, README documentation of the four tools.

## Out of scope
- Changes to the OAuth flow, scopes in code, or infrastructure; `factory/deploy.yaml` stays unchanged.
- Configuring the Tempo OAuth app's permissions (an external prerequisite, see Context).
- Plan approvals, recurring plans, generic resources/teams as assignees, and plan summaries or capacity reports.
- Changes to the existing worklog and Jira discovery tools.
- Any web UI (no design system, app sign-in or prototype).

## Decisions
- **Should deletion be included?** Yes: add `delete_plan` with explicit `confirm: true` like `delete_worklog`, alongside `get_plans`, `create_plan` and `update_plan`. *Reason:* the person wants deletion covered too.
- **What should plans be created against?** Jira issues and other Tempo plan item types such as projects: accept a Jira issue key for issues, or an explicit Tempo plan item id plus type. *Reason:* planning is not limited to issues.
- **How should assignees and reading be scoped?** Any assignee via `assigneeAccountId`; `get_plans` has an optional assignee filter and no required date range. *Reason:* the person wants cross-assignee access without a mandatory from/to.
- **Which models implement and review the change?** Proposal: keep the defaults, implementation opus and review opus. *Reason:* the change adds a new external Tempo Planner API surface where exact request/response field semantics matter, and deletion is included.

## Context
- repo: `src/server.ts` — registers 7 tools with `registerTool` and `zod/v4` (`get_issues`, `get_users`, `create_worklog`, `update_worklog`, `delete_worklog`, `get_worklogs`, `summarize_worklogs`). Worklog tools resolve `issueKey` via `JiraClient.getIssueId`, call `TempoClient`, return `structuredContent` plus text, surface errors via `toolError()`, and `enrichIssueKeys()` adds Jira keys to Tempo results. `update_worklog` fetches, merges and PUTs; `delete_worklog` uses `confirm: z.literal(true)` with `destructiveHint: true, idempotentHint: true`.
- repo: `src/tempo-client.ts` — base `https://api.tempo.io/4`, bearer token, `request`/`requestWithoutBody` helpers, pagination via `metadata.next`. No plans code exists yet.
- repo: `src/jira-client.ts` — `getIssueId(issueKey)` and `getIssueKeys(issueIds)`.
- repo: `test/server.test.ts` — asserts the exact tool list in order; `test/tempo-client.test.ts` — client tests with mocked fetch; `test/docs.test.ts` — README must mention each tool.
- repo: `src/upstream-oauth.ts` — Tempo authorize URL is built without scopes; Tempo permissions are set on the Tempo OAuth app.
- spec: `factory/specs/tempo-mcp/spec.md` — requirements "Tempo worklog management" and "Worklog retrieval and summaries" set the conventions this change mirrors.
- doc: `README.md` — tool documentation.
- external prerequisite: the Tempo OAuth app must grant the Planner/Plans view and manage permission (exact permission name is an assumption to confirm in Tempo's settings); without it the plan tools return Tempo's authorization error.
- external API (Tempo Planner, working contract): `GET /plans` (filterable by date range and assignee), `POST /plans`, `GET /plans/{id}`, `PUT /plans/{id}`, `DELETE /plans/{id}`. Plan fields: `id`, `assignee` (accountId), `planItem` (`id` + `type`, e.g. `ISSUE`, `PROJECT`), `startDate`, `endDate`, `secondsPerDay`, `includeNonWorkingDays`, `description`, audit fields. **Assumptions to verify against Tempo's API docs during implementation:** the exact query parameter names for the list filters (e.g. `from`/`to`, `assigneeIds`/`accountIds`), the request body field names (e.g. `assigneeId` + `assigneeType: USER`, `planItemId` + `planItemType`, `plannedSecondsPerDay` vs `secondsPerDay`), whether `GET /plans` accepts no date range, and the delete success status code.

## Requirements
### tempo-mcp

#### ADDED Requirement: Tempo plan retrieval

The system SHALL provide a read-only `get_plans` tool that lists Tempo plans with an optional `from`/`to` date range (YYYY-MM-DD) and an optional `assigneeAccountId` filter, reads all Tempo result pages, and returns the plans with Jira issue keys added to issue plan items where available.

##### Scenario: Plans without a date range

- **WHEN** a caller invokes `get_plans` with no arguments
- **THEN** the system requests Tempo plans without date filters, follows every `metadata.next` page, and returns all plans

##### Scenario: Filtered plans

- **WHEN** a caller invokes `get_plans` with `from`, `to` and `assigneeAccountId`
- **THEN** the filters are passed to Tempo and only the matching plans are returned, with issue plan items enriched with their Jira keys

#### ADDED Requirement: Tempo plan management

The system SHALL provide `create_plan`, `update_plan` and `delete_plan`. A plan SHALL be targeted either by a Jira issue key, which is resolved to the Jira issue id with plan item type `ISSUE`, or by an explicit Tempo plan item id plus plan item type, and the system SHALL reject requests that supply both or neither (for creation) or only half of the explicit pair. Creation SHALL require `assigneeAccountId`, `startDate`, `endDate` and `secondsPerDay`, and accept optional `includeNonWorkingDays` and `description`. Update SHALL preserve existing values for fields not supplied by the caller. Deletion SHALL require `confirm: true`. Tempo and Jira errors SHALL be returned as MCP tool errors.

##### Scenario: Create a plan for a Jira issue

- **WHEN** a caller supplies an issue key, assignee account id, start and end dates and seconds per day to `create_plan`
- **THEN** the system resolves the Jira issue id, creates the Tempo plan with plan item type `ISSUE`, and returns the created plan with its id

##### Scenario: Create a plan for a non-issue plan item

- **WHEN** a caller supplies `planItemId` and `planItemType` `PROJECT` instead of an issue key
- **THEN** the system creates the Tempo plan for that plan item without a Jira lookup

##### Scenario: Conflicting targeting

- **WHEN** a caller supplies both an issue key and a plan item id, or a plan item id without a type
- **THEN** the request is rejected and no Tempo request is made

##### Scenario: Update selected plan fields

- **WHEN** a caller invokes `update_plan` with a plan id and fewer than all fields
- **THEN** the current plan is read from Tempo and its other values are preserved in the update

##### Scenario: Delete without confirmation

- **WHEN** `delete_plan` is called without the literal `confirm: true`
- **THEN** the request is rejected and no Tempo deletion is made

##### Scenario: Tempo error

- **WHEN** Tempo responds with an error to a plan request
- **THEN** the tool returns a result with `isError: true` and the error message

## Acceptance criteria
- AC-1: `tools/list` advertises the existing seven tools followed by `get_plans`, `create_plan`, `update_plan`, `delete_plan` in that order; `get_plans` is annotated read-only and idempotent, `create_plan` non-destructive and non-idempotent, `update_plan` destructive and idempotent, `delete_plan` destructive and idempotent like `delete_worklog`. *Verify:* unit test
- AC-2: `get_plans` works without a date range and with optional `from`/`to` and `assigneeAccountId` filters, follows `metadata.next` pagination, and enriches issue plan items with Jira keys. *Verify:* unit test
- AC-3: `create_plan` resolves an issue key to a Jira issue id with type `ISSUE`, supports an explicit non-issue plan item (e.g. `PROJECT`), and rejects ambiguous or incomplete targeting without calling Tempo. *Verify:* unit test
- AC-4: `update_plan` fetches the plan and PUTs it with untouched fields preserved and supplied fields changed, including retargeting by issue key or plan item. *Verify:* unit test
- AC-5: `delete_plan` rejects calls without `confirm: true` and, when confirmed, sends `DELETE /plans/{id}` and returns `{ planId, deleted: true }`. *Verify:* unit test
- AC-6: Tempo error responses from any plan tool surface as tool results with `isError: true`. *Verify:* unit test
- AC-7: README documents the four plan tools and the Tempo Planner permission prerequisite, and `test/docs.test.ts` passes. *Verify:* unit test
- AC-8: `npm run verify` passes. *Verify:* integration test

## Plan
- [ ] 1. Confirm the Tempo Planner API field and query names against Tempo's API documentation, then add plan types (`TempoPlan`, create/update input, list filters) and `TempoClient` methods `listPlans` (paginating via `metadata.next`), `getPlan`, `createPlan`, `updatePlan` (PUT) and `deletePlan` in `src/tempo-client.ts`, with tests in `test/tempo-client.test.ts` for request paths, bodies, query parameters, pagination and error handling (AC-2, AC-6)
- [ ] 2. Register `get_plans` in `src/server.ts` with optional `from`/`to`/`assigneeAccountId`, read-only/idempotent annotations, and Jira key enrichment of `ISSUE` plan items (generalise or add a helper next to `enrichIssueKeys()`); add tool tests (AC-1, AC-2, AC-6)
- [ ] 3. Register `create_plan` with the issue-key or `planItemId` + `planItemType` targeting, zod refinement rejecting conflicting or incomplete targeting, required assignee/dates/`secondsPerDay`, and optional `includeNonWorkingDays`/`description`; add tool tests (AC-1, AC-3, AC-6)
- [ ] 4. Register `update_plan` (plan id plus optional fields, same targeting rules, at-least-one-field refinement) that fetches the plan, merges and PUTs it, and `delete_plan` with `confirm: z.literal(true)` mirroring `delete_worklog`; add tool tests (AC-1, AC-4, AC-5, AC-6)
- [ ] 5. Update `test/server.test.ts` for the eleven tools in registration order, document the four plan tools and the Tempo Planner permission prerequisite in `README.md`, and run `npm run verify` (AC-1, AC-7, AC-8)

## Risk
- The Tempo Planner field and query names are a working contract, not verified in this repository; wrong names would make the tools fail against real Tempo while mocked tests pass. Mitigated by step 1 checking the API docs first.
- `update_plan` and `delete_plan` change data for any assignee; deletion is guarded by `confirm: true` and the update preserves untouched fields.
- The Tempo OAuth app may lack the Planner permission; the tools then return Tempo's authorization error until the app is configured.
- Tier 1 (floor): additive tools on an existing server, no infrastructure or auth changes.
