---
id: CHG-6
title: Add tools to get and list Jira projects
project: prj_3d7a81bd
status: Implementing
revision: 23
tier_floor: 1
capabilities: []
requested_by: b00c692c-8051-7061-a3fd-47f37e5c81e4
models:
  implementation: opus
  review: opus
---

## Intent
People using the Jira MCP server with an MCP client get Tempo plans whose `PROJECT` plan items carry only a numeric Jira project id, so they cannot tell which project a plan is for. They also have no way to find a project's id when creating a project plan with `planItemId` + `planItemType: PROJECT`. This change adds two read-only Jira tools, `get_project` (one project by id or key) and `get_projects` (projects visible to the signed-in user), and makes the plan tools show the project key and name next to the id of `PROJECT` plan items.

## Scope
- New `get_project` MCP tool: fetch one Jira project by id or key (`projectIdOrKey`) through the signed-in user's Atlassian access, and return a compact project record.
- New `get_projects` MCP tool: list the Jira projects visible to the user, with a bounded `limit` and no text filter; the server follows Jira's pages until the limit is reached or there are no more.
- New `JiraClient` methods for both, using Jira Cloud REST v3 (`GET /rest/api/3/project/{projectIdOrKey}` and `GET /rest/api/3/project/search`).
- A clear tool error when the project does not exist or is not visible to the user.
- `get_plans`, `create_plan` and `update_plan` (all three return plan objects) add the project `key` and `name` to `PROJECT` plan items, looking up each distinct project id once per call; a failed lookup leaves the plan item with its id only.
- Unit tests for the client methods, tool tests for both new tools and for the plan enrichment; the tool-discovery test lists the two new tools.
- README lists the two new tools, describes the plan enrichment, and the tool count goes from eleven to thirteen.

## Out of scope
- Searching or filtering projects by text in `get_projects`.
- A caller-supplied `startAt` offset for `get_projects`.
- Creating, updating, archiving or deleting Jira projects.
- Project components, versions, roles, permissions or issue types.
- Enriching plan items of types other than `ISSUE` (already keyed) and `PROJECT`.
- New OAuth scopes: the existing `read:jira-work` scope already covers reading projects.
- Deployment or infrastructure changes; `factory/deploy.yaml` stays as it is.

## Decisions
- **Should `get_project` accept a project key as well as an id?** Yes: one `projectIdOrKey` input that takes a numeric id (e.g. `10001`) or a key (e.g. `APP`), passed to Jira's `/project/{projectIdOrKey}`. *Reason:* confirmed by the person; Jira's endpoint accepts both.
- **Which project fields are returned?** `id`, `key`, `name`, `projectTypeKey` and `lead` (`accountId`, `displayName`), the same for both tools. *Reason:* confirmed by the person; enough to identify a project and its owner without Jira's full payload.
- **Does `get_projects` support search?** No: it lists all visible projects with paging only and has no `query` input. *Reason:* the person's answer.
- **How does `get_projects` page?** The caller passes only `limit` (1–100, default 50); the server reads `/rest/api/3/project/search` pages from `startAt` 0 until it has `limit` projects or Jira reports `isLast`. No caller `startAt` offset. *Reason:* keeps it simple and matches `get_issues` and `get_users`, which take only a `limit`.
- **Should Tempo plan output show the project name?** Yes: `get_plans`, `create_plan` and `update_plan` add `key` and `name` to `PROJECT` plan items, resolved with `JiraClient.getProject`, each distinct project id looked up once per call. *Reason:* the person's answer; a bare project id is not meaningful to people.
- **What if a project lookup for a plan fails?** The plan is still returned with its project id and without `key`/`name`, and the tool does not fail. *Reason:* confirmed by the person; the enrichment is a convenience and should not hide the plan data, as with the issue-key enrichment.
- **What happens when `get_project` does not find a project?** The tool returns an MCP tool error: "Jira project <idOrKey> was not found or is not visible to your Jira account". *Reason:* stated in the brief; matches the `getIssueId` message style.

## Context
- repo: `src/server.ts`: registers every tool with `server.registerTool` (zod v4 input schema, `readOnlyHint`/`idempotentHint`/`openWorldHint` annotations, JSON text plus `structuredContent`, errors through `toolError`). `get_issues` and `get_users` are the patterns for the new read-only Jira tools (both take only `limit`, no offset). `get_plans`, `create_plan` and `update_plan` all pass their plans through `enrichPlanIssueKeys`, which adds Jira keys to `ISSUE` plan items; the project enrichment goes next to it.
- repo: `src/jira-client.ts`: `JiraClient` calls Jira through `requireConfig()` (base URL `https://api.atlassian.com/ex/jira/{cloudId}` and the user's bearer token), with a 20 s timeout and `Jira API returned <status>: <detail>` errors; `getIssueId` shows the "was not found or is not visible to your Jira account" message style; `getIssueKeys` is the bulk lookup used by the issue enrichment.
- repo: `src/tempo-client.ts`: `TempoPlan.planItem` (`self`, `id`, `type`, `key`); gains an optional `name`.
- repo: `test/jira-client.test.ts`: `JiraClient` unit tests with a mocked `fetch`.
- repo: `test/plan-tools.test.ts`: `mockFetch`/`callTool` helpers and the plan tool tests.
- repo: `test/server.test.ts`: asserts the exact ordered `tools/list` names and annotations.
- repo: `test/docs.test.ts`: asserts README tool names and the text "exposes eleven tools".
- repo: `README.md`: tool list at the top.
- spec: `factory/specs/tempo-mcp/spec.md`: "Jira discovery tools", "Tempo plan retrieval" and "Tempo plan management".
- doc: Jira Cloud REST v3: `GET /rest/api/3/project/{projectIdOrKey}` (id or key; 404 when missing or not visible) and `GET /rest/api/3/project/search` (`startAt`, `maxResults` up to 100, `isLast`, `expand=lead`).

## Requirements
### tempo-mcp

#### ADDED Requirement: Jira project lookup

The system SHALL provide read-only `get_project` and `get_projects` tools that call Jira with the signed-in user's Atlassian access. `get_project` SHALL accept one `projectIdOrKey` (a numeric Jira project id or a project key) and return that project's `id`, `key`, `name`, `projectTypeKey` and `lead` (`accountId`, `displayName`) when available. `get_projects` SHALL accept only a `limit` from 1 to 100 (default 50), read Jira project search pages from the first page until the limit is reached or there are no more pages, and return at most `limit` projects with the same fields and the project count. When Jira reports that the project does not exist or is not visible to the user, `get_project` SHALL return an MCP tool error saying that the project was not found or is not visible to the user's Jira account. Other Jira errors SHALL be returned as MCP tool errors.

##### Scenario: Project by id

- **WHEN** a caller invokes `get_project` with the numeric id of a Jira project, such as the `planItem.id` of a `PROJECT` plan returned by `get_plans`
- **THEN** the tool returns that project's id, key, name, project type and lead

##### Scenario: Project by key

- **WHEN** a caller invokes `get_project` with a project key such as `APP`
- **THEN** the tool returns the same project record as for its id

##### Scenario: Unknown project

- **WHEN** Jira answers 404 for the requested project
- **THEN** the tool returns a result with `isError: true` and a message that the project was not found or is not visible to the user's Jira account

##### Scenario: List projects

- **WHEN** a caller invokes `get_projects` with no arguments
- **THEN** the tool returns up to 50 projects visible to the user, reading further Jira pages as needed, with the project count

##### Scenario: Limited project list

- **WHEN** a caller invokes `get_projects` with `limit` 10 and more than 10 projects are visible
- **THEN** exactly 10 projects are returned and no further Jira pages are read

#### MODIFIED Requirement: Tempo plan retrieval

The system SHALL provide a read-only `get_plans` tool that lists Tempo plans with an optional `from`/`to` date range (YYYY-MM-DD) and an optional `assigneeAccountId` filter, reads all Tempo result pages, and returns the plans with Jira issue keys added to issue plan items where available. The plans returned by `get_plans`, `create_plan` and `update_plan` SHALL have the Jira project `key` and `name` added to `PROJECT` plan items, looking up each distinct project id at most once per call. When a project lookup fails, the system SHALL still return the plan with its project id and without the project key and name.

##### Scenario: Plans without a date range

- **WHEN** a caller invokes `get_plans` with no arguments
- **THEN** the system requests Tempo plans without date filters, follows every `metadata.next` page, and returns all plans

##### Scenario: Filtered plans

- **WHEN** a caller invokes `get_plans` with `from`, `to` and `assigneeAccountId`
- **THEN** the filters are passed to Tempo and only the matching plans are returned, with issue plan items enriched with their Jira keys

##### Scenario: Project plans show the project

- **WHEN** `get_plans` returns several plans whose plan items are of type `PROJECT`, two of them for the same project id
- **THEN** each such plan item has the project's `key` and `name` next to its `id`, and Jira is asked for that project only once

##### Scenario: Created or updated project plan

- **WHEN** `create_plan` or `update_plan` returns a plan whose plan item is of type `PROJECT`
- **THEN** the returned plan item has the project's `key` and `name`

##### Scenario: Project lookup fails

- **WHEN** Jira answers 404 or another error for the project of a `PROJECT` plan item
- **THEN** the plan is still returned with its plan item id and without `key` and `name`, and the tool result is not an error

## Acceptance criteria
- AC-1: `JiraClient.getProject(idOrKey)` calls `GET {baseUrl}/rest/api/3/project/{idOrKey}` (URL-encoded, bearer token of the user) and maps the response to `{ id, key, name, projectTypeKey, lead? }`; a 404 throws "Jira project <idOrKey> was not found or is not visible to your Jira account", other failures throw the existing `Jira API returned <status>` error. *Verify:* unit test
- AC-2: `JiraClient.getProjects(limit)` calls `GET {baseUrl}/rest/api/3/project/search` with `startAt` (from 0), `maxResults` and `expand=lead` and no `query`, follows pages until `limit` projects are collected or `isLast` is true, and returns at most `limit` mapped projects. *Verify:* unit test
- AC-3: The `get_project` tool takes `projectIdOrKey` (numeric id or project key), returns the project as JSON text and `structuredContent`, and returns `isError: true` with the not-found message for an unknown project. *Verify:* integration test
- AC-4: The `get_projects` tool takes only an optional `limit` (1–100, default 50), rejects a limit outside that range, and returns `{ projectCount, projects }`. *Verify:* integration test
- AC-5: `tools/list` returns the existing eleven tools in their current order followed by `get_project` and `get_projects`, both annotated `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: true`. *Verify:* integration test
- AC-6: `get_plans` adds `key` and `name` to every `PROJECT` plan item, calling Jira once per distinct project id; `ISSUE` plan item enrichment is unchanged. *Verify:* integration test
- AC-7: `create_plan` and `update_plan` return `PROJECT` plan items with the project `key` and `name`. *Verify:* integration test
- AC-8: When the project lookup for a `PROJECT` plan item fails (404 or other Jira error), `get_plans` still returns the plan with its id and without `key`/`name`, and the result is not `isError`. *Verify:* integration test
- AC-9: README lists `get_project` and `get_projects`, says that plan tools show the key and name of `PROJECT` plan items, and says the server "exposes thirteen tools"; `test/docs.test.ts` checks this. *Verify:* unit test
- AC-10: `npm run verify` and `npm run build` pass. *Verify:* manual check

## Plan
- [x] 1. In `src/jira-client.ts`, add an exported `JiraProject` type (`id`, `key`, `name`, `projectTypeKey`, optional `lead: { accountId, displayName }`) and `getProject(idOrKey)` and `getProjects(limit = 50)` methods using `requireConfig`, the existing headers and 20 s timeout, mapping Jira's payload to `JiraProject`; 404 on `getProject` throws the not-found message, and `getProjects` pages `/project/search` with `startAt`/`maxResults`/`expand=lead` until the limit or `isLast`. Add tests in `test/jira-client.test.ts` for id, key, 404, other errors, request parameters (no `query`), paging across two pages and the limit (AC-1, AC-2)
- [ ] 2. In `src/server.ts`, register `get_project` (input `projectIdOrKey`: string matching a numeric id or a project key `^[A-Za-z][A-Za-z0-9_]*$`) and `get_projects` (only `limit` 1–100 default 50, result `{ projectCount, projects }`) after `delete_plan`, following the `get_issues`/`get_users` pattern with read-only annotations and `toolError`. Add `test/project-tools.test.ts` calling both tools over the MCP handler with a mocked Jira (reuse the `mockFetch`/`callTool` approach from `test/plan-tools.test.ts`), and extend `test/server.test.ts` with the two new names and annotations (AC-3, AC-4, AC-5)
- [ ] 3. Add an optional `name` to `TempoPlan.planItem` in `src/tempo-client.ts`. In `src/server.ts`, extend the plan enrichment used by `get_plans`, `create_plan` and `update_plan` (next to `enrichPlanIssueKeys`) to collect the distinct ids of `PROJECT` plan items, look each up once with `jira.getProject` (in parallel, each lookup's failure caught so it leaves that item unchanged), and add `key` and `name`. Add tests in `test/plan-tools.test.ts` for `get_plans` with two plans on the same project (one Jira call), a failed lookup (plan returned without key/name, no `isError`), and `create_plan`/`update_plan` with a `PROJECT` plan item (AC-6, AC-7, AC-8)
- [ ] 4. Update `README.md`: add both tools to the tool list, say that the plan tools show the key and name of `PROJECT` plan items and that `get_project` looks up a project by id or key, and change "exposes eleven tools" to "exposes thirteen tools"; update `test/docs.test.ts` accordingly. Run `npm run verify` and `npm run build` (AC-9, AC-10)

## Risk
Low (tier 1). Two new read-only tools and a read-only enrichment of plan results, all calling Jira with the user's own token and existing scope; no writes to Jira, no auth, storage or infrastructure changes. The change now touches the existing plan tools: a failing project lookup could break `get_plans`, `create_plan` or `update_plan` results, which the Plan avoids by catching lookup failures per project (AC-8) and keeping the issue-key enrichment unchanged. Plans on many distinct projects add one Jira request per project per call. Other risks: Jira project search returning a different shape than assumed (covered by mapping tests and optional fields), and existing tests that pin the tool list and README tool count, which the Plan updates.
