---
id: CHG-7
title: Add Taitopilvi worklog instructions to the MCP server description
project: prj_3d7a81bd
status: Implementing
revision: 22
tier_floor: 1
capabilities: []
requested_by: b00c692c-8051-7061-a3fd-47f37e5c81e4
models:
  implementation: opus
  review: opus
---

## Intent
Taitopilvi employees who log time through AI clients connected to the Tempo MCP server need the client to know which Jira issue internal, non-billable work goes to (meetings, internal IT, holidays, recruitment, sales and so on). Today the server tells the client nothing about this, so the AI has to guess or ask every time. The change adds Taitopilvi's worklog instructions to the MCP server's `instructions` text, which clients receive when they connect, with a built-in Finnish default that can be replaced through configuration without a code change to the server.

## Scope
- Set the MCP `instructions` field of the server's `initialize` response to a text that explains Taitopilvi's internal worklog categories and the Jira issue each one is logged to.
- Read the text from the environment variable `WORKLOG_INSTRUCTIONS`; when it is unset, empty or only whitespace, use a built-in Finnish default text kept as a constant in the source.
- Accept real newlines in the variable and turn literal `\n` sequences into newlines, so a multi-line Finnish text can be given on one line; the value is read as UTF-8.
- In the default text, tell the AI client to find the current year's "Lomat <vuosi>" issue with the existing issue search, with TAIT-269 Lomat 2026 only as an example.
- Let the CDK stack set `WORKLOG_INSTRUCTIONS` on the Lambda function from an optional, non-secret value in `infra/config.ts`; when no value is configured, the variable is not set and the default applies.
- Tests for the `initialize` response, the environment override, the fallback and the stack's environment variable.
- A short README note that the server sends worklog instructions to clients and how to override them.

## Out of scope
- An admin UI, a file upload or a runtime store (SSM Parameter Store, Secrets Manager, DynamoDB) for the instructions; the override is an environment variable only.
- Validating or enforcing the mapping in `create_worklog` or `update_worklog`; the instructions are guidance only.
- Server code that looks up the current year's holiday issue, the person's own LAU (Lähtölaukaisu) or OP (Opiskelu) tickets or customer-specific sales tickets; the AI client does these lookups with the existing tools, following the instructions.
- Changes to tool names, tool descriptions or tool inputs.
- Translating the instructions into other languages.

## Decisions
- **Where do the worklog instructions go?** In the MCP server's `instructions` field, returned in the `initialize` response. *Reason:* it is the protocol's place for server-wide guidance that clients add to the model's context; the server sets no instructions today. (Working assumption, not yet confirmed by the person.)
- **How is the text stored?** Read from configuration, so it can be updated without changing the server code. *Reason:* the person wants to update the text without a code change.
- **Which configuration mechanism?** The server reads the environment variable `WORKLOG_INSTRUCTIONS`; if it is unset or empty, it falls back to a built-in Finnish default in `src/server.ts`. In production the CDK stack sets the variable on the Lambda function only when `infra/config.ts` gives a value. *Reason:* the app already passes its non-secret runtime config to the Lambda as environment variables from `infra/config.ts` (see `infra/stack.ts`), and the text is not a secret, so it does not belong in Secrets Manager or `factory/deploy.yaml`. (Working assumption, not yet confirmed: in production any change still goes through a commit to `infra/config.ts` and a Factory release, as a manual Lambda console edit is overwritten by the next deploy.)
- **How are newlines and Finnish characters handled in the variable?** The value is used as UTF-8; real newlines are kept and literal `\n` sequences become newlines; surrounding whitespace is trimmed. *Reason:* the text is multi-line Finnish, and many env-var tools only take one line. (Working assumption.)
- **Which language?** Finnish, as given. *Reason:* confirmed by the person; the categories and issue names are Finnish and the users are Taitopilvi employees.
- **How is the holiday issue chosen?** The instructions tell the AI to find the current year's "Lomat <vuosi>" issue (for example with the issue search tool) and mention TAIT-269 Lomat 2026 only as an example. *Reason:* the holiday issue changes every year, and the guidance should not go stale on 1 January.

## Context
- repo: `src/server.ts` — `createTempoMcpHandler` creates `new McpServer({ name: 'tempo-mcp', version: '0.1.0' })` per request with no server options, so no `instructions` are sent today. `@modelcontextprotocol/server` 2.4.0 (package-lock) accepts server options as the second constructor argument. The issue search tool the holiday guidance points to is `get_issues`.
- repo: `src/app.ts` — the Lambda handler reads its runtime config from `process.env` (`JIRA_BASE_URL`, `PUBLIC_BASE_URL`, `OAUTH_TABLE_NAME`, `OAUTH_SECRET_ID`, …); only the OAuth app credentials come from Secrets Manager.
- repo: `infra/config.ts` — non-secret production settings ("Credentials never belong here"); the new optional instructions override goes here.
- repo: `infra/build-app.ts` and `infra/stack.ts` — `buildApp` passes config values as stack props; `JiraMcpStack` sets them as the `McpFunction` Lambda's `environment`. Lambda environment variables share a 4 KB total limit, which the Finnish text (about 1.5 KB) fits within.
- repo: `test/stack.test.ts` — asserts the function's `Environment.Variables` from the synthesised template.
- repo: `factory/deploy.yaml` — builds `cdk.out/` and deploys it with `cdk deploy --app cdk.out`; it holds no app config and is not changed.
- repo: `test/server.test.ts` — posts JSON-RPC requests to `handler.fetch` and parses the `data:` line; the new `initialize` tests follow the same pattern.
- repo: `README.md` — lists the tools; `test/docs.test.ts` checks README content.
- spec: `factory/specs/tempo-mcp/spec.md` — capability of the MCP endpoint and tools.
- change: CHG-6 "Add tools to get and list Jira projects" (Implementing) also edits `src/server.ts`, `test/server.test.ts` and `README.md`; whichever merges second rebases. No dependency is needed, as the edits do not overlap in behaviour.
- Mapping provided by the person (category → issue), the basis of the default text:
  - Biweekly ja kiertävä: TAIT-205 Biweekly, Asiakkuuspalaveri, Retro, Työhyvinvointipalaveri ja DOIT-palaveri
  - Sisäiset muut palaverit: TAIT-227 Sisäiset kokoukset ja tiedotukset ja ei-laskutettava viestintä
  - Sisäiset järjestelmät, koneen päivitys ym.: TAIT-167 Yleinen IT
  - Vuosilomat: kuluvan vuoden "Lomat <vuosi>" -tiketti, haetaan esim. issue-haulla (esimerkki: TAIT-269 Lomat 2026)
  - Palkattomat vapaat: TAIT-98 Palkattomat vapaat; ilmoita palkanmaksuun
  - Strategiatyö: TAIT-218 Strategia
  - Rekrytointi: TAIT-148 Rekrytointi
  - Perehdytys: oma LAU-tiketti, jonka mentori on tehnyt (projekti Lähtölaukaisu)
  - Opiskelu: oma OP-tiketti (projekti Opiskelu)
  - Myynti: TAIT-138 Myynti - Yleinen; valitse asiakaskohtainen tiketti, jos sellainen on
  - Markkinointi: TAIT-194 Markkinointi ja mainostus
  - Tietotiistai: DOIT-238
  - Touhutorstai: DOIT-40
  - Toimiston pyöritys (kauppatilaukset, huolto, kukkien kastelu): TAIT-163 Toimiston ylläpito
  - Sisäiset pienemmän porukan palaverit (ei Biweekly, Retro, Projektipalaveri, DOIT): TAIT-227
  - E-mailit ja muu ei-laskutettava pakollinen viestintä: TAIT-227
  - Matkalaskut, kuitit ja muu projekteihin liittymätön taloushallinto: TAIT-105 Taloushallinto

## Requirements
### tempo-mcp

#### ADDED Requirement: Worklog guidance instructions

The system SHALL return an `instructions` text in its MCP `initialize` response that tells clients which Jira issue Taitopilvi's internal work categories are logged to. The system SHALL take the text from the environment variable `WORKLOG_INSTRUCTIONS` when it holds non-whitespace content, keeping its UTF-8 characters and newlines, turning literal `\n` sequences into newlines and trimming surrounding whitespace; otherwise it SHALL use a built-in Finnish default text. The default text SHALL cover every category in the agreed mapping: TAIT-205 for Biweekly and recurring meetings (Asiakkuuspalaveri, Retro, Työhyvinvointipalaveri, DOIT-palaveri); TAIT-227 for other and smaller internal meetings, announcements, emails and other non-billable mandatory communication; TAIT-167 for internal systems and computer updates; for annual leave, the current year's "Lomat <vuosi>" issue, which the client finds with the issue search, with TAIT-269 Lomat 2026 given only as an example; TAIT-98 for unpaid leave with a reminder to notify payroll; TAIT-218 for strategy work; TAIT-148 for recruitment; the person's own LAU ticket made by their mentor (project Lähtölaukaisu) for onboarding; the person's own OP ticket (project Opiskelu) for studying; TAIT-138 for sales unless a customer-specific ticket exists; TAIT-194 for marketing; DOIT-238 for Tietotiistai; DOIT-40 for Touhutorstai; TAIT-163 for running the office; and TAIT-105 for travel expenses, receipts and other non-project financial administration. The instructions SHALL be guidance only and SHALL NOT change how any tool validates or creates worklogs.

##### Scenario: Client connects with the default text

- **WHEN** `WORKLOG_INSTRUCTIONS` is unset or empty and an MCP client sends a valid `initialize` request to `/mcp`
- **THEN** the response's `result.instructions` is the built-in Finnish default, including the issue keys TAIT-205, TAIT-227, TAIT-167, TAIT-98, TAIT-218, TAIT-148, TAIT-138, TAIT-194, DOIT-238, DOIT-40, TAIT-163 and TAIT-105, the projects Lähtölaukaisu and Opiskelu, and the guidance to find the current year's "Lomat <vuosi>" issue with TAIT-269 as an example.

##### Scenario: Instructions overridden by configuration

- **WHEN** `WORKLOG_INSTRUCTIONS` holds a multi-line Finnish text, given with real newlines or with literal `\n` sequences, and a client sends `initialize`
- **THEN** `result.instructions` is that text with newlines and Finnish characters (such as ä and ö) intact, and the built-in default is not sent.

##### Scenario: Holiday issue for the current year

- **WHEN** a client follows the default instructions to log annual leave
- **THEN** the instructions tell it to search for the current year's "Lomat <vuosi>" issue rather than always use TAIT-269.

##### Scenario: Tools unchanged

- **WHEN** a client logs time with `create_worklog` to an issue that is not in the guidance
- **THEN** the worklog is created as before; the instructions do not restrict the tool.

### service-deployment

#### MODIFIED Requirement: Runtime configuration and public health

The deployed Lambda SHALL preserve Node.js 22, arm64, and the existing timeout, memory and source-map settings. It SHALL be configured only with non-secret values: `JIRA_BASE_URL`, `PUBLIC_BASE_URL`, the OAuth table name, the Tempo authorize and token URLs, the name of the Secrets Manager secret `jira-mcp/oauth`, and, only when `infra/config.ts` gives a value, `WORKLOG_INSTRUCTIONS` with the MCP worklog instructions text. That secret holds the Atlassian and Tempo OAuth app credentials; the stack imports it by name and never creates or embeds it, and the function may only read it. `GET /health` SHALL return HTTP 200 with JSON status `ok` without credentials and without reading the table or secret. Factory's production smoke command SHALL test `https://jira-mcp.taitopilvi.app/health`.

##### Scenario: Public health check

- **WHEN** an unauthenticated client sends `GET https://jira-mcp.taitopilvi.app/health`
- **THEN** the response is HTTP 200 and reports `{"status":"ok"}`.

##### Scenario: No secrets in configuration

- **WHEN** the stack and deployment configuration are inspected
- **THEN** they contain no OAuth client secret, Tempo token, Jira token or user email; OAuth app credentials are referenced only by the secret name.

##### Scenario: No worklog instructions override configured

- **WHEN** `infra/config.ts` gives no worklog instructions and the stack is synthesised
- **THEN** the function's environment has no `WORKLOG_INSTRUCTIONS` variable, so the server's built-in default applies.

##### Scenario: Worklog instructions override configured

- **WHEN** `infra/config.ts` gives a worklog instructions text and the stack is synthesised
- **THEN** the function's environment has `WORKLOG_INSTRUCTIONS` set to that text.

## Acceptance criteria
- AC-1: `src/server.ts` exports the Finnish default text as `DEFAULT_WORKLOG_INSTRUCTIONS` and a function `resolveWorklogInstructions(env = process.env)` that returns the trimmed `WORKLOG_INSTRUCTIONS` value with literal `\n` turned into newlines, or the default when the variable is unset, empty or only whitespace; every `McpServer` the handler creates gets the result as its `instructions` server option. *Verify:* unit test
- AC-2: With `WORKLOG_INSTRUCTIONS` unset, an `initialize` request to the handler returns `result.instructions` equal to the default, and it contains every issue key of the mapping (TAIT-205, TAIT-227, TAIT-167, TAIT-98, TAIT-218, TAIT-148, TAIT-138, TAIT-194, DOIT-238, DOIT-40, TAIT-163, TAIT-105), the projects Lähtölaukaisu and Opiskelu, the text "Lomat" with guidance to find the current year's issue, and TAIT-269 as an example. *Verify:* integration test
- AC-3: With `WORKLOG_INSTRUCTIONS` set to a multi-line Finnish text (one case with real newlines, one with literal `\n`), `initialize` returns exactly that text with newlines and ä/ö intact; with it set to an empty or whitespace-only string, the default is returned. *Verify:* integration test
- AC-4: `infra/config.ts` has an optional, non-secret `WORKLOG_INSTRUCTIONS` setting (undefined by default) passed through `buildApp` to `JiraMcpStack`; the synthesised `McpFunction` has no `WORKLOG_INSTRUCTIONS` variable when it is undefined and has it with the given text when set, and the existing stack assertions still pass. `factory/deploy.yaml` is unchanged. *Verify:* unit test
- AC-5: The existing tool list and tool behaviour are unchanged; the existing tests in `test/server.test.ts` and the other test files still pass. *Verify:* unit test
- AC-6: README.md states that the server sends Taitopilvi's worklog instructions to clients on connect, that the default is in `src/server.ts`, and that it can be overridden with `WORKLOG_INSTRUCTIONS` (set in production through `infra/config.ts`, newlines as real line breaks or `\n`). *Verify:* unit test

## Plan
- [x] 1. In `src/server.ts`, add the exported constant `DEFAULT_WORKLOG_INSTRUCTIONS` with the Finnish category → issue mapping from Context (a short lead-in saying it is for internal, non-billable Taitopilvi time; one line per category; for annual leave, tell the AI to find the current year's "Lomat <vuosi>" issue with `get_issues`, e.g. TAIT-269 Lomat 2026; the sales and payroll notes). Add the exported `resolveWorklogInstructions(env: NodeJS.ProcessEnv = process.env)` that replaces literal `\n` with newlines, trims, and falls back to the default when the result is empty. Resolve it in `createTempoMcpHandler` and pass it as `new McpServer({ name: 'tempo-mcp', version: '0.1.0' }, { instructions })`. Run `npm run check` to confirm the option type in `@modelcontextprotocol/server` 2.4.0. (AC-1, AC-5)
- [ ] 2. In `test/server.test.ts`, add `initialize` tests (protocol version, empty capabilities, client info) posted to `handler.fetch` and parsed like the existing test: with the variable unset (using `vi.stubEnv` and restoring it), assert `result.instructions` equals the default and contains each key, project and the "Lomat" guidance from AC-2; with a multi-line Finnish override given with real newlines and with literal `\n`, assert the exact text; with an empty and a whitespace-only value, assert the default. Add direct unit tests of `resolveWorklogInstructions`. Run `npm test`. (AC-2, AC-3, AC-5)
- [ ] 3. In `infra/config.ts`, add `export const WORKLOG_INSTRUCTIONS: string | undefined = undefined;` with a comment that it is a non-secret override of the server's default, that undefined keeps the default, and that the Lambda environment's 4 KB total limit applies. Add an optional `worklogInstructions` prop to `JiraMcpStack`, pass it from `buildApp`, and add `WORKLOG_INSTRUCTIONS` to the `McpFunction` environment only when it is set. In `test/stack.test.ts`, assert the variable is absent by default and present when the stack is built with a value. Run `npm test`. (AC-4)
- [ ] 4. Add a short README.md paragraph after the tool list on the worklog instructions: sent in the `initialize` response, default in `DEFAULT_WORKLOG_INSTRUCTIONS` in `src/server.ts`, overridable with `WORKLOG_INSTRUCTIONS` (in production via `infra/config.ts`; newlines as line breaks or `\n`, UTF-8). Add checks for it in `test/docs.test.ts`. Run `npm run verify`. (AC-6)

## Risk
Low (tier 1). The change adds guidance text to the `initialize` response and one optional, non-secret Lambda environment variable; it touches no credentials, upstream calls or `factory/deploy.yaml`. Risks:
- In production, a manual edit of the variable in the Lambda console is overwritten by the next Factory deploy; lasting changes go through `infra/config.ts` and a release.
- An override replaces the whole default text, so a mistyped override drops the mapping; the empty and whitespace fallback covers only an unset value.
- Lambda environment variables share a 4 KB total limit; a much longer text would fail the deploy, and the Factory would keep the previous build.
- The AI client must find the current year's "Lomat <vuosi>" issue itself; if the issue is not yet created or named differently, it may fall back to the TAIT-269 example or ask the person.
- Clients may ignore or truncate instructions, as their use is up to the client.
- CHG-6 edits the same files, so the second change to merge needs a simple rebase.
