---
id: CHG-4
title: OAuth login for MCP clients
project: prj_3d7a81bd
status: Implementing
revision: 2
tier_floor: 1
capabilities: []
requested_by: b00c692c-8051-7061-a3fd-47f37e5c81e4
models:
  implementation: opus
  review: opus
---

## Intent
People use this MCP server from their own local MCP clients (Claude Code, Claude Desktop, VS Code, Cursor). Today each person must create a Tempo API token and an Atlassian API token and paste them, with their email, into `X-Tempo-Token`, `X-Jira-Email` and `X-Jira-Token` headers in their client configuration. The maintainer asked to replace this with OAuth login: a user adds only the URL `https://jira-mcp.taitopilvi.app/mcp`, their client opens a browser, they approve Atlassian and Tempo access once, and the client refreshes tokens from then on.

Local MCP clients implement the MCP authorization spec (OAuth 2.1 with PKCE, discovery through RFC 9728 protected-resource metadata and RFC 8414 authorization-server metadata, and dynamic client registration). Neither Atlassian nor Tempo supports dynamic client registration, and every MCP request needs both a Jira and a Tempo token. The server therefore becomes its own OAuth authorization server that brokers consent to one registered Atlassian OAuth 2.0 (3LO) app and one Tempo OAuth app, stores each user's upstream tokens, and issues its own opaque tokens to MCP clients.

The maintainer chose OAuth only: the credential headers are removed, with no fallback. No one uses the service yet, so there are no existing client configurations to migrate.

## Scope
- Serve OAuth discovery: `/.well-known/oauth-protected-resource/mcp` (and the root fallback `/.well-known/oauth-protected-resource`) and `/.well-known/oauth-authorization-server`. `/mcp` without a valid bearer token answers 401 with `WWW-Authenticate: Bearer … resource_metadata="…"`.
- Dynamic client registration at `POST /register` for public clients only (`token_endpoint_auth_method: none`), accepting https, loopback-http and private-use-scheme redirect URIs without fragments.
- `GET /authorize` validates the client, redirect URI (exact match; loopback any port per RFC 8252), S256 PKCE and the `resource` indicator, then shows this server's consent page naming the client and where its sign-in returns. Approval (`POST /authorize`) continues to Atlassian (`read:jira-user read:jira-work offline_access`), then Tempo, then back to the client with a single-use code, `state` and `iss`.
- `POST /token` handles `authorization_code` (PKCE, client and redirect URI bound, single use) and `refresh_token` (rotating, single use). Access tokens last 1 hour; refresh tokens and upstream grants slide out to 90 days idle.
- Each MCP request resolves the bearer token to the user's grant, refreshes expiring Atlassian (rotating) or Tempo tokens with optimistic versioning, and calls Tempo with the user's Tempo token and Jira through `https://api.atlassian.com/ex/jira/{cloudId}` with the user's Atlassian token. The cloud ID must be the configured site `https://taitopilvi.atlassian.net`, taken from Atlassian's accessible resources. A refused upstream refresh deletes the grant and answers 401 so the client signs in again.
- Infrastructure: an on-demand, encrypted DynamoDB table with a `ttl` attribute; an imported (not created) Secrets Manager secret `jira-mcp/oauth` with read granted to the function; new HTTP API routes; CORS allowing `authorization` and exposing `www-authenticate`; a stack output listing the two OAuth callback URLs.
- Update the README, tests and the `tempo-mcp` and `service-deployment` specs.

## Out of scope
- Keeping the `X-Tempo-Token`, `X-Jira-Email` and `X-Jira-Token` headers as a fallback (explicitly rejected by the maintainer).
- Client ID Metadata Documents, token revocation and introspection endpoints, OpenID Connect, and scopes on this server's own tokens. Clients without dynamic registration can be added later.
- Remembering consent across sign-ins; the consent page is shown on every sign-in.
- Supporting more than the one configured Jira site.
- Creating the Atlassian and Tempo OAuth apps or the secret value. These are external release prerequisites (Rollout).
- Changes to the seven MCP tools' behaviour, the domain, DNS, the certificate or the Factory build and deploy contract.

## Decisions
- **Header credentials or OAuth?** OAuth only; the header path is removed. *Reason:* maintainer decision; it removes the need for users to create and paste long-lived personal tokens. The maintainer confirmed no one uses the service yet, so removing the headers breaks no one.
- **Which clients?** Users' local MCP clients. *Reason:* maintainer statement. These use dynamic client registration and loopback or private-use redirect URIs, which the registration and redirect rules follow.
- **Why is this server an authorization server rather than pointing clients at Atlassian?** Atlassian and Tempo offer no dynamic registration, and one MCP request needs tokens from both. *Reason:* the MCP authorization flow allows one authorization server per resource.
- **How is the confused-deputy risk handled?** Because the upstream apps use one static client ID, any registered client could otherwise reuse a user's earlier upstream consent. This server shows its own consent page naming the requesting client before every upstream redirect. The page cannot be framed, and approval must come from the same browser, through a `__Host-` HttpOnly SameSite=Lax flow cookie that matches the form. *Reason:* the MCP security best practices require per-client consent for proxies with static upstream client IDs.
- **How are callbacks bound to the browser?** By the flow cookie. Atlassian must also echo `state`. For Tempo, `state` is checked when echoed but not required. *Reason:* it is unconfirmed whether Tempo's authorize page returns `state`.
- **What is stored, and how?** Client registrations, in-progress flows, single-use codes, this server's access and refresh tokens (stored only as SHA-256 hashes) and users' upstream tokens, all in one DynamoDB table with per-item TTL. The table uses AWS-managed encryption at rest and is destroyed with the stack. *Reason:* losing it only signs users out. Hashing means a table read yields no usable MCP tokens.
- **Where do the app credentials live?** In an existing Secrets Manager secret `jira-mcp/oauth`, imported by name and read at runtime: `{"atlassianClientId","atlassianClientSecret","tempoClientId","tempoClientSecret"}`. *Reason:* Factory's offline synthesis and the "no secrets in config or template" invariant. Health and discovery never load it.
- **Which Tempo OAuth endpoints?** Authorize `https://taitopilvi.atlassian.net/plugins/servlet/ac/io.tempo.jira/oauth-authorize/`, token `https://api.tempo.io/oauth/token/` (form-encoded), both set in `infra/config.ts`. *Reason:* these are the publicly referenced Tempo Cloud endpoints. Tempo's current documentation could not be retrieved, and a Forge-installed Tempo may use `…/apps/full-page/<installationId>/oauth-authorize/`, so AC-8 confirms them before release.
- **Which models?** `implementation: opus`, `review: opus`. *Reason:* this is security-sensitive authentication on a production endpoint.

## Context
- repo: `src/app.ts` routes `/health`, `/mcp` (bearer gate, upstream session, MCP handler) and everything else to the OAuth server. It maps API Gateway v2 `cookies` both ways.
- repo: `src/oauth-server.ts` holds the authorization server, consent page, token endpoint, verifier and upstream-session refresh.
- repo: `src/upstream-oauth.ts` covers the Atlassian and Tempo authorize URLs, code exchange, refresh and the accessible-resources site check.
- repo: `src/oauth-store.ts` is the DynamoDB key/value store with TTL, conditional version writes and atomic take.
- repo: `src/jira-client.ts` now uses `Bearer` tokens against the configured API base instead of Basic email and token.
- SDK: `@modelcontextprotocol/server` 2.4 `requireBearerAuth`, `oauthMetadataResponse`, `buildOAuthProtectedResourceMetadata` and `bearerAuthChallengeResponse` are used rather than hand-written equivalents.
- Atlassian: 3LO with rotating refresh tokens. API calls go to `api.atlassian.com/ex/jira/{cloudId}`.
- deployment contract: unchanged offline build, `cdk deploy --app cdk.out`, `factory:project=prj_3d7a81bd` tags, and a smoke test on `/health`, which stays unauthenticated and never touches the table or secret.

## Requirements
### tempo-mcp

#### MODIFIED Requirement: Stateless MCP endpoint and caller credentials

The system SHALL expose an MCP Streamable HTTP endpoint at `/mcp` that returns JSON responses and requires an OAuth bearer access token issued by this server for the resource `https://jira-mcp.taitopilvi.app/mcp`. Requests without a valid token SHALL receive HTTP 401 with a `WWW-Authenticate` challenge that names the protected-resource metadata URL, and SHALL NOT call Jira or Tempo. For a valid token, the system SHALL call Tempo with the signed-in user's Tempo OAuth access token and Jira through `https://api.atlassian.com/ex/jira/{cloudId}` with the user's Atlassian OAuth access token, where the cloud ID belongs to the server-configured Jira site. The system SHALL NOT accept `X-Tempo-Token`, `X-Jira-Email` or `X-Jira-Token` credentials.

##### Scenario: MCP tool discovery
- **WHEN** a signed-in MCP client sends a valid `tools/list` request
- **THEN** the response lists `get_issues`, `get_users`, `create_worklog`, `update_worklog`, `delete_worklog`, `get_worklogs`, and `summarize_worklogs`.

##### Scenario: Missing or invalid token
- **WHEN** a request to `/mcp` has no bearer token, an unknown or expired token, or only the former credential headers
- **THEN** the system returns HTTP 401 with a `resource_metadata` challenge without calling Jira or Tempo.

##### Scenario: User's own upstream access
- **WHEN** a tool calls Jira or Tempo during a request
- **THEN** the upstream request carries that user's own OAuth access token, so the call has exactly that user's permissions.

#### ADDED Requirement: OAuth sign-in for MCP clients

The system SHALL act as an OAuth 2.1 authorization server for MCP clients. It SHALL publish RFC 9728 and RFC 8414 metadata; support dynamic registration of public clients with https, loopback-http or private-use redirect URIs; require S256 PKCE; and show its own consent page naming the client before redirecting the user to Atlassian (`read:jira-user read:jira-work offline_access`) and then to Tempo. It SHALL deny sign-in when the Atlassian consent does not include the configured Jira site. Authorization codes SHALL be single use and bound to client, redirect URI and PKCE verifier. Refresh tokens SHALL rotate. The system SHALL store its own tokens and codes only as hashes. Expiring upstream tokens SHALL be refreshed on use, and a refused upstream refresh SHALL require a new sign-in.

##### Scenario: First sign-in
- **WHEN** a user adds the MCP URL to a local client and the client receives a 401 from `/mcp`
- **THEN** the client discovers the authorization server, registers, opens the consent page, the user approves this server, Atlassian and Tempo, and the client receives a code it exchanges for access and refresh tokens.

##### Scenario: Consent from another site
- **WHEN** a consent approval or upstream callback arrives without the browser's flow cookie, or with a mismatched `state`
- **THEN** the sign-in is refused and no upstream token exchange is made.

##### Scenario: Wrong Jira site
- **WHEN** the user's Atlassian consent does not cover the configured Jira site
- **THEN** the client receives `access_denied` and no grant is stored.

##### Scenario: Token refresh
- **WHEN** a client presents a refresh token
- **THEN** it receives a new access and refresh token pair, and the old refresh token no longer works.

##### Scenario: Upstream access revoked
- **WHEN** Atlassian or Tempo refuses to refresh a user's upstream token
- **THEN** the user's grant is deleted and the next MCP request returns 401 so the client signs in again.

### service-deployment

#### MODIFIED Requirement: Runtime configuration and public health

The deployed Lambda SHALL preserve Node.js 22, arm64, and the existing timeout, memory and source-map settings. It SHALL be configured only with non-secret values: `JIRA_BASE_URL`, `PUBLIC_BASE_URL`, the OAuth table name, the Tempo authorize and token URLs, and the name of the Secrets Manager secret `jira-mcp/oauth`. That secret holds the Atlassian and Tempo OAuth app credentials; the stack imports it by name and never creates or embeds it, and the function may only read it. `GET /health` SHALL return HTTP 200 with JSON status `ok` without credentials and without reading the table or secret. Factory's production smoke command SHALL test `https://jira-mcp.taitopilvi.app/health`.

##### Scenario: Public health check
- **WHEN** an unauthenticated client sends `GET https://jira-mcp.taitopilvi.app/health`
- **THEN** the response is HTTP 200 and reports `{"status":"ok"}`.

##### Scenario: No secrets in configuration
- **WHEN** the stack and deployment configuration are inspected
- **THEN** they contain no OAuth client secret, Tempo token, Jira token or user email; OAuth app credentials are referenced only by the secret name.

#### ADDED Requirement: OAuth routes and state storage

The HTTP API SHALL route `ANY /mcp`, `GET /health`, `GET /.well-known/oauth-protected-resource`, `GET /.well-known/oauth-protected-resource/mcp`, `GET /.well-known/oauth-authorization-server`, `GET`/`POST /authorize`, `POST /register`, `POST /token`, `GET /oauth/callback/atlassian` and `GET /oauth/callback/tempo` to the function. CORS SHALL allow the `authorization`, `content-type`, `mcp-protocol-version` and `mcp-session-id` headers and expose `www-authenticate`. OAuth state SHALL be kept in an on-demand, encrypted-at-rest DynamoDB table whose items expire through a `ttl` attribute. The stack SHALL output the two OAuth callback URLs.

##### Scenario: Synthesised OAuth infrastructure
- **WHEN** the CDK application is synthesised offline
- **THEN** the template contains the routes, CORS settings, the TTL-enabled encrypted table, a read grant on the imported `jira-mcp/oauth` secret, the callback-URL output, and the project tag on every taggable resource.

## Acceptance criteria
- AC-1: `/mcp` without a valid bearer token returns 401 with a `resource_metadata` challenge. Path-aware and root protected-resource metadata and authorization-server metadata (S256, `none` auth, registration endpoint, `iss` parameter) are served. *Verify:* unit test
- AC-2: `POST /register` registers public clients with https, loopback-http or private-use redirect URIs, and rejects other schemes, fragments, non-loopback http, client secrets and other grant types. *Verify:* unit test
- AC-3: The authorization flow shows a consent page naming the client (escaped, unframeable) before any upstream call. It requires S256 PKCE, a registered redirect URI and the correct `resource`. It binds consent and callbacks to the browser flow cookie and `state`, requests the Atlassian scopes listed above, denies sites other than the configured one, returns cancellations as `access_denied`, and redirects to the client with code, `state` and `iss`. *Verify:* unit test
- AC-4: Codes are single use and bound to client, redirect URI and PKCE. Refresh tokens rotate and cannot be reused. No token or code is stored in plain text. *Verify:* unit test
- AC-5: MCP tools call Tempo and Jira (via `api.atlassian.com/ex/jira/{cloudId}`) with the user's own tokens. Expiring upstream tokens are refreshed and rotated tokens are stored. A refused refresh deletes the grant and yields 401. Former credential headers are rejected. *Verify:* unit test
- AC-6: The synthesised stack has the new routes, CORS, the encrypted TTL table, a least-privilege grant on the imported secret, the callback-URL output and the new environment, and contains no secret values or former header names. Offline build and artifact deployment are unchanged. *Verify:* integration test
- AC-7: The README documents client setup by URL only, the sign-in flow, the Atlassian and Tempo app registration with both callback URLs and scopes, the secret's name and JSON shape, and what is stored. *Verify:* unit test
- AC-8: Before the production merge, the Atlassian 3LO app (Jira scopes `read:jira-user`, `read:jira-work`; callback `https://jira-mcp.taitopilvi.app/oauth/callback/atlassian`; distribution covering the Taitopilvi site) and the Tempo OAuth app (redirect `https://jira-mcp.taitopilvi.app/oauth/callback/tempo`) are registered. The `jira-mcp/oauth` secret exists in account `729867313907`, `eu-north-1`. The Tempo authorize and token URLs in `infra/config.ts` are confirmed for this Tempo installation. *Verify:* manual check
- AC-9: After release, signing in from Claude Code with only the URL completes the consent, Atlassian and Tempo steps, `tools/list` and a read-only tool succeed, and the client refreshes after the access token expires. *Verify:* manual check

## Plan
- [x] 1. Add `src/oauth-store.ts` (DynamoDB store with TTL, versioned writes, atomic take), `src/upstream-oauth.ts` (Atlassian and Tempo authorize, code exchange, refresh, site check) and `src/oauth-server.ts` (discovery, registration, consent, callbacks, token endpoint, verifier, upstream session refresh) with the AWS SDK dependencies, plus `test/oauth-fixtures.ts` and `test/oauth-server.test.ts`. (AC-1, AC-2, AC-3, AC-4, AC-5)
- [x] 2. Route `src/app.ts` through the OAuth server and bearer gate, map API Gateway cookies, load app credentials lazily from Secrets Manager, switch `src/jira-client.ts` to bearer tokens and remove the header credentials; rewrite `test/app.test.ts` and update `test/jira-client.test.ts`. (AC-1, AC-5)
- [x] 3. Add the table, imported secret, grants, environment, routes, CORS and callback output to `infra/stack.ts`, `infra/config.ts` and `infra/build-app.ts`, and update `test/stack.test.ts`. (AC-6)
- [ ] 4. Update `README.md`, `test/docs.test.ts` and `test/release-gates.test.ts` for URL-only client setup, the sign-in flow, the OAuth app registrations and the secret. (AC-7, AC-8)
- [ ] 5. Run `npm run verify` and `npm ci && npm run build` without AWS credentials, and check that offline synthesis and the artifact-only deployment still work. The AC-8 prerequisites and the AC-9 sign-in check happen before and after the merge (Rollout), not in implementation. (AC-6, AC-8, AC-9)

## Risk
This change replaces the authentication of a production endpoint and makes the service stateful and secret-holding. A defect in the authorization server could let one user act with another user's Jira or Tempo permissions. Mitigations: per-client consent, browser-bound flows, PKCE, single-use hashed codes and tokens, exact redirect matching, and a fixed Jira site.

Tempo's OAuth endpoints and `state` handling are not confirmed from current documentation. If the configured URLs are wrong, sign-in fails at the Tempo step: the endpoint stays up and `/health` passes, but no one can use the tools until `infra/config.ts` is corrected (AC-8).

Concurrent requests may refresh the same rotating Atlassian refresh token. Versioned writes keep one result, and a losing request re-reads the stored grant. Should Atlassian treat the reuse as theft and revoke the token family, the user simply signs in again.

Removing the header credentials would break header-configured clients, but the maintainer confirmed no one uses the service yet, so no migration is needed. The old SAM endpoint `tempo.mcp.bots.taitopilvi.net` is unaffected.

The tier floor stays at 1: this is security-critical production authentication.

## Rollout
Before merge: complete AC-8. Register the Atlassian 3LO app in the Atlassian developer console and the Tempo OAuth app in Tempo settings (Jira admin), create the `jira-mcp/oauth` secret with the four values, and confirm the Tempo endpoints. If any of these is missing, keep the release blocked. The endpoint would deploy and pass smoke but sign-in would fail.

Release through the normal Factory merge. The smoke test is unchanged. Then run AC-9 from Claude Code before announcing the URL to users. If sign-in fails, inspect the Lambda logs for the failing upstream step and fix the configuration in a follow-up change. Do not re-add header credentials.
