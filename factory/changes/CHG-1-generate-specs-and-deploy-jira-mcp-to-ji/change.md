---
id: CHG-1
title: Generate specs and deploy Jira MCP to jira-mcp.taitopilvi.apps
project: prj_3d7a81bd
status: Implementing
revision: 13
tier_floor: 1
capabilities: []
requested_by: b00c692c-8051-7061-a3fd-47f37e5c81e4
models:
  implementation: opus
  review: opus
---

## Intent
Maintainers of `Taitopilvi/jira-mcp` need an authoritative capability baseline and a Factory-managed production release of the existing Tempo/Jira MCP service. The service currently uses a manually deployed AWS SAM stack and the public address `https://tempo.mcp.bots.taitopilvi.net`; the target production address is `https://jira-mcp.taitopilvi.apps`, with MCP at `/mcp` and health at `/health`.

The change must preserve the seven existing MCP tools and caller-supplied Tempo/Jira credential model while replacing the SAM/manual release path with an AWS CDK application and `factory/deploy.yaml`. The phrase “Generate specs” has no corresponding runtime implementation in the repository and is treated only as a provisional request for the capability baseline in this Change Spec until clarified.

## Scope
- Record an initial capability baseline for the existing MCP/API surface and its deployment behaviour; see the open “Generate specs” question in Decisions.
- Replace the production SAM/manual deployment path with an AWS CDK application that can be built and synthesised without AWS credentials, context lookups, or the SAM CLI.
- Publish the existing Lambda/API Gateway service at `https://jira-mcp.taitopilvi.apps`, including `/mcp` and `/health`, with an ACM certificate, TLS custom domain, and Route 53 DNS records.
- Add `factory/deploy.yaml` so a merged commit is built by Factory, deployed with CDK from the supplied artifacts, and smoke-tested at the new public health URL.
- Preserve the Lambda runtime, HTTP API routes, CORS, Jira base-URL configuration, caller credential forwarding, and all seven MCP tools.
- Tag all taggable application resources with `factory:project=prj_3d7a81bd`.
- Update build scripts, dependencies, repository documentation, and deployment tests to match the new release path.

## Out of scope
- A runtime specification-generation feature, OpenAPI endpoint, MCP registry document, or generated client/server code. None exists in the repository; the open question must be answered before any such work is added.
- New MCP tools or changes to the semantics of Jira/Tempo requests, worklog calculations, validation, pagination, or summary grouping.
- Replacing caller-supplied Tempo/Jira tokens with stored credentials, an API key, or an interactive sign-in flow.
- Adding staging environments, approval gates, or multi-account deployment beyond the requested production environment.
- Deleting or migrating the existing manually managed SAM/CloudFormation stack, its old certificate/domain, or its DNS. The new stack manages only `jira-mcp.taitopilvi.apps`; any decommissioning of the old endpoint is a separate change.

## Decisions
- **What does “Generate specs” mean? (Open question.)** The repository contains no specification generator, OpenAPI description, specification endpoint, or existing `factory/specs` tree. It does contain Vitest specifications for the current code. This draft assumes the request means an initial capability baseline for the existing service, captured in Requirements below, and deliberately adds no runtime feature. If a generated artifact, test suite, or runtime endpoint is intended, the scope and Plan must be revised.
- **Which DNS resources should serve `jira-mcp.taitopilvi.apps`? (Open question.)** The repository has no hosted-zone information for `taitopilvi.apps`. This draft assumes the zone for `taitopilvi.apps` resides in deployment account `729867313907`; its hosted-zone ID and zone name must be supplied before implementation. The stack will use explicit hosted-zone attributes and create the ACM validation and alias records, never a build-time `HostedZone.fromLookup`.
- **Should the release path move from SAM to CDK?** Yes. Factory’s supplied build image has no SAM CLI and its deploy command uses AWS CDK. Keeping `sam build` would make the Factory release fail and would not provide the required `cdk.out` artifact.
- **Should the old public hostname be managed by this change?** No. The new stack’s sole managed public hostname is `jira-mcp.taitopilvi.apps`; it neither aliases nor deletes `tempo.mcp.bots.taitopilvi.net`. The existing SAM deployment remains untouched until separately decommissioned.
- **Which Jira site should production use?** Preserve the existing non-secret setting from `samconfig.toml`, `https://taitopilvi.atlassian.net`, as explicit CDK configuration rather than moving credentials into the stack.
- **How should callers authenticate?** Preserve the existing `X-Tempo-Token`, `X-Jira-Email`, and `X-Jira-Token` header model and per-request forwarding. The service continues to store no user credentials.
- **How will deployment avoid AWS-dependent synthesis?** The CDK stack will be environment-agnostic at build time, use literal/configured resource attributes, and synthesise to `cdk.out`; deployment will consume that assembly from the artifact directory with the Factory-provided AWS environment.

## Context
- repo: `README.md` documents the seven tools, required credential headers, old custom endpoint, and manual `sam build` / `sam deploy --guided` process.
- repo: `template.yaml` is the current SAM/CloudFormation definition: Node.js 22 arm64 Lambda, 30-second timeout, 512 MB memory, HTTP API `/mcp` and `/health`, CORS, the old ACM/Route 53 domain, and old hosted-zone ID `Z0015834FJZWWTH3CBLQ`.
- repo: `samconfig.toml` fixes region `eu-north-1`, stack settings, and production Jira URL `https://taitopilvi.atlassian.net`.
- repo: `Makefile` bundles `src/app.ts` with esbuild for SAM; `package.json` and `package-lock.json` show that `npm run build` currently invokes `sam build`, while `check` and `test` use TypeScript and Vitest.
- repo: `src/app.ts` adapts API Gateway HTTP API events to the MCP web handler, returns unauthenticated `GET /health` JSON, enforces the three credential headers elsewhere, and uses `JIRA_BASE_URL`.
- repo: `src/server.ts` defines the MCP tools `get_issues`, `get_users`, `create_worklog`, `update_worklog`, `delete_worklog`, `get_worklogs`, and `summarize_worklogs`.
- repo: `src/jira-client.ts`, `src/tempo-client.ts`, and `src/summary.ts` contain Jira lookup, Tempo worklog, pagination, credential-forwarding, and summary behaviour that must not regress.
- repo: `test/*.test.ts` and `vitest.config.ts` provide the existing Vitest suite. There is no CDK app, `factory/deploy.yaml`, `factory/specs` content, or specification-generation implementation.
- deployment: account `729867313907`, region `eu-north-1`, project tag `factory:project=prj_3d7a81bd`; Factory builds with `node22`, deploys with CDK, supplies artifacts to an empty deploy directory, and rolls back when the production smoke command does not pass.
- target: `https://jira-mcp.taitopilvi.apps` (MCP at `/mcp`, smoke endpoint at `/health`). The hosted zone for this name is not recorded in the repository.

## Requirements
### tempo-mcp

#### ADDED Requirement: Stateless MCP endpoint and caller credentials

The system SHALL expose a stateless MCP Streamable HTTP endpoint at `/mcp`, return JSON responses, and require `X-Tempo-Token`, `X-Jira-Email`, and `X-Jira-Token` on every MCP request. It SHALL use the caller’s Tempo token as a bearer token and Jira email/token as basic credentials for that request only, and SHALL NOT persist those credentials. Jira requests SHALL use the server-configured Jira base URL.

##### Scenario: MCP tool discovery

- **WHEN** an MCP client sends a valid `tools/list` request with all three credential headers
- **THEN** the response lists `get_issues`, `get_users`, `create_worklog`, `update_worklog`, `delete_worklog`, `get_worklogs`, and `summarize_worklogs`.

##### Scenario: Missing caller credentials

- **WHEN** a request to `/mcp` omits any one of the three credential headers
- **THEN** the system returns HTTP 401 without calling Jira or Tempo.

##### Scenario: Caller credentials are forwarded

- **WHEN** a tool calls Jira or Tempo during a request
- **THEN** the upstream request uses that caller’s credentials and no credentials are stored or reused across requests.

#### ADDED Requirement: Jira discovery tools

The system SHALL provide the `get_issues` and `get_users` tools. `get_issues` SHALL search by issue key or summary, accept optional project filtering and a bounded result limit, and return deduplicated issue ID/key/summary mappings. `get_users` SHALL return bounded display-name, email, and Atlassian account-ID mappings, optionally filtered by a query.

##### Scenario: Issue search

- **WHEN** a caller invokes `get_issues` with a query and optional project key
- **THEN** Jira issue picker results are deduplicated and returned up to the requested limit.

##### Scenario: User search

- **WHEN** a caller invokes `get_users` with a partial name, email, or account ID
- **THEN** only matching Jira users are returned with their account IDs, within the requested limit.

#### ADDED Requirement: Tempo worklog management

The system SHALL provide `create_worklog`, `update_worklog`, and `delete_worklog`. Creation SHALL resolve the supplied Jira issue key before creating the Tempo worklog. Update SHALL preserve existing values for fields not supplied by the caller. Deletion SHALL require `confirm: true`.

##### Scenario: Create a worklog

- **WHEN** a caller supplies a valid Jira issue key, author account ID, time, and start date to `create_worklog`
- **THEN** the system resolves the Jira issue ID, creates the Tempo worklog, and returns its Tempo worklog ID.

##### Scenario: Update selected fields

- **WHEN** a caller updates fewer than all fields of an existing worklog
- **THEN** the remaining fields are read from Tempo and preserved in the update.

##### Scenario: Delete without confirmation

- **WHEN** `delete_worklog` is called without the literal `confirm: true`
- **THEN** the request is rejected and no Tempo deletion is made.

#### ADDED Requirement: Worklog retrieval and summaries

The system SHALL provide `get_worklogs` and `summarize_worklogs` for a date range and the existing author, project, and issue filters. Retrieved worklogs SHALL include available Jira issue-key enrichment, descriptions, authors, time, billable time, and attributes. Summaries SHALL total worklogs by issue, author, or day, including total and billable hours.

##### Scenario: Filtered worklog retrieval

- **WHEN** a caller requests worklogs with `from`, `to`, and supported filters
- **THEN** all matching Tempo pages are read and the filtered, issue-key-enriched worklogs are returned.

##### Scenario: Grouped summary

- **WHEN** a caller requests a summary grouped by issue, author, or day
- **THEN** the response contains overall totals and groups sorted by seconds descending with rounded hour totals.

### service-deployment

#### ADDED Requirement: Offline CDK build

The production application SHALL be built with Node.js 22 using `npm ci && npm run build` and SHALL NOT require the SAM CLI, AWS credentials, AWS account values, or AWS context lookups during the build. The build SHALL type-check, test, bundle the Lambda handler, and synthesise a deployable CDK cloud assembly containing the Lambda assets.

##### Scenario: Factory build without AWS access

- **WHEN** Factory runs the configured build in the `node22` image without AWS credentials
- **THEN** the build succeeds and produces `cdk.out/` with the application template and Lambda asset, without performing AWS lookups.

#### ADDED Requirement: Artifact-only Factory deployment

The project SHALL provide a version-1 `factory/deploy.yaml` whose deploy step can run from the unpacked artifacts in an empty directory with no repository checkout and no package installation. The artifacts SHALL contain the CDK cloud assembly and the local CDK CLI runtime needed by the configured deploy command, and the deploy command SHALL use `cdk deploy --app cdk.out` with approval prompts disabled.

##### Scenario: Deploy from Factory artifacts

- **WHEN** Factory unpacks the configured artifacts and runs the production deploy command with its deploy-role credentials
- **THEN** CDK deploys the synthesised application without fetching source or installing dependencies.

#### ADDED Requirement: Production custom domain and HTTPS routing

The CDK application SHALL provide a regional ACM TLS certificate, API Gateway custom domain, DNS validation, and Route 53 alias record for `jira-mcp.taitopilvi.apps`, using explicitly configured hosted-zone attributes rather than lookups. The HTTP API SHALL expose `ANY /mcp` and `GET /health`, preserve the existing CORS configuration, and provide the new MCP and health URLs as stack outputs.

##### Scenario: MCP endpoint uses the new address

- **WHEN** the production deployment is complete
- **THEN** MCP clients can connect to `https://jira-mcp.taitopilvi.apps/mcp` through the TLS custom domain.

##### Scenario: DNS and certificate resources are synthesised

- **WHEN** the CDK application is synthesised without AWS credentials
- **THEN** the template contains the certificate, custom domain, validation/alias records, and required outputs using the supplied hosted-zone attributes, with no lookup context.

#### ADDED Requirement: Runtime configuration and public health

The deployed Lambda SHALL preserve Node.js 22, arm64, the existing timeout/memory/source-map settings, and a non-secret `JIRA_BASE_URL` configuration. `GET /health` SHALL return HTTP 200 with JSON status `ok` without caller credentials. Factory’s production smoke command SHALL test `https://jira-mcp.taitopilvi.apps/health`.

##### Scenario: Public health check

- **WHEN** an unauthenticated client sends `GET https://jira-mcp.taitopilvi.apps/health`
- **THEN** the response is HTTP 200 and reports `{"status":"ok"}`.

##### Scenario: No upstream credentials in configuration

- **WHEN** the stack and deployment configuration are inspected
- **THEN** they contain no Tempo token, Jira token, user email, or other caller secret; the only Jira environment setting is the non-secret base URL.

#### ADDED Requirement: Production cost attribution

Every taggable AWS resource created for the application SHALL carry the cost allocation tag `factory:project` with value `prj_3d7a81bd`.

##### Scenario: Synthesised resources are tagged

- **WHEN** the production cloud assembly is inspected
- **THEN** all application resources that support tags include `factory:project=prj_3d7a81bd`.

## Acceptance criteria
- AC-1: In a clean environment with no AWS credentials and no SAM CLI, `npm ci && npm run build` passes and produces a `cdk.out/` assembly containing the bundled Lambda asset and synthesised template, with no AWS lookup context. *Verify:* integration test
- AC-2: The synthesised stack preserves Node.js 22 arm64 Lambda settings, HTTP API `ANY /mcp` and `GET /health` routes, existing CORS headers/methods, `JIRA_BASE_URL`, and source-map configuration, and contains no caller credential secrets. *Verify:* integration test
- AC-3: `GET /health` returns HTTP 200 and `{"status":"ok"}` without credential headers, while an MCP request missing any required credential header still returns 401 without an upstream call. *Verify:* unit test
- AC-4: The existing Vitest suite passes and MCP tool discovery still returns exactly the seven existing tools with their current Jira/Tempo behaviour. *Verify:* unit test
- AC-5: The synthesised production stack contains an ACM certificate and API Gateway custom domain for `jira-mcp.taitopilvi.apps`, Route 53 validation/alias resources based on explicit hosted-zone attributes, and outputs `https://jira-mcp.taitopilvi.apps/mcp` and `https://jira-mcp.taitopilvi.apps/health`; no hosted-zone lookup is used. *Verify:* integration test
- AC-6: `factory/deploy.yaml` is valid version 1, uses the `node22` build image, builds with `npm ci && npm run build`, supplies only artifacts sufficient for an artifact-only CDK deploy, deploys production with approval prompts disabled, and runs `curl -fsS -o /dev/null https://jira-mcp.taitopilvi.apps/health` with a 300-second smoke timeout. *Verify:* manual check
- AC-7: Every taggable resource in the synthesised application has `factory:project=prj_3d7a81bd`. *Verify:* integration test
- AC-8: After the Factory production release, `https://jira-mcp.taitopilvi.apps/health` returns the expected healthy response and an MCP client can reach `https://jira-mcp.taitopilvi.apps/mcp` using the documented credential headers. *Verify:* manual check
- AC-9: Repository documentation describes the new endpoint, unchanged tool/credential surface, CDK/Factory release process, required DNS configuration, and the fact that the old SAM endpoint is not managed by this change. *Verify:* manual check

## Plan
- [x] 1. Add characterization coverage for the existing service: unauthenticated `/health`, required MCP headers, exact seven-tool discovery, and Jira base-URL use, keeping the Requirements baseline tied to the existing Vitest suite. (AC-3, AC-4)
- [x] 2. Add the CDK application and an environment-agnostic production stack; replace the SAM-oriented npm build with type-checking, tests, esbuild bundling, and `cdk synth`, add the required CDK dependencies/configuration, and add synth tests for Lambda, HTTP API routes/CORS, runtime configuration, and project tags. (AC-1, AC-2, AC-7)
- [ ] 3. Add the regional ACM certificate, API Gateway custom domain, explicit hosted-zone attributes, DNS validation/alias records, TLS routing, and endpoint outputs for `jira-mcp.taitopilvi.apps`; extend synth tests to prove there is no lookup context. (AC-5)
- [ ] 4. Add `factory/deploy.yaml` with the Node.js 22 offline build, `cdk.out/` plus the local CDK runtime artifacts, artifact-only CDK production deploy, project smoke URL, and 300-second timeout; verify the artifact set is complete in an empty staging directory. (AC-1, AC-6, AC-8)
- [ ] 5. Remove the obsolete SAM/Makefile deployment path and update README and related repository documentation for the unchanged MCP tools, new endpoint/header configuration, non-secret Jira URL setting, explicit DNS inputs, and Factory-managed releases. (AC-8, AC-9)

## Risk
The main delivery risk is operational rather than algorithmic: the change replaces a working SAM deployment path and introduces a new public hostname. A wrong or unavailable `taitopilvi.apps` hosted zone, a certificate validation problem, or an incomplete artifact set would prevent the first Factory release or its smoke test, and there is no previous Factory deployment to roll back to until the first release succeeds.

Offline synthesis must not hide a dependency on `CDK_DEFAULT_ACCOUNT`, a Route 53/VPC lookup, or a SAM CLI step. The deploy directory will not have a checkout, so any missing file in `cdk.out/` or `node_modules/` would surface only at release time. A parallel CDK stack also means the old SAM resources and their costs continue until separately retired; no destructive migration is included.

The application runtime changes are intentionally small and characterization tests reduce regression risk, but DNS/TLS, the new release path, and the unresolved meaning of “Generate specs” keep this at the recorded tier floor of 1.

## Rollout
Release through the normal Software Factory merge flow only; no manual `sam deploy`, `cdk deploy`, DNS console step, or manual rollback is part of the change. Before implementation starts, resolve the hosted-zone inputs for `taitopilvi.apps` (or the platform-managed DNS mechanism) so the same merged commit can create the certificate, DNS records, custom domain, and healthy endpoint.

The first Factory release creates the new production stack and then runs the public `/health` smoke test. Subsequent releases use the same artifact-based path, and Factory redeploys the previous build if the smoke test does not pass within 300 seconds. The existing SAM endpoint remains independent and continues until a separately approved decommissioning change.
