---
id: CHG-2
title: Fix ACM certificate validation in deployment
project: prj_3d7a81bd
status: Implementing
revision: 34
tier_floor: 1
capabilities: []
requested_by: b00c692c-8051-7061-a3fd-47f37e5c81e4
models:
  implementation: opus
  review: opus
---

## Intent
Maintainers of `Taitopilvi/jira-mcp` need the Factory production release to complete for the intended public hostname `https://jira-mcp.taitopilvi.app`. The person explicitly corrected the domain from `taitopilvi.apps` to `taitopilvi.app`; all certificate, DNS, endpoint, smoke-test, documentation, and rollout references must use the corrected name. The existing release failed ACM validation, and the `.apps`/`.app` mismatch may explain that failure, but it is not a definitive root cause until the zone facts for the corrected name are confirmed.

This change corrects the CDK and deployment configuration, tests, and documentation while retaining the supported `CertificateValidation.fromDns(zone)` path with explicit hosted-zone attributes. The earlier hosted-zone and delegation answers were explicitly about the superseded `taitopilvi.apps` name and do not prove anything for `taitopilvi.app`. The current zone ID `Z02981463O900APNVEBFN` therefore remains only a configured candidate until it is confirmed for the corrected domain.

Before production merge/release, two external prerequisites must be satisfied: confirm whether that ID identifies the active public hosted zone for `taitopilvi.app` in account `729867313907`, with parent nameservers delegated to it, or supply the correct zone ID/name and delegation facts; and explicitly confirm that no CAA policy applicable to `jira-mcp.taitopilvi.app` or its parents excludes Amazon. Repository synthesis cannot prove live DNS, delegation, or CAA state. Until both prerequisites are resolved, the release remains blocked; replacing the custom domain with the default execute-api URL is explicitly rejected.

## Scope
- Correct the intended public hostname to `jira-mcp.taitopilvi.app` and the expected hosted-zone name to `taitopilvi.app` consistently in the CDK configuration, certificate/custom domain, endpoint outputs, `factory/deploy.yaml` smoke test, tests, README, and release verification. Leave the independent old SAM hostname `tempo.mcp.bots.taitopilvi.net` unchanged.
- Reopen the hosted-zone and delegation prerequisite for the corrected domain. Treat `Z02981463O900APNVEBFN` only as the current configured value: explicitly confirm whether it is the active public hosted zone for `taitopilvi.app` in account `729867313907`, with parent nameservers delegated to it, or obtain the correct zone ID/name. Do not invent a zone mapping or carry over the earlier `.apps` confirmation as proof for `.app`.
- Once the corrected zone facts are confirmed, configure the existing public zone by explicit hosted-zone attributes, keep `CertificateValidation.fromDns(zone)`, and ensure both ACM DNS validation and the alias record target that same authoritative zone. CloudFormation/ACM creates the validation records during deployment; synthesis remains environment-agnostic and lookup-free.
- Require separate, explicit CAA confirmation for the corrected certificate name `jira-mcp.taitopilvi.app` and its applicable parents before the production merge/release. Acceptable state is no applicable CAA records or authorization including `amazon.com`; other Amazon-issued CA identifiers are acceptable only if verified. Do not treat the earlier "I guess it allows" answer or repository tests as confirmation.
- Update synthesis, deployment, and documentation tests so they assert the corrected hostname and confirmed zone inputs, the supported CloudFormation/ACM validation path, the two external release prerequisites, and the unchanged application/deployment invariants without claiming to prove live DNS.
- Preserve the offline Node.js 22 build, artifact-only CDK deployment, `factory:project=prj_3d7a81bd` tags, caller-supplied credential model, HTTP API routes, CORS, runtime configuration, and absence of application-held secrets. Change the custom-domain smoke contract to `https://jira-mcp.taitopilvi.app/health`.
- Verify through the normal Factory release only after the corrected-zone/delegation and CAA gates are satisfied: certificate issued, stack deployment complete, corrected `/health` and `/mcp` reachable, and the configured smoke test passing. If these external prerequisites cannot be resolved promptly, leave the release blocked rather than changing the endpoint.

## Out of scope
- Changes to the seven MCP tools, Jira/Tempo request behaviour, credential headers, or the caller-supplied credential model; no application-held secrets are introduced.
- Treating the hosted-zone ID, public-zone status, account, or parent delegation previously confirmed for `taitopilvi.apps` as confirmation for `taitopilvi.app`.
- Manual Route 53/ACM console changes, manual `cdk deploy`/`sam deploy`, manual rollback, or manually retrieving and installing validation records outside the deployment. Corrected-zone, delegation, and CAA work by the DNS owner is an external release prerequisite, not an unrecorded implementation action.
- Replacing the supported CDK/ACM DNS-validation mechanism with deprecated certificate constructs, custom resources, or a general cross-account/shared-DNS framework.
- Registering a domain, creating a hosted zone, moving the parent/domain registration into account `729867313907`, or building parent-zone delegation infrastructure. The change uses the existing zone only after its corrected facts are confirmed; otherwise the release stays blocked.
- Replacing, migrating, or decommissioning the old SAM stack `tempo-mcp`, its certificate, or `tempo.mcp.bots.taitopilvi.net`.
- Adding staging environments, approval gates, or a different production hostname beyond the explicit correction to `jira-mcp.taitopilvi.app`.
- Temporarily removing the custom domain, deploying only the default execute-api endpoint, or changing the smoke test to that endpoint. This fallback is explicitly rejected: if DNS cannot be resolved promptly, the release remains blocked.

## Decisions
- **Which models should implement and review this change?** Keep `implementation: opus` and `review: opus`. *Reason:* this changes production deployment, DNS and certificate infrastructure; a wrong assumption can roll back the public endpoint, so the diagnosis and the diff need careful review.
- **Which domain and public hostname are intended?** The domain is `taitopilvi.app`, and the production hostname is `jira-mcp.taitopilvi.app`; the earlier `taitopilvi.apps` wording was a mistake. *Reason:* this is the person's explicit correction. The certificate, expected zone name, alias, endpoint outputs, health/smoke URLs, tests, documentation, and rollout must follow the corrected name. The independent SAM hostname `tempo.mcp.bots.taitopilvi.net` remains untouched.
- **What does the repository currently show?** `infra/config.ts` still configures `jira-mcp.taitopilvi.apps`, hosted-zone name `taitopilvi.apps`, and zone ID `Z02981463O900APNVEBFN`; `infra/stack.ts` uses explicit hosted-zone attributes and `CertificateValidation.fromDns(zone)`. The `.apps`/`.app` mismatch may explain the failed ACM validation, but the repository and supplied log do not establish a definitive root cause for the corrected domain. *Reason:* the supported CDK mechanism is present, while the intended name and confirmed live DNS facts were not aligned; synthesis cannot prove live DNS state.
- **Do the earlier hosted-zone and delegation answers apply to `taitopilvi.app`?** No. They established facts only for the superseded `taitopilvi.apps` name and must not be carried over as confirmed facts for `.app`. *Reason:* the person explicitly scoped those answers to `.apps` before correcting the domain. The old zone ID remains visible only as the current configured candidate requiring confirmation or replacement.
- **Which hosted zone is authoritative for `jira-mcp.taitopilvi.app`?** Confirmed (2026-12-08): `Z02981463O900APNVEBFN` is the active public hosted zone `taitopilvi.app.` in account `729867313907` (Route 53 `get-hosted-zone`: public, nameservers `ns-865.awsdns-44.net`, `ns-1931.awsdns-49.co.uk`, `ns-1245.awsdns-27.org`, `ns-374.awsdns-46.com`; the only `taitopilvi.app` zone in the account). Public delegation to it is shown by ACM having issued the certificate for `device-budget.taitopilvi.app` (account `729867313907`, eu-north-1) through DNS validation records in this zone. *Reason:* the person asked for the facts to be checked; `infra/config.ts` already uses this ID and name.
- **Does CAA allow ACM to issue for the corrected name?** Confirmed (2026-12-08): the `taitopilvi.app` zone has no CAA records, so none apply to `jira-mcp.taitopilvi.app` or `taitopilvi.app`, and the issued ACM certificate for `device-budget.taitopilvi.app` shows that the CAA policy that does apply (`.app`) allows Amazon. *Reason:* the same CAA lookup applies to every name under `taitopilvi.app`.
- **Should the fix replace the ACM/CDK certificate mechanism?** No. Keep the supported CDK DNS-validation path and correct the configured hostname/zone only from explicit answers. *Reason:* swapping constructs cannot repair an incorrect or unauthorized DNS configuration and would add risk without addressing the validation dependency.
- **How must the fix respect Factory's deployment contract?** The build stays offline (`npm ci && npm run build`, no AWS credentials, account values, or context lookups), deployment continues to consume only `cdk.out/` and `node_modules/` via `cdk deploy --app cdk.out`, and no manual deployment or rollback step is added. The production smoke URL becomes `https://jira-mcp.taitopilvi.app/health`. Runtime secrets stay in AWS, and every taggable resource keeps `factory:project=prj_3d7a81bd`. *Reason:* these are existing `service-deployment` requirements and are not the cause of the certificate failure.
- **What if the corrected DNS prerequisites cannot be satisfied promptly?** Keep the release blocked. Explicitly reject temporarily removing the custom domain or smoke-testing the default execute-api URL. *Reason:* the person rejected that fallback; silently changing the public endpoint would weaken the release contract and hide the DNS problem rather than fix it.

## Context
- explicit correction from the person: the intended domain is `taitopilvi.app`, not `taitopilvi.apps`; the intended production hostname is `jira-mcp.taitopilvi.app`. This correction supersedes the earlier DNS context and requires new confirmation for the corrected name.
- repo: `infra/config.ts` — currently contains the superseded `DOMAIN_NAME = jira-mcp.taitopilvi.apps`, `HOSTED_ZONE_NAME = taitopilvi.apps`, and `HOSTED_ZONE_ID = Z02981463O900APNVEBFN`. The hostname must be corrected and the zone name is expected to be `taitopilvi.app`, but the ID is only a candidate until explicitly confirmed or replaced for the corrected domain. The project tag remains `factory:project=prj_3d7a81bd`.
- corrected-zone prerequisite: answered in Decisions; `Z02981463O900APNVEBFN` is the active public `taitopilvi.app` zone in account `729867313907`, publicly delegated (evidence: issued ACM certificate for `device-budget.taitopilvi.app` validated through it). Earlier answers for `taitopilvi.apps` are historical only.
- corrected-CAA prerequisite: answered in Decisions; the zone has no CAA records and ACM has issued a certificate under `taitopilvi.app`, so CAA allows Amazon.
- repo: `infra/stack.ts` — `JiraMcpStack` imports a zone through explicit `HostedZone.fromHostedZoneAttributes`, creates the certificate with `CertificateValidation.fromDns(zone)`, creates the regional API Gateway custom domain and alias `ARecord`, and outputs MCP/health URLs. Comments and examples still use `.apps`. Once the corrected zone attributes are confirmed, both DNS validation and the alias must target that zone; CloudFormation/ACM creates the validation record during deployment.
- repo: `infra/build-app.ts` and `infra/app.ts` — construct the environment-agnostic CDK app and apply the project tag; `cdk.json` runs `npx tsx infra/app.ts`. No AWS lookup or environment account is needed at synthesis.
- repo: `test/stack.test.ts` — currently asserts the superseded `.apps` certificate/domain/alias/outputs and candidate zone ID, plus routes, CORS, unchanged runtime/credential invariants, no lookups, and project tags. Update the domain and zone assertions to the corrected, explicitly confirmed inputs while retaining those invariants.
- repo: `test/synth.integration.test.ts` — proves offline synthesis with AWS environment values removed and that only `cdk.out/` plus `node_modules/` are needed to run the CDK CLI in an otherwise empty deploy directory. It cannot prove live zone or CAA state.
- repo: `test/deploy-config.test.ts` and `factory/deploy.yaml` — currently pin the version-1 offline build, artifacts `[cdk.out/, node_modules/]`, artifact-only `cdk deploy --app cdk.out`, and the superseded `https://jira-mcp.taitopilvi.apps/health` smoke URL with a 300-second timeout. The smoke contract must change to `https://jira-mcp.taitopilvi.app/health`; no execute-api fallback is permitted.
- repo: `test/docs.test.ts` and `README.md` — currently document `.apps` endpoints, the `.apps` zone name, and the candidate ID. They must describe the corrected hostname, distinguish configured values from explicitly confirmed live DNS facts, document the CloudFormation/ACM validation path and both release prerequisites, and retain the unmanaged old SAM endpoint without adding manual deployment instructions.
- spec: `factory/specs/service-deployment/spec.md` — `Production custom domain and HTTPS routing` must change to the corrected hostname and confirmed-zone prerequisites; `Runtime configuration and public health` must change its Factory smoke URL to `.app`. `Offline CDK build`, `Artifact-only Factory deployment`, and `Production cost attribution` remain satisfied.
- archive: `factory/changes/archive/2026-12-08-CHG-1-generate-specs-and-deploy-jira-mcptait/change.md` — introduced the CDK/Factory release and left hosted-zone input open. This change corrects the intended domain and must not inherit that archive's `.apps` endpoint as the desired production address.
- deployment contract: account `729867313907`, region `eu-north-1`, `factory:project=prj_3d7a81bd`, offline build without AWS credentials/lookups, deployment from unpacked artifacts with CDK bootstrap-role credentials, and automatic rollback/redeployment behaviour when the smoke test does not pass.
- independent endpoint: `https://tempo.mcp.bots.taitopilvi.net` belongs to the old SAM deployment and is neither migrated nor decommissioned by this change.

## Requirements
### service-deployment

#### MODIFIED Requirement: Production custom domain and HTTPS routing

The CDK application SHALL provide a regional ACM TLS certificate, API Gateway custom domain, DNS validation, and Route 53 alias record for `jira-mcp.taitopilvi.app`, using explicitly configured attributes of the existing active public Route 53 hosted zone explicitly confirmed as authoritative for that hostname, never context lookups. The hosted-zone name is expected to be `taitopilvi.app`; the hosted-zone ID SHALL be the explicitly confirmed ID, with `Z02981463O900APNVEBFN` treated only as the current configured candidate and not as a confirmed zone for `.app`. Before production release, explicit confirmation SHALL establish the zone's correct ID and name, active public status, account, and parent nameserver delegation to that zone. The certificate's DNS validation records SHALL be created in that confirmed authoritative public hosted zone by CloudFormation/ACM during deployment. Documentation SHALL identify corrected-zone/delegation confirmation and CAA authorization for Amazon as separate external release prerequisites. Acceptable CAA state for `jira-mcp.taitopilvi.app` and its applicable parents is no applicable CAA records or authorization including `amazon.com`, with other Amazon-issued CA identifiers accepted only if verified. Synthesis SHALL NOT be treated as proof of live DNS, delegation, or CAA state. The HTTP API SHALL expose `ANY /mcp` and `GET /health`, preserve the existing CORS configuration, and provide the corrected MCP and health URLs as stack outputs.

##### Scenario: MCP endpoint uses the corrected address

- **WHEN** the production deployment is complete
- **THEN** MCP clients can connect to `https://jira-mcp.taitopilvi.app/mcp` through the TLS custom domain.

##### Scenario: Release waits for corrected zone and delegation confirmation

- **WHEN** the corrected zone ID/name, active public status, account, or parent nameserver delegation has not been explicitly confirmed for `taitopilvi.app`, or the configured zone is not confirmed as authoritative
- **THEN** the change is not merged for a production release, the custom domain and smoke-test URL remain the corrected `.app` values, and no execute-api fallback is used.

##### Scenario: Release waits for corrected CAA confirmation

- **WHEN** the corrected zone and delegation are confirmed but CAA authorization for `jira-mcp.taitopilvi.app` and its applicable parents has not been explicitly confirmed, or an applicable CAA policy excludes Amazon
- **THEN** the change is not merged for a production release and no execute-api fallback is used.

##### Scenario: Certificate validation completes during the Factory release

- **WHEN** Factory deploys after both the corrected authoritative zone/delegation and CAA authorization for Amazon have been explicitly confirmed and configured
- **THEN** CloudFormation/ACM creates the DNS validation record in that confirmed zone, ACM issues the certificate for `jira-mcp.taitopilvi.app`, the custom domain becomes available, and the stack reaches `CREATE_COMPLETE` without rollback.

##### Scenario: DNS and certificate resources are synthesised offline

- **WHEN** the CDK application is synthesised without AWS credentials or account environment values after the confirmed hosted-zone attributes are configured
- **THEN** the template contains the `.app` certificate with DNS validation targeting the confirmed hosted-zone ID, the custom domain, the alias record in that zone, and the required `.app` outputs, with no lookup context and no claim about live DNS, delegation, or CAA state.

#### MODIFIED Requirement: Runtime configuration and public health

The deployed Lambda SHALL preserve Node.js 22, arm64, the existing timeout/memory/source-map settings, and a non-secret `JIRA_BASE_URL` configuration. `GET /health` SHALL return HTTP 200 with JSON status `ok` without caller credentials. Factory's production smoke command SHALL test `https://jira-mcp.taitopilvi.app/health`.

##### Scenario: Public health check

- **WHEN** an unauthenticated client sends `GET https://jira-mcp.taitopilvi.app/health`
- **THEN** the response is HTTP 200 and reports `{"status":"ok"}`.

##### Scenario: No upstream credentials in configuration

- **WHEN** the stack and deployment configuration are inspected
- **THEN** they contain no Tempo token, Jira token, user email, or other caller secret; the only Jira environment setting is the non-secret base URL.

## Acceptance criteria
- AC-1: Before the production merge, an explicit DNS answer establishes whether `Z02981463O900APNVEBFN` is the active public hosted zone for `taitopilvi.app` in account `729867313907`, with parent nameservers delegated to it, or supplies the correct zone ID/name, public-zone status, account, and delegation. Earlier `.apps` answers are not treated as confirmation for `.app`; if this remains unresolved, the release stays blocked. *Verify:* manual check
- AC-2: `infra/config.ts` sets `DOMAIN_NAME = jira-mcp.taitopilvi.app` and uses the explicitly confirmed hosted-zone ID and name; `infra/stack.ts` retains explicit hosted-zone attributes, `CertificateValidation.fromDns(zone)`, and an alias record in that same zone. The synthesised certificate and custom domain use `.app`, DNS validation targets the confirmed zone ID, the MCP/health outputs use `.app`, and synthesis contains no AWS lookup context. *Verify:* integration test
- AC-3: `npm ci && npm run build` succeeds with AWS credentials/account environment removed, `npm run verify` passes, and `cdk.out/` plus `node_modules/` remain sufficient to run the configured CDK deploy from an otherwise empty directory. *Verify:* integration test
- AC-4: Synthesis tests assert the corrected certificate, custom domain, DNS-validation configuration, alias record, and endpoint outputs; all taggable resources still carry `factory:project=prj_3d7a81bd`, no caller credentials or secrets are introduced, and the HTTP API routes, CORS, Lambda runtime, and runtime configuration are unchanged. *Verify:* integration test
- AC-5: README and documentation tests use `jira-mcp.taitopilvi.app`, distinguish the current configured zone candidate from the explicitly confirmed corrected-zone facts, and document the CloudFormation/ACM validation path plus the separate zone/delegation and CAA prerequisites. They do not present the earlier `.apps` answers or synthesis as proof of live `.app` DNS/CAA state and do not add manual deployment instructions. *Verify:* integration test
- AC-6: `factory/deploy.yaml` remains valid version 1 with the offline Node.js 22 build, `cdk.out/` plus `node_modules/` artifacts, `cdk deploy --app cdk.out`, no secrets or rollback command, and the 300-second `https://jira-mcp.taitopilvi.app/health` smoke test. Deployment configuration tests pin the corrected URL, and no execute-api fallback is introduced. *Verify:* unit test
- AC-7: Before the production merge, CAA authorization for Amazon is explicitly confirmed for `jira-mcp.taitopilvi.app` and its applicable parents: no applicable CAA policy excludes Amazon, with acceptable state being no CAA records or authorization including `amazon.com`; any other Amazon-issued CA identifier is relied on only if verified. If this cannot be confirmed, or CAA excludes Amazon, the release remains blocked and the custom domain and smoke-test URL are unchanged. *Verify:* manual check
- AC-8: A normal Factory production release of the merged change, after AC-1 and AC-7 are satisfied, reaches `CREATE_COMPLETE` with an issued ACM certificate for `jira-mcp.taitopilvi.app`, passes the configured smoke test within 300 seconds, returns HTTP 200 with `{"status":"ok"}` from the corrected `/health`, and allows an MCP client to reach the corrected `/mcp` with the documented credential headers. *Verify:* manual check

## Plan
- [x] 1. Record the explicit `.app` correction and obtain the two missing external answers before production merge: (a) whether `Z02981463O900APNVEBFN` is the active public `taitopilvi.app` zone in account `729867313907` with parent nameservers delegated to it, or the correct zone ID/name, public-zone status, account, and delegation; and (b) whether CAA for `jira-mcp.taitopilvi.app` and applicable parents permits Amazon under the documented rule. Record the answers in Decisions. Do not infer either answer from the superseded `.apps` confirmations, "I guess it allows", or synthesis. If either gate remains unresolved, stop before merge and keep the release blocked; do not use an execute-api fallback. (AC-1, AC-5, AC-7)
- [x] 2. Correct `infra/config.ts` to `DOMAIN_NAME = jira-mcp.taitopilvi.app` and the expected `HOSTED_ZONE_NAME = taitopilvi.app`, and set `HOSTED_ZONE_ID` only to the explicitly confirmed value from step 1 (retaining `Z02981463O900APNVEBFN` only if that answer confirms it for `.app`). Update comments in `infra/config.ts` and `infra/stack.ts`; preserve explicit hosted-zone attributes, `CertificateValidation.fromDns(zone)`, the alias in the same zone, CloudFormation/ACM-created validation records, environment-agnostic synthesis, routes/CORS, runtime configuration, caller credentials, and project tags. Make no speculative construct or cross-account DNS change. (AC-2, AC-4)
- [x] 3. Update `test/stack.test.ts`, `test/synth.integration.test.ts`, `test/docs.test.ts`, `test/deploy-config.test.ts`, README, and `factory/deploy.yaml` for `jira-mcp.taitopilvi.app`, the confirmed corrected zone inputs, and smoke URL `https://jira-mcp.taitopilvi.app/health`. Pin the certificate/custom domain/DNS validation/alias/outputs, no lookup context, offline artifact sufficiency, unchanged API/tag/secret invariants, CloudFormation/ACM validation path, and separate zone/delegation and CAA prerequisites. Ensure documentation does not carry `.apps` facts over to `.app` or claim tests prove live DNS. (AC-2, AC-3, AC-4, AC-5, AC-6)
- [x] 4. Run `npm run verify` and `npm ci && npm run build` with AWS credentials and account environment variables removed, then run the existing empty-directory artifact test (`cdk ls --app cdk.out` using only `cdk.out/` and `node_modules/`). Inspect the synthesised template for the corrected `.app` names and confirmed zone ID and verify the Factory smoke configuration matches the health output. These checks prove build/deploy consistency only, not live delegation or CAA; the release itself is checked against AC-8 after the merge (Rollout). (AC-2, AC-3, AC-4, AC-5, AC-6, AC-8)

## Risk
The principal risk is now explicit uncertainty for the corrected `.app` domain, not a proven DNS root cause. The `.apps`/`.app` mismatch may explain the failed ACM validation, but the hosted-zone ID, public-zone status, account, and parent delegation previously discussed for `.apps` cannot be assumed for `taitopilvi.app`. If the configured zone is not authoritative, or the deployment cannot create the validation record there, ACM validation will still fail and the release will roll back. A separate applicable CAA policy that excludes Amazon would also prevent issuance.

Repository tests and offline synthesis can prove that the corrected hostname and explicitly configured zone attributes are used consistently and that no lookup is attempted; they cannot prove the active public zone, parent delegation, validation-record creation, or live CAA state. The normal Factory release remains the end-to-end test after both external gates and can incur a long ACM wait and full stack rollback if the external facts are wrong.

There is no previous successful Factory stack for this custom domain to restore, so the corrected public endpoint remains unavailable until the first successful release. The old SAM endpoint is independent and must not be touched. There is no execute-api fallback: if the corrected DNS prerequisites cannot be resolved promptly, the release stays blocked.

The deployment contract narrows the implementation: no AWS lookup or account-dependent synthesis at build time, no checkout or install at deploy time, no application-held secrets, and no manual DNS/deployment step. Runtime credentials, MCP behaviour, routes/CORS, runtime configuration, and project tagging must not regress while correcting the stack.

The change retains tier floor 1 because it modifies and verifies production DNS/TLS infrastructure and the only production release path.

## Rollout
The release checks below were Plan steps 5 and 6; they happen at and after the merge, so they are not implementation steps. AC-8 is checked after the release.

Before production merge, record explicit answers for the corrected domain. First confirm whether `Z02981463O900APNVEBFN` is the active public hosted zone for `taitopilvi.app` in account `729867313907`, with parent nameservers delegated to it, or record the correct zone ID/name, public-zone status, account, and delegation. The earlier `.apps` answers are not sufficient. Then separately confirm CAA for `jira-mcp.taitopilvi.app` and applicable parents: no applicable CAA records or authorization including `amazon.com`; any other Amazon-issued CA identifier may be relied on only if verified. "I guess it allows" is not sufficient. If either gate remains unresolved, do not merge and keep the release blocked. Any correction by the DNS owner is an external prerequisite, not a manual step performed by this change.

Release only through the normal Software Factory merge flow after both gates. Factory builds offline, deploys `jira-mcp` from `cdk.out/`, and smoke-tests `https://jira-mcp.taitopilvi.app/health` for up to 300 seconds. Watch the certificate and stack events: success means the validation record was created in the confirmed authoritative zone, the certificate was issued for `jira-mcp.taitopilvi.app`, the stack reached `CREATE_COMPLETE`, and the smoke test passed. Also verify the corrected `/health` returns HTTP 200 with `{"status":"ok"}` and corrected `/mcp` accepts a client using the documented credential headers.

If validation or smoke testing fails, let Factory perform its configured rollback/redeployment behaviour. Capture the CloudFormation/ACM failure reason and Route 53 validation-record state, then resolve the evidenced DNS issue before another normal release; do not switch the custom domain or smoke test to the execute-api URL and do not make manual console/deployment changes.

The existing SAM endpoint `https://tempo.mcp.bots.taitopilvi.net` remains independent and is not migrated or decommissioned by this change.
