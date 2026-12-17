---
id: CHG-9
title: Index page with setup instructions for AI tools
project: prj_3d7a81bd
status: Implementing
revision: 20
tier_floor: 1
capabilities: []
requested_by: b00c692c-8051-7061-a3fd-47f37e5c81e4
models:
  implementation: opus
  review: opus
---

## Intent
People who want to use the Jira MCP server (Jira + Tempo worklogs and plans) have no page to go to. Opening `https://jira-mcp.taitopilvi.app/` returns a JSON `not_found`, and the setup instructions are only in the repository README. A public index page at the root URL will say what the server is and how to connect it from common AI tools: Claude Desktop, Claude Code, Cursor, VS Code with GitHub Copilot, ChatGPT (where it supports remote MCP servers) and Windsurf. Anyone with the address can then set it up without reading the code.

## Scope
- A static HTML page served for `GET /` by the existing Lambda, with no sign-in and without reading the OAuth table or secret.
- Page content: what the server is (Jira and Tempo through MCP, each call made with the user's own permissions), the MCP URL `https://jira-mcp.taitopilvi.app/mcp`, a short list of the tools, and the first-use sign-in flow (consent page, Atlassian, Tempo).
- Setup instructions for Claude Desktop, Claude Code, Cursor, VS Code (GitHub Copilot), ChatGPT and Windsurf, each with the config snippet or command the tool needs.
- Plain styling: the inline style of the existing consent page.
- A `GET /` route in the CDK HTTP API.
- README: mention the index page under Endpoint.
- Tests for the handler response, the page content and the synthesised route.

## Out of scope
- Sign-in or per-user content on the index page.
- The Taitopilvi design system: the page uses plain styling (see Decisions).
- Changes to the MCP tools, the OAuth flow, `/health` or `factory/deploy.yaml` (the build and deploy commands and the smoke URL stay the same).
- Translations: the page is in English, like the consent page.
- AI tools other than the six listed.

## Decisions
- **Where is the page served?** By the existing Lambda at `GET /` through a new HTTP API route. No separate S3/CloudFront site. *Reason:* the API's custom domain already serves `jira-mcp.taitopilvi.app`, and one more route keeps deployment and `factory/deploy.yaml` unchanged.
- **Does the page need sign-in?** No (assumption, still to be confirmed): the page is static and anyone can read it. *Reason:* it holds only public setup information, the same as the README.
- **Which AI tools should the page give instructions for?** Claude Desktop, Claude Code, Cursor, VS Code (GitHub Copilot), ChatGPT and Windsurf. *Reason:* the person chose the broader set.
- **Should the page use the Taitopilvi design system?** No. It uses plain, simple styling: the inline style of the existing consent page. *Reason:* the person chose plain styling.

## Context
- repo: `src/app.ts`: Lambda handler. `GET /health` is answered before the OAuth server is built (no secret or table access); `/mcp` needs a bearer token; every other path goes to `OAuthServer.handle`, which returns a JSON 404 `not_found` for unknown paths such as `/`.
- repo: `src/oauth-server.ts`: `htmlPage`/`escapeHtml` (not exported) set the HTML style and security headers for the consent page: `text/html; charset=utf-8`, CSP `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'`, `x-frame-options: DENY`.
- repo: `infra/stack.ts`: HTTP API routes (`ANY /mcp`, `GET /health`, OAuth routes). `/` has no route yet.
- repo: `infra/config.ts`: production host `jira-mcp.taitopilvi.app`, `PUBLIC_BASE_URL`.
- repo: `README.md`, sections "Endpoint" and "Connecting a client": the URL-only client config (`mcpServers.tempo.url`), the Claude Code command `claude mcp add --transport http tempo https://jira-mcp.taitopilvi.app/mcp`, and the three-step browser sign-in. The page's instructions are based on these.
- repo: `test/app.test.ts`, `test/stack.test.ts`, `test/docs.test.ts`: existing handler, stack and README tests to extend.
- repo: `.dependency-cruiser.cjs`: `src/` must not import `infra/` or dev dependencies.
- repo: `factory/deploy.yaml`: unchanged. The smoke test stays `/health`.
- spec: `factory/specs/service-deployment/spec.md`, "OAuth routes and state storage" (route list).
- spec: `factory/specs/tempo-mcp/spec.md`, "Stateless MCP endpoint and caller credentials" and "OAuth sign-in for MCP clients".

## Requirements
### tempo-mcp

#### ADDED Requirement: Public setup instructions page

The system SHALL answer `GET /` with HTTP 200 and a static HTML page (`text/html; charset=utf-8`) without credentials and without reading the OAuth table or secret. The page SHALL say what the server is, give the MCP URL `https://jira-mcp.taitopilvi.app/mcp`, describe the first-use browser sign-in (this server's consent page, then Atlassian, then Tempo), and give setup instructions for Claude Desktop, Claude Code, Cursor, VS Code with GitHub Copilot, ChatGPT and Windsurf. No instruction SHALL ask for a token, API key or custom header. The page SHALL be sent with the same content-security-policy and frame-blocking headers as the server's other HTML pages, and SHALL NOT load scripts or resources from other origins.

##### Scenario: Unauthenticated visitor opens the root URL

- **WHEN** a browser without credentials sends `GET https://jira-mcp.taitopilvi.app/`
- **THEN** the response is HTTP 200 HTML that names the MCP URL `https://jira-mcp.taitopilvi.app/mcp` and has a setup section for each of Claude Desktop, Claude Code, Cursor, VS Code (GitHub Copilot), ChatGPT and Windsurf

##### Scenario: Instructions need only the URL

- **WHEN** a person follows any of the page's setup instructions
- **THEN** they add only the MCP URL and sign in through the browser, and are never asked for a token, API key or header

##### Scenario: Page works without OAuth configuration

- **WHEN** `GET /` is handled and the OAuth secret or table is unavailable
- **THEN** the page is still returned with HTTP 200

### service-deployment

#### MODIFIED Requirement: OAuth routes and state storage

The HTTP API SHALL route `GET /`, `ANY /mcp`, `GET /health`, `GET /.well-known/oauth-protected-resource`, `GET /.well-known/oauth-protected-resource/mcp`, `GET /.well-known/oauth-authorization-server`, `GET`/`POST /authorize`, `POST /register`, `POST /token`, `GET /oauth/callback/atlassian` and `GET /oauth/callback/tempo` to the function. CORS SHALL allow the `authorization`, `content-type`, `mcp-protocol-version` and `mcp-session-id` headers and expose `www-authenticate`. OAuth state SHALL be kept in an on-demand, encrypted-at-rest DynamoDB table whose items expire through a `ttl` attribute. The stack SHALL output the two OAuth callback URLs.

##### Scenario: Synthesised OAuth infrastructure

- **WHEN** the CDK application is synthesised offline
- **THEN** the template contains the routes, CORS settings, the TTL-enabled encrypted table, a read grant on the imported `jira-mcp/oauth` secret, the callback-URL output, and the project tag on every taggable resource

##### Scenario: Root route for the index page

- **WHEN** the CDK application is synthesised offline
- **THEN** the HTTP API has a `GET /` route to the function

## Acceptance criteria
- AC-1: `GET /` without credentials returns HTTP 200, `content-type: text/html; charset=utf-8`, the same CSP and `x-frame-options: DENY` as the consent page, and is answered without building the OAuth server (secret and table are not read). *Verify:* unit test
- AC-2: The page names `https://jira-mcp.taitopilvi.app/mcp`, describes the consent → Atlassian → Tempo sign-in, lists the MCP tools, and has a setup section for each of Claude Desktop, Claude Code, Cursor, VS Code (GitHub Copilot), ChatGPT and Windsurf. The Claude Code section gives `claude mcp add --transport http tempo https://jira-mcp.taitopilvi.app/mcp`, and the JSON snippets use only the URL (no `headers`, tokens or keys). *Verify:* unit test
- AC-3: The page has no `<script>` and no external resource URLs (only links), and uses the consent page's plain inline style. *Verify:* unit test
- AC-4: The synthesised HTTP API has a `GET /` route to the function, and the existing routes are unchanged. *Verify:* unit test
- AC-5: README "Endpoint" names the index page `https://jira-mcp.taitopilvi.app/`. *Verify:* unit test
- AC-6: After release, `https://jira-mcp.taitopilvi.app/` opens the page in a browser, and each of the six tools' instructions matches that tool's current UI and config format. *Verify:* manual check

## Plan
- [x] 1. Move `htmlPage`/`escapeHtml` from `src/oauth-server.ts` into a small shared module (e.g. `src/html.ts`) so both pages send the same headers and inline style. Add an option to set `Cache-Control` (the index page uses e.g. `public, max-age=300`, the consent pages keep `no-store`). The existing OAuth tests must pass unchanged. (AC-1, AC-3)
- [ ] 2. Add `src/index-page.ts` exporting `indexPage(): Response`: static English HTML with a title, what the server is, the MCP URL, the tool list, the sign-in flow and one section per AI tool, with the snippets based on the README. Claude Desktop: Settings → Connectors → Add custom connector with the MCP URL. Claude Code: `claude mcp add --transport http tempo https://jira-mcp.taitopilvi.app/mcp`. Cursor: `~/.cursor/mcp.json` or `.cursor/mcp.json` with `mcpServers.tempo.url`. VS Code: `.vscode/mcp.json` with `servers.tempo` `{ "type": "http", "url": … }`, used from Copilot Chat agent mode. ChatGPT: add a custom connector with the MCP URL and OAuth (developer mode), with a note that availability depends on the ChatGPT plan and workspace. Windsurf: `~/.codeium/windsurf/mcp_config.json` with `mcpServers.tempo.serverUrl` (or Settings → Cascade → MCP servers). (AC-2, AC-3)
- [ ] 3. In `src/app.ts`, answer `GET /` (raw path `/`) with `indexPage()` before `getOAuth()` is called, next to `/health`. Add tests in `test/app.test.ts`: status, headers, the OAuth getter is not called, the content checks from AC-2 (all six tool sections), and no `<script>` or external `src` resources. Keep the existing 404 test for unknown paths. (AC-1, AC-2, AC-3)
- [ ] 4. In `infra/stack.ts`, add `api.addRoutes({ path: '/', methods: [HttpMethod.GET], integration })`, and extend the route test in `test/stack.test.ts` to expect `GET /`. (AC-4)
- [ ] 5. Update README "Endpoint" with the index page URL, and add a `test/docs.test.ts` assertion for it. Run `npm run verify` and `npm run build`. After release, open the page and check each tool's instructions against its current UI. (AC-5, AC-6)

## Risk
Low. The change adds a public, static, read-only page and one API route. Auth, the MCP tools and the deployment config are not touched. Risks:
- The AI tools' setup UIs and config formats change often (especially ChatGPT connectors, Claude Desktop connectors and Windsurf's config file), so the instructions can go out of date. AC-6 covers a check at release.
- Moving `htmlPage` must not change the consent page's headers. The existing OAuth tests cover this.
- `GET /` must be answered before the OAuth server is built, so a missing secret can't break the page.
