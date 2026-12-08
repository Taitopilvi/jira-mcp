# Tempo MCP

A stateless, serverless MCP server for Tempo Timesheets. It runs on AWS Lambda behind API Gateway and exposes seven tools:

- `get_issues` searches Jira by issue key or summary and returns issue ID/key mappings.
- `get_users` searches Jira users and returns display-name/email-to-account-ID mappings.
- `create_worklog` creates a Tempo worklog for a Jira issue.
- `update_worklog` updates selected fields of an existing worklog while preserving the rest.
- `delete_worklog` permanently deletes a worklog after explicit confirmation.
- `get_worklogs` fetches individual worklogs—including Jira issue keys, descriptions, authors, time, billable time, and attributes—for a date range.
- `summarize_worklogs` fetches a date range and totals worklogs by issue, author, or day.

The endpoint supports current MCP Streamable HTTP plus the stateless 2025-era protocol. Responses are JSON-only, which is a good fit for API Gateway/Lambda; long-lived MCP subscriptions and server notifications are intentionally not supported.

## Endpoint

Production runs at `https://jira-mcp.taitopilvi.app`:

- MCP: `https://jira-mcp.taitopilvi.app/mcp`
- Health (no credentials needed): `https://jira-mcp.taitopilvi.app/health`, which returns `{"status":"ok"}`

Configure your MCP client with the MCP URL and send your personal credentials in these headers:

- `X-Tempo-Token`: your Tempo API token.
- `X-Jira-Email` and `X-Jira-Token`: your Atlassian account email and API token.

Requests missing any of these headers are rejected with 401. The tools and the credential headers are the same as before the move to the new address.

The server forwards your credentials to Tempo and Jira, so every call runs with your own permissions. The Jira site URL is the non-secret `JIRA_BASE_URL` setting, `https://taitopilvi.atlassian.net`, configured in `infra/config.ts`. A basic client entry commonly looks like:

```json
{
  "mcpServers": {
    "tempo": {
      "url": "https://jira-mcp.taitopilvi.app/mcp",
      "headers": {
        "X-Tempo-Token": "YOUR_TEMPO_API_TOKEN",
        "X-Jira-Email": "you@example.com",
        "X-Jira-Token": "YOUR_ATLASSIAN_API_TOKEN"
      }
    }
  }
}
```

Exact client configuration syntax varies by MCP host.

For a scoped Jira API token, user lookup needs the existing user-read scopes. Issue search and worklog issue-key enrichment need `read:issue-details:jira`, `read:field.default-value:jira`, `read:field.option:jira`, and `read:field:jira`. The Jira account must also be able to browse the projects whose issues should appear.

## Development

Requires Node.js 22+. No AWS credentials or SAM CLI are needed.

```sh
npm ci
npm run verify   # format check, lint, type-check, dependency rules, tests
npm run build    # type-check, bundle the Lambda with esbuild, test, and `cdk synth` to cdk.out/
```

Tests cover the MCP tools, credential handling, pagination and summary calculations without contacting Tempo or Jira, and synthesise the CDK stack offline.

## Infrastructure and releases

The infrastructure is an AWS CDK application in `infra/` (stack `jira-mcp`, account `729867313907`, region `eu-north-1`). It creates the Node.js 22 arm64 Lambda, the HTTP API (`ANY /mcp`, `GET /health`), a DNS-validated regional ACM certificate, the API Gateway custom domain, and a Route 53 alias record for `jira-mcp.taitopilvi.app`. Every resource is tagged `factory:project=prj_3d7a81bd`.

### DNS and certificate validation

The configured hosted zone is `taitopilvi.app` with ID `Z02981463O900APNVEBFN` in account `729867313907`. Both values are set explicitly in `infra/config.ts`; the stack never looks the zone up, so it synthesises without AWS access. If the zone changes, update those values.

The certificate uses CDK's `CertificateValidation.fromDns(zone)`: during deployment, CloudFormation/ACM creates the DNS validation record in that same zone, which also holds the alias record. No validation records are created by hand.

Earlier answers about the superseded `taitopilvi.apps` name are not evidence for `taitopilvi.app`. The zone name, ID and account above were explicitly confirmed for `taitopilvi.app`. Tests and `cdk synth` only show that these configured values are used consistently. They do not prove live DNS, delegation or CAA state. A production release needs two separate external prerequisites to be explicitly confirmed by the DNS owner:

1. **Hosted zone and delegation:** the zone is the active public hosted zone for `taitopilvi.app` in account `729867313907`, and the parent nameservers delegate to it.
2. **CAA:** no CAA policy for `jira-mcp.taitopilvi.app` or its parents excludes Amazon. Either there are no applicable CAA records or they authorize `amazon.com`. Other Amazon-issued CA identifiers count only if verified.

Until both are confirmed, the release stays blocked. The custom domain is not replaced with the default execute-api URL.

Recorded answers from the change review (CHG-2), confirmed on 2026-12-08 for the corrected `.app` name:

- **Hosted zone:** `Z02981463O900APNVEBFN` is the active public hosted zone for `taitopilvi.app` (`taitopilvi.app.`) in account `729867313907`, and the only `taitopilvi.app` zone in that account. Route 53 lists its nameservers as `ns-865.awsdns-44.net`, `ns-1931.awsdns-49.co.uk`, `ns-1245.awsdns-27.org` and `ns-374.awsdns-46.com`.
- **Delegation:** public delegation to this zone is shown by ACM having issued a DNS-validated certificate for `device-budget.taitopilvi.app` (account `729867313907`, `eu-north-1`) through validation records in this zone.
- **CAA:** the `taitopilvi.app` zone has no CAA records, so none apply to `jira-mcp.taitopilvi.app` or `taitopilvi.app`. The issued `device-budget.taitopilvi.app` certificate shows that the CAA policy that does apply (`.app`) allows Amazon. CAA for `jira-mcp.taitopilvi.app` and its parent domains allows Amazon.

These answers come from checks against the AWS account and ACM, not from repository tests or `cdk synth`. The release itself is still the end-to-end check.

Releases are managed by Software Factory as described in `factory/deploy.yaml`: after a merge, Factory runs `npm ci && npm run build`, ships `cdk.out/` and `node_modules/` as artifacts, runs `cdk deploy --app cdk.out` with approval prompts disabled, and smoke-tests `https://jira-mcp.taitopilvi.app/health`. If the smoke test does not pass within 300 seconds, Factory redeploys the previous build. Nobody deploys by hand.

The previous SAM deployment (stack `tempo-mcp`, `https://tempo.mcp.bots.taitopilvi.net`) is not managed by this repository any more. It keeps running unchanged until it is decommissioned separately.

## Security and operational notes

- Caller credentials from `X-Tempo-Token`, `X-Jira-Email`, and `X-Jira-Token` are forwarded to Tempo and Jira for that request only; they are not stored or cached.
- The endpoint has no separate API key. The server holds no credentials of its own, so a caller can only do what their own Tempo and Jira tokens allow. Invalid tokens are rejected by Tempo or Jira, not by this server.
- Give personal Tempo and Jira tokens only the scopes they need and rotate them regularly.
- Tempo may rate-limit large reads. Keep summary date ranges reasonably small; the implementation follows pagination links and reports Tempo errors to the MCP caller.
