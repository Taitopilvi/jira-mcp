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
