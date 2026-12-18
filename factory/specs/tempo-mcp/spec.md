# tempo-mcp

## Purpose
TBD

## Requirements

### Requirement: Stateless MCP endpoint and caller credentials
The system SHALL expose an MCP Streamable HTTP endpoint at `/mcp` that returns JSON responses and requires an OAuth bearer access token issued by this server for the resource `https://jira-mcp.taitopilvi.app/mcp`. Requests without a valid token SHALL receive HTTP 401 with a `WWW-Authenticate` challenge that names the protected-resource metadata URL, and SHALL NOT call Jira or Tempo. For a valid token, the system SHALL call Tempo with the signed-in user's Tempo OAuth access token and Jira through `https://api.atlassian.com/ex/jira/{cloudId}` with the user's Atlassian OAuth access token, where the cloud ID belongs to the server-configured Jira site. The system SHALL NOT accept `X-Tempo-Token`, `X-Jira-Email` or `X-Jira-Token` credentials.

#### Scenario: MCP tool discovery
- **WHEN** a signed-in MCP client sends a valid `tools/list` request
- **THEN** the response lists `get_issues`, `get_users`, `create_worklog`, `update_worklog`, `delete_worklog`, `get_worklogs`, and `summarize_worklogs`.

#### Scenario: Missing or invalid token
- **WHEN** a request to `/mcp` has no bearer token, an unknown or expired token, or only the former credential headers
- **THEN** the system returns HTTP 401 with a `resource_metadata` challenge without calling Jira or Tempo.

#### Scenario: User's own upstream access
- **WHEN** a tool calls Jira or Tempo during a request
- **THEN** the upstream request carries that user's own OAuth access token, so the call has exactly that user's permissions.

### Requirement: Jira discovery tools
The system SHALL provide the `get_issues` and `get_users` tools. `get_issues` SHALL search by issue key or summary, accept optional project filtering and a bounded result limit, and return deduplicated issue ID/key/summary mappings. `get_users` SHALL return bounded display-name, email, and Atlassian account-ID mappings, optionally filtered by a query.

#### Scenario: Issue search
- **WHEN** a caller invokes `get_issues` with a query and optional project key
- **THEN** Jira issue picker results are deduplicated and returned up to the requested limit.

#### Scenario: User search
- **WHEN** a caller invokes `get_users` with a partial name, email, or account ID
- **THEN** only matching Jira users are returned with their account IDs, within the requested limit.

### Requirement: Tempo worklog management
The system SHALL provide `create_worklog`, `update_worklog`, and `delete_worklog`. Creation SHALL resolve the supplied Jira issue key before creating the Tempo worklog. Update SHALL preserve existing values for fields not supplied by the caller. Deletion SHALL require `confirm: true`. A worklog's start is its `startDate` and `startTime` (00:00:00 when there is no start time), read as UTC. The edit window is the 14 days (14 × 24 hours) before the current time. `update_worklog` and `delete_worklog` SHALL change only worklogs whose start is within the edit window. `update_worklog` SHALL NOT move a worklog's start outside the edit window. When these tools refuse, they SHALL make no change in Tempo and SHALL return a tool error that names the worklog ID, its start date, the 14-day limit and the earliest allowed start date. `create_worklog` SHALL NOT be limited by the edit window.

#### Scenario: Create a worklog
- **WHEN** a caller supplies a valid Jira issue key, author account ID, time, and start date to `create_worklog`
- **THEN** the system resolves the Jira issue ID, creates the Tempo worklog, and returns its Tempo worklog ID.

#### Scenario: Create an old worklog
- **WHEN** a caller invokes `create_worklog` with a start date more than 14 days ago
- **THEN** the worklog is created as before.

#### Scenario: Update selected fields
- **WHEN** a caller updates fewer than all fields of an existing worklog whose start is within the edit window
- **THEN** the remaining fields are read from Tempo and preserved in the update.

#### Scenario: Update an old worklog
- **WHEN** a caller invokes `update_worklog` for a worklog whose start is more than 14 days ago
- **THEN** the system returns a tool error saying the worklog is outside the 14-day edit window, and no Tempo update is made.

#### Scenario: Move a worklog outside the edit window
- **WHEN** a caller invokes `update_worklog` for a recent worklog with a `startDate` and `startTime` more than 14 days ago
- **THEN** the system returns a tool error saying the new start is outside the 14-day edit window, and no Tempo update is made.

#### Scenario: Delete a recent worklog
- **WHEN** `delete_worklog` is called with `confirm: true` for a worklog whose start is within the edit window
- **THEN** the system reads the worklog from Tempo, deletes it, and reports it as deleted.

#### Scenario: Delete an old worklog
- **WHEN** `delete_worklog` is called with `confirm: true` for a worklog whose start is more than 14 days ago
- **THEN** the system returns a tool error saying the worklog is outside the 14-day edit window, and no Tempo deletion is made.

#### Scenario: Delete without confirmation
- **WHEN** `delete_worklog` is called without the literal `confirm: true`
- **THEN** the request is rejected and no Tempo deletion is made.

#### Scenario: Edit window boundary
- **WHEN** a worklog's start is exactly 14 × 24 hours before the current time
- **THEN** `update_worklog` and `delete_worklog` treat it as within the edit window.

### Requirement: Worklog retrieval and summaries
The system SHALL provide `get_worklogs` and `summarize_worklogs` for a date range and the existing author, project, and issue filters. Retrieved worklogs SHALL include available Jira issue-key enrichment, descriptions, authors, time, billable time, and attributes. Summaries SHALL total worklogs by issue, author, or day, including total and billable hours.

#### Scenario: Filtered worklog retrieval
- **WHEN** a caller requests worklogs with `from`, `to`, and supported filters
- **THEN** all matching Tempo pages are read and the filtered, issue-key-enriched worklogs are returned.

#### Scenario: Grouped summary
- **WHEN** a caller requests a summary grouped by issue, author, or day
- **THEN** the response contains overall totals and groups sorted by seconds descending with rounded hour totals.

### Requirement: OAuth sign-in for MCP clients
The system SHALL act as an OAuth 2.1 authorization server for MCP clients. It SHALL publish RFC 9728 and RFC 8414 metadata; support dynamic registration of public clients with https, loopback-http or private-use redirect URIs; require S256 PKCE; and show its own consent page naming the client before redirecting the user to Atlassian (`read:jira-user read:jira-work offline_access`) and then to Tempo. It SHALL deny sign-in when the Atlassian consent does not include the configured Jira site. Authorization codes SHALL be single use and bound to client, redirect URI and PKCE verifier. Refresh tokens SHALL rotate. The system SHALL store its own tokens and codes only as hashes. Expiring upstream tokens SHALL be refreshed on use, and a refused upstream refresh SHALL require a new sign-in.

#### Scenario: First sign-in
- **WHEN** a user adds the MCP URL to a local client and the client receives a 401 from `/mcp`
- **THEN** the client discovers the authorization server, registers, opens the consent page, the user approves this server, Atlassian and Tempo, and the client receives a code it exchanges for access and refresh tokens.

#### Scenario: Consent from another site
- **WHEN** a consent approval or upstream callback arrives without the browser's flow cookie, or with a mismatched `state`
- **THEN** the sign-in is refused and no upstream token exchange is made.

#### Scenario: Wrong Jira site
- **WHEN** the user's Atlassian consent does not cover the configured Jira site
- **THEN** the client receives `access_denied` and no grant is stored.

#### Scenario: Token refresh
- **WHEN** a client presents a refresh token
- **THEN** it receives a new access and refresh token pair, and the old refresh token no longer works.

#### Scenario: Upstream access revoked
- **WHEN** Atlassian or Tempo refuses to refresh a user's upstream token
- **THEN** the user's grant is deleted and the next MCP request returns 401 so the client signs in again.

### Requirement: Tempo plan retrieval
The system SHALL provide a read-only `get_plans` tool that lists Tempo plans with an optional `from`/`to` date range (YYYY-MM-DD) and an optional `assigneeAccountId` filter, reads all Tempo result pages, and returns the plans with Jira issue keys added to issue plan items where available. The plans returned by `get_plans`, `create_plan` and `update_plan` SHALL have the Jira project `key` and `name` added to `PROJECT` plan items, looking up each distinct project id at most once per call. When a project lookup fails, the system SHALL still return the plan with its project id and without the project key and name.

#### Scenario: Plans without a date range
- **WHEN** a caller invokes `get_plans` with no arguments
- **THEN** the system requests Tempo plans without date filters, follows every `metadata.next` page, and returns all plans

#### Scenario: Filtered plans
- **WHEN** a caller invokes `get_plans` with `from`, `to` and `assigneeAccountId`
- **THEN** the filters are passed to Tempo and only the matching plans are returned, with issue plan items enriched with their Jira keys

#### Scenario: Project plans show the project
- **WHEN** `get_plans` returns several plans whose plan items are of type `PROJECT`, two of them for the same project id
- **THEN** each such plan item has the project's `key` and `name` next to its `id`, and Jira is asked for that project only once

#### Scenario: Created or updated project plan
- **WHEN** `create_plan` or `update_plan` returns a plan whose plan item is of type `PROJECT`
- **THEN** the returned plan item has the project's `key` and `name`

#### Scenario: Project lookup fails
- **WHEN** Jira answers 404 or another error for the project of a `PROJECT` plan item
- **THEN** the plan is still returned with its plan item id and without `key` and `name`, and the tool result is not an error

### Requirement: Tempo plan management
The system SHALL provide `create_plan`, `update_plan` and `delete_plan`. A plan SHALL be targeted either by a Jira issue key, which is resolved to the Jira issue id with plan item type `ISSUE`, or by an explicit Tempo plan item id plus plan item type, and the system SHALL reject requests that supply both or neither (for creation) or only half of the explicit pair. Creation SHALL require `assigneeAccountId`, `startDate`, `endDate` and `secondsPerDay`, and accept optional `includeNonWorkingDays`, `description` and `startTime` (`HH:MM`, 24-hour), and SHALL send a supplied `startTime` to Tempo. Update SHALL change only the fields supplied by the caller and SHALL preserve the plan's current values for all other fields, including `startTime`, `rule` and `recurrenceEndDate`. Update SHALL accept an optional `recurrenceEndDate` (YYYY-MM-DD). For a recurring plan (a `rule` other than `NEVER`), update SHALL always send a `recurrenceEndDate`: the caller's value if given; otherwise the new `endDate` if the caller changes `endDate`; otherwise the plan's current `recurrenceEndDate`; otherwise the plan's resulting `endDate`. The descriptions of `create_plan` and `update_plan` SHALL instruct the caller to check the assignee's existing plans for the same days with `get_plans` before creating or changing a plan, to keep the total planned time on any day at or below 7.5 hours, and to tell the user about overlapping plans. Deletion SHALL require `confirm: true`. Tempo and Jira errors SHALL be returned as MCP tool errors.

#### Scenario: Create a plan for a Jira issue
- **WHEN** a caller supplies an issue key, assignee account id, start and end dates and seconds per day to `create_plan`
- **THEN** the system resolves the Jira issue id, creates the Tempo plan with plan item type `ISSUE`, and returns the created plan with its id

#### Scenario: Create a plan with a start time
- **WHEN** a caller supplies `startTime` `09:30` to `create_plan`
- **THEN** the Tempo create request contains `startTime` `09:30`

#### Scenario: Invalid start time
- **WHEN** a caller supplies a `startTime` that is not a valid 24-hour `HH:MM` time, such as `9:30` or `24:00`
- **THEN** the request is rejected and no Tempo request is made

#### Scenario: Create a plan for a non-issue plan item
- **WHEN** a caller supplies `planItemId` and `planItemType` `PROJECT` instead of an issue key
- **THEN** the system creates the Tempo plan for that plan item without a Jira lookup

#### Scenario: Conflicting targeting
- **WHEN** a caller supplies both an issue key and a plan item id, or a plan item id without a type
- **THEN** the request is rejected and no Tempo request is made

#### Scenario: Update selected plan fields
- **WHEN** a caller invokes `update_plan` with a plan id and fewer than all fields
- **THEN** the current plan is read from Tempo and its other values, including `startTime`, `rule` and `recurrenceEndDate`, are preserved in the update

#### Scenario: Update the recurrence end date
- **WHEN** a caller invokes `update_plan` with `recurrenceEndDate`
- **THEN** the Tempo update request contains that `recurrenceEndDate`

#### Scenario: Shorten a recurring plan by its end date
- **WHEN** a caller changes only `endDate` of a plan whose `rule` is not `NEVER`
- **THEN** the Tempo update request contains `recurrenceEndDate` equal to the new `endDate`

#### Scenario: Recurring plan without a recurrence end date
- **WHEN** a caller updates a plan whose `rule` is not `NEVER`, the plan read from Tempo has no `recurrenceEndDate`, and the caller supplies neither `recurrenceEndDate` nor `endDate`
- **THEN** the Tempo update request contains `recurrenceEndDate` equal to the plan's `endDate`

#### Scenario: Daily load guidance
- **WHEN** a caller lists the server's tools
- **THEN** the descriptions of `create_plan` and `update_plan` tell the caller to check the assignee's existing plans for the same days with `get_plans`, to keep the planned time on any day at or below 7.5 hours, and to tell the user about overlaps

#### Scenario: Delete without confirmation
- **WHEN** `delete_plan` is called without the literal `confirm: true`
- **THEN** the request is rejected and no Tempo deletion is made

#### Scenario: Tempo error
- **WHEN** Tempo responds with an error to a plan request
- **THEN** the tool returns a result with `isError: true` and the error message

### Requirement: Jira project lookup
The system SHALL provide read-only `get_project` and `get_projects` tools that call Jira with the signed-in user's Atlassian access. `get_project` SHALL accept one `projectIdOrKey` (a numeric Jira project id or a project key) and return that project's `id`, `key`, `name`, `projectTypeKey` and `lead` (`accountId`, `displayName`) when available. `get_projects` SHALL accept only a `limit` from 1 to 100 (default 50), read Jira project search pages from the first page until the limit is reached or there are no more pages, and return at most `limit` projects with the same fields and the project count. When Jira reports that the project does not exist or is not visible to the user, `get_project` SHALL return an MCP tool error saying that the project was not found or is not visible to the user's Jira account. Other Jira errors SHALL be returned as MCP tool errors.

#### Scenario: Project by id
- **WHEN** a caller invokes `get_project` with the numeric id of a Jira project, such as the `planItem.id` of a `PROJECT` plan returned by `get_plans`
- **THEN** the tool returns that project's id, key, name, project type and lead

#### Scenario: Project by key
- **WHEN** a caller invokes `get_project` with a project key such as `APP`
- **THEN** the tool returns the same project record as for its id

#### Scenario: Unknown project
- **WHEN** Jira answers 404 for the requested project
- **THEN** the tool returns a result with `isError: true` and a message that the project was not found or is not visible to the user's Jira account

#### Scenario: List projects
- **WHEN** a caller invokes `get_projects` with no arguments
- **THEN** the tool returns up to 50 projects visible to the user, reading further Jira pages as needed, with the project count

#### Scenario: Limited project list
- **WHEN** a caller invokes `get_projects` with `limit` 10 and more than 10 projects are visible
- **THEN** exactly 10 projects are returned and no further Jira pages are read

### Requirement: Worklog guidance instructions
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

#### Scenario: Client connects with the default text
- **WHEN** `WORKLOG_INSTRUCTIONS` is unset or empty and an MCP client sends a valid `initialize` request to `/mcp`
- **THEN** the response's `result.instructions` is the built-in Finnish default. It includes the issue keys TAIT-205, TAIT-227, TAIT-167, TAIT-98, TAIT-214, TAIT-218, TAIT-148, TAIT-138, TAIT-194, DOIT-238, DOIT-40, TAIT-163 and TAIT-105, the projects Lähtölaukaisu and Opiskelu, the guidance to find the vacation season's "Lomat <vuosi>" issue with TAIT-269 as an example, the 187,5 h (5 viikkoa) warning, and the saldovapaa guidance.

#### Scenario: Instructions overridden by configuration
- **WHEN** `WORKLOG_INSTRUCTIONS` holds a multi-line Finnish text, given with real newlines or with literal `\n` sequences, and a client sends `initialize`
- **THEN** `result.instructions` is that text with its newlines and Finnish characters (such as ä and ö) intact, and the built-in default is not sent.

#### Scenario: Leave in April–December
- **WHEN** a client follows the default instructions to log annual leave taken on 1.4.2026 or 31.12.2026
- **THEN** the instructions direct it to the "Lomat 2026" issue.

#### Scenario: Leave in January–March
- **WHEN** a client follows the default instructions to log annual leave taken on 15.1.2027 or on any day 1.3.–31.3.2027
- **THEN** the instructions direct it to the "Lomat 2026" issue, not "Lomat 2027".

#### Scenario: New season starts on 1 April
- **WHEN** a client follows the default instructions to log annual leave taken on 1.4.2027
- **THEN** the instructions direct it to the "Lomat 2027" issue.

#### Scenario: Season follows the leave day
- **WHEN** a client follows the default instructions to log, in April 2027, leave taken on 31.3.2027
- **THEN** the instructions direct it to the "Lomat 2026" issue, because the leave day decides the season.

#### Scenario: Leave over 5 weeks in the season
- **WHEN** a client follows the default instructions to log 7,5 h of leave on "Lomat 2026" for a person who already has 187,5 h logged on that issue between 1.4.2026 and 31.3.2027
- **THEN** the instructions direct it to tell the person that the season's leave would exceed 187,5 h (5 weeks). When the person still wants it, the worklog is created with `create_worklog` as usual.

#### Scenario: Leave at or under 5 weeks in the season
- **WHEN** a client follows the default instructions to log leave so that the person's total on the season's issue, existing plus new, is at most 187,5 h
- **THEN** the instructions give no warning and the client logs the leave.

#### Scenario: Full-day saldovapaa
- **WHEN** a client follows the default instructions to record a full day of saldovapaa on a given day
- **THEN** the instructions direct it to create one Tempo plan with `create_plan` on TAIT-214 with `startDate` = `endDate` = that day and 7,5 h (`secondsPerDay` 27000), and not to create a worklog.

#### Scenario: Several consecutive full days of saldovapaa
- **WHEN** a client follows the default instructions to record full-day saldovapaa from a Thursday to the following Tuesday
- **THEN** the instructions direct it to create one Tempo plan with `create_plan` on TAIT-214 with `startDate` = the Thursday, `endDate` = the Tuesday, `secondsPerDay` 27000 and `includeNonWorkingDays` false, so that each working day gets 7,5 h and the weekend gets none, rather than one plan per day.

#### Scenario: Saldovapaa of a few hours
- **WHEN** a person tells the client they took a few hours of saldovapaa
- **THEN** the instructions tell the client that no entry is needed, because the hours are deducted from the flexitime balance automatically.

#### Scenario: Tools unchanged
- **WHEN** a client logs time with `create_worklog` to an issue that is not in the guidance, logs leave that takes a season's total over 187,5 h, or creates a plan on TAIT-214 with other hours
- **THEN** the worklog or plan is created as before. The instructions do not restrict the tools.

### Requirement: Public setup instructions page
The system SHALL answer `GET /` with HTTP 200 and a static HTML page (`text/html; charset=utf-8`) without credentials and without reading the OAuth table or secret. The page SHALL say what the server is, give the MCP URL `https://jira-mcp.taitopilvi.app/mcp`, describe the first-use browser sign-in (this server's consent page, then Atlassian, then Tempo), and give setup instructions for Claude Desktop, Claude Code, Cursor, VS Code with GitHub Copilot, ChatGPT and Windsurf. No instruction SHALL ask for a token, API key or custom header. The page SHALL be sent with the same content-security-policy and frame-blocking headers as the server's other HTML pages, and SHALL NOT load scripts or resources from other origins.

#### Scenario: Unauthenticated visitor opens the root URL
- **WHEN** a browser without credentials sends `GET https://jira-mcp.taitopilvi.app/`
- **THEN** the response is HTTP 200 HTML that names the MCP URL `https://jira-mcp.taitopilvi.app/mcp` and has a setup section for each of Claude Desktop, Claude Code, Cursor, VS Code (GitHub Copilot), ChatGPT and Windsurf

#### Scenario: Instructions need only the URL
- **WHEN** a person follows any of the page's setup instructions
- **THEN** they add only the MCP URL and sign in through the browser, and are never asked for a token, API key or header

#### Scenario: Page works without OAuth configuration
- **WHEN** `GET /` is handled and the OAuth secret or table is unavailable
- **THEN** the page is still returned with HTTP 200
