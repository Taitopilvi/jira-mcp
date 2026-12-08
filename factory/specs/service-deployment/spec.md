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
The CDK application SHALL provide a regional ACM TLS certificate, API Gateway custom domain, DNS validation, and Route 53 alias record for `jira-mcp.taitopilvi.apps`, using explicitly configured hosted-zone attributes rather than lookups. The HTTP API SHALL expose `ANY /mcp` and `GET /health`, preserve the existing CORS configuration, and provide the new MCP and health URLs as stack outputs.

#### Scenario: MCP endpoint uses the new address
- **WHEN** the production deployment is complete
- **THEN** MCP clients can connect to `https://jira-mcp.taitopilvi.apps/mcp` through the TLS custom domain.

#### Scenario: DNS and certificate resources are synthesised
- **WHEN** the CDK application is synthesised without AWS credentials
- **THEN** the template contains the certificate, custom domain, validation/alias records, and required outputs using the supplied hosted-zone attributes, with no lookup context.

### Requirement: Runtime configuration and public health
The deployed Lambda SHALL preserve Node.js 22, arm64, the existing timeout/memory/source-map settings, and a non-secret `JIRA_BASE_URL` configuration. `GET /health` SHALL return HTTP 200 with JSON status `ok` without caller credentials. Factory’s production smoke command SHALL test `https://jira-mcp.taitopilvi.apps/health`.

#### Scenario: Public health check
- **WHEN** an unauthenticated client sends `GET https://jira-mcp.taitopilvi.apps/health`
- **THEN** the response is HTTP 200 and reports `{"status":"ok"}`.

#### Scenario: No upstream credentials in configuration
- **WHEN** the stack and deployment configuration are inspected
- **THEN** they contain no Tempo token, Jira token, user email, or other caller secret; the only Jira environment setting is the non-secret base URL.

### Requirement: Production cost attribution
Every taggable AWS resource created for the application SHALL carry the cost allocation tag `factory:project` with value `prj_3d7a81bd`.

#### Scenario: Synthesised resources are tagged
- **WHEN** the production cloud assembly is inspected
- **THEN** all application resources that support tags include `factory:project=prj_3d7a81bd`.
