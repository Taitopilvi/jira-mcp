# tempo-mcp

## Purpose
TBD

## Requirements

### Requirement: Stateless MCP endpoint and caller credentials
The system SHALL expose a stateless MCP Streamable HTTP endpoint at `/mcp`, return JSON responses, and require `X-Tempo-Token`, `X-Jira-Email`, and `X-Jira-Token` on every MCP request. It SHALL use the caller’s Tempo token as a bearer token and Jira email/token as basic credentials for that request only, and SHALL NOT persist those credentials. Jira requests SHALL use the server-configured Jira base URL.

#### Scenario: MCP tool discovery
- **WHEN** an MCP client sends a valid `tools/list` request with all three credential headers
- **THEN** the response lists `get_issues`, `get_users`, `create_worklog`, `update_worklog`, `delete_worklog`, `get_worklogs`, and `summarize_worklogs`.

#### Scenario: Missing caller credentials
- **WHEN** a request to `/mcp` omits any one of the three credential headers
- **THEN** the system returns HTTP 401 without calling Jira or Tempo.

#### Scenario: Caller credentials are forwarded
- **WHEN** a tool calls Jira or Tempo during a request
- **THEN** the upstream request uses that caller’s credentials and no credentials are stored or reused across requests.

### Requirement: Jira discovery tools
The system SHALL provide the `get_issues` and `get_users` tools. `get_issues` SHALL search by issue key or summary, accept optional project filtering and a bounded result limit, and return deduplicated issue ID/key/summary mappings. `get_users` SHALL return bounded display-name, email, and Atlassian account-ID mappings, optionally filtered by a query.

#### Scenario: Issue search
- **WHEN** a caller invokes `get_issues` with a query and optional project key
- **THEN** Jira issue picker results are deduplicated and returned up to the requested limit.

#### Scenario: User search
- **WHEN** a caller invokes `get_users` with a partial name, email, or account ID
- **THEN** only matching Jira users are returned with their account IDs, within the requested limit.

### Requirement: Tempo worklog management
The system SHALL provide `create_worklog`, `update_worklog`, and `delete_worklog`. Creation SHALL resolve the supplied Jira issue key before creating the Tempo worklog. Update SHALL preserve existing values for fields not supplied by the caller. Deletion SHALL require `confirm: true`.

#### Scenario: Create a worklog
- **WHEN** a caller supplies a valid Jira issue key, author account ID, time, and start date to `create_worklog`
- **THEN** the system resolves the Jira issue ID, creates the Tempo worklog, and returns its Tempo worklog ID.

#### Scenario: Update selected fields
- **WHEN** a caller updates fewer than all fields of an existing worklog
- **THEN** the remaining fields are read from Tempo and preserved in the update.

#### Scenario: Delete without confirmation
- **WHEN** `delete_worklog` is called without the literal `confirm: true`
- **THEN** the request is rejected and no Tempo deletion is made.

### Requirement: Worklog retrieval and summaries
The system SHALL provide `get_worklogs` and `summarize_worklogs` for a date range and the existing author, project, and issue filters. Retrieved worklogs SHALL include available Jira issue-key enrichment, descriptions, authors, time, billable time, and attributes. Summaries SHALL total worklogs by issue, author, or day, including total and billable hours.

#### Scenario: Filtered worklog retrieval
- **WHEN** a caller requests worklogs with `from`, `to`, and supported filters
- **THEN** all matching Tempo pages are read and the filtered, issue-key-enriched worklogs are returned.

#### Scenario: Grouped summary
- **WHEN** a caller requests a summary grouped by issue, author, or day
- **THEN** the response contains overall totals and groups sorted by seconds descending with rounded hour totals.
