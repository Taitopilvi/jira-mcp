# service-deployment

## Purpose
TBD

## Requirements

### Requirement: Offline CDK build
The production application SHALL be built with Node.js 22 using `npm ci && npm run build` and SHALL NOT require the SAM CLI, AWS credentials, AWS account values, or AWS context lookups during the build. The build SHALL type-check, test, bundle the Lambda handler, and synthesise a deployable CDK cloud assembly containing the Lambda assets.

#### Scenario: Factory build without AWS access
- **WHEN** Factory runs the configured build in the `node22` image without AWS credentials
- **THEN** the build succeeds and produces `cdk.out/` with the application template and Lambda asset, without performing AWS lookups.

### Requirement: Artifact-only Factory deployment
The project SHALL provide a version-1 `factory/deploy.yaml` whose deploy step can run from the unpacked artifacts in an empty directory with no repository checkout and no package installation. The artifacts SHALL contain the CDK cloud assembly and the local CDK CLI runtime needed by the configured deploy command, and the deploy command SHALL use `cdk deploy --app cdk.out` with approval prompts disabled.

#### Scenario: Deploy from Factory artifacts
- **WHEN** Factory unpacks the configured artifacts and runs the production deploy command with its deploy-role credentials
- **THEN** CDK deploys the synthesised application without fetching source or installing dependencies.

### Requirement: Production custom domain and HTTPS routing
The CDK application SHALL provide a regional ACM TLS certificate, API Gateway custom domain, DNS validation, and Route 53 alias record for `jira-mcp.taitopilvi.app`, using explicitly configured attributes of the existing active public Route 53 hosted zone explicitly confirmed as authoritative for that hostname, never context lookups. The hosted-zone name is expected to be `taitopilvi.app`; the hosted-zone ID SHALL be the explicitly confirmed ID, with `Z02981463O900APNVEBFN` treated only as the current configured candidate and not as a confirmed zone for `.app`. Before production release, explicit confirmation SHALL establish the zone's correct ID and name, active public status, account, and parent nameserver delegation to that zone. The certificate's DNS validation records SHALL be created in that confirmed authoritative public hosted zone by CloudFormation/ACM during deployment. Documentation SHALL identify corrected-zone/delegation confirmation and CAA authorization for Amazon as separate external release prerequisites. Acceptable CAA state for `jira-mcp.taitopilvi.app` and its applicable parents is no applicable CAA records or authorization including `amazon.com`, with other Amazon-issued CA identifiers accepted only if verified. Synthesis SHALL NOT be treated as proof of live DNS, delegation, or CAA state. The HTTP API SHALL expose `ANY /mcp` and `GET /health`, preserve the existing CORS configuration, and provide the corrected MCP and health URLs as stack outputs.

#### Scenario: MCP endpoint uses the corrected address
- **WHEN** the production deployment is complete
- **THEN** MCP clients can connect to `https://jira-mcp.taitopilvi.app/mcp` through the TLS custom domain.

#### Scenario: Release waits for corrected zone and delegation confirmation
- **WHEN** the corrected zone ID/name, active public status, account, or parent nameserver delegation has not been explicitly confirmed for `taitopilvi.app`, or the configured zone is not confirmed as authoritative
- **THEN** the change is not merged for a production release, the custom domain and smoke-test URL remain the corrected `.app` values, and no execute-api fallback is used.

#### Scenario: Release waits for corrected CAA confirmation
- **WHEN** the corrected zone and delegation are confirmed but CAA authorization for `jira-mcp.taitopilvi.app` and its applicable parents has not been explicitly confirmed, or an applicable CAA policy excludes Amazon
- **THEN** the change is not merged for a production release and no execute-api fallback is used.

#### Scenario: Certificate validation completes during the Factory release
- **WHEN** Factory deploys after both the corrected authoritative zone/delegation and CAA authorization for Amazon have been explicitly confirmed and configured
- **THEN** CloudFormation/ACM creates the DNS validation record in that confirmed zone, ACM issues the certificate for `jira-mcp.taitopilvi.app`, the custom domain becomes available, and the stack reaches `CREATE_COMPLETE` without rollback.

#### Scenario: DNS and certificate resources are synthesised offline
- **WHEN** the CDK application is synthesised without AWS credentials or account environment values after the confirmed hosted-zone attributes are configured
- **THEN** the template contains the `.app` certificate with DNS validation targeting the confirmed hosted-zone ID, the custom domain, the alias record in that zone, and the required `.app` outputs, with no lookup context and no claim about live DNS, delegation, or CAA state.

### Requirement: Runtime configuration and public health
The deployed Lambda SHALL preserve Node.js 22, arm64, and the existing timeout, memory and source-map settings. It SHALL be configured only with non-secret values: `JIRA_BASE_URL`, `PUBLIC_BASE_URL`, the OAuth table name, the Tempo authorize and token URLs, the name of the Secrets Manager secret `jira-mcp/oauth`, and, only when `infra/config.ts` gives a value, `WORKLOG_INSTRUCTIONS` with the MCP worklog instructions text. That secret holds the Atlassian and Tempo OAuth app credentials; the stack imports it by name and never creates or embeds it, and the function may only read it. `GET /health` SHALL return HTTP 200 with JSON status `ok` without credentials and without reading the table or secret. Factory's production smoke command SHALL test `https://jira-mcp.taitopilvi.app/health`.

#### Scenario: Public health check
- **WHEN** an unauthenticated client sends `GET https://jira-mcp.taitopilvi.app/health`
- **THEN** the response is HTTP 200 and reports `{"status":"ok"}`.

#### Scenario: No secrets in configuration
- **WHEN** the stack and deployment configuration are inspected
- **THEN** they contain no OAuth client secret, Tempo token, Jira token or user email; OAuth app credentials are referenced only by the secret name.

#### Scenario: No worklog instructions override configured
- **WHEN** `infra/config.ts` gives no worklog instructions and the stack is synthesised
- **THEN** the function's environment has no `WORKLOG_INSTRUCTIONS` variable, so the server's built-in default applies.

#### Scenario: Worklog instructions override configured
- **WHEN** `infra/config.ts` gives a worklog instructions text and the stack is synthesised
- **THEN** the function's environment has `WORKLOG_INSTRUCTIONS` set to that text.

### Requirement: Production cost attribution
Every taggable AWS resource created for the application SHALL carry the cost allocation tag `factory:project` with value `prj_3d7a81bd`.

#### Scenario: Synthesised resources are tagged
- **WHEN** the production cloud assembly is inspected
- **THEN** all application resources that support tags include `factory:project=prj_3d7a81bd`.

### Requirement: OAuth routes and state storage
The HTTP API SHALL route `GET /`, `ANY /mcp`, `GET /health`, `GET /.well-known/oauth-protected-resource`, `GET /.well-known/oauth-protected-resource/mcp`, `GET /.well-known/oauth-authorization-server`, `GET`/`POST /authorize`, `POST /register`, `POST /token`, `GET /oauth/callback/atlassian` and `GET /oauth/callback/tempo` to the function. CORS SHALL allow the `authorization`, `content-type`, `mcp-protocol-version` and `mcp-session-id` headers and expose `www-authenticate`. OAuth state SHALL be kept in an on-demand, encrypted-at-rest DynamoDB table whose items expire through a `ttl` attribute. The stack SHALL output the two OAuth callback URLs.

#### Scenario: Synthesised OAuth infrastructure
- **WHEN** the CDK application is synthesised offline
- **THEN** the template contains the routes, CORS settings, the TTL-enabled encrypted table, a read grant on the imported `jira-mcp/oauth` secret, the callback-URL output, and the project tag on every taggable resource

#### Scenario: Root route for the index page
- **WHEN** the CDK application is synthesised offline
- **THEN** the HTTP API has a `GET /` route to the function
