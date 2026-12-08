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

Production runs at `https://jira-mcp.taitopilvi.apps`:

- MCP: `https://jira-mcp.taitopilvi.apps/mcp`
- Health (no credentials needed): `https://jira-mcp.taitopilvi.apps/health`, which returns `{"status":"ok"}`

Configure your MCP client with the MCP URL and send your personal credentials in these headers:

- `X-Tempo-Token`: your Tempo API token.
- `X-Jira-Email` and `X-Jira-Token`: your Atlassian account email and API token.

Requests missing any of these headers are rejected with 401. The tools and the credential headers are the same as before the move to the new address.

The server forwards your credentials to Tempo and Jira, so every call runs with your own permissions. The Jira site URL is the non-secret `JIRA_BASE_URL` setting, `https://taitopilvi.atlassian.net`, configured in `infra/config.ts`. A basic client entry commonly looks like:

```json
{
  "mcpServers": {
    "tempo": {
      "url": "https://jira-mcp.taitopilvi.apps/mcp",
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

The infrastructure is an AWS CDK application in `infra/` (stack `jira-mcp`, account `729867313907`, region `eu-north-1`). It creates the Node.js 22 arm64 Lambda, the HTTP API (`ANY /mcp`, `GET /health`), a DNS-validated regional ACM certificate, the API Gateway custom domain, and a Route 53 alias record for `jira-mcp.taitopilvi.apps`. Every resource is tagged `factory:project=prj_3d7a81bd`.

DNS uses the existing public hosted zone `taitopilvi.apps` (ID `Z02981463O900APNVEBFN`). Both values are set explicitly in `infra/config.ts`; the stack never looks the zone up, so it synthesises without AWS access. If the zone changes, update those values.

Releases are managed by Software Factory as described in `factory/deploy.yaml`: after a merge, Factory runs `npm ci && npm run build`, ships `cdk.out/` and `node_modules/` as artifacts, runs `cdk deploy --app cdk.out` with approval prompts disabled, and smoke-tests `https://jira-mcp.taitopilvi.apps/health`. If the smoke test does not pass within 300 seconds, Factory redeploys the previous build. Nobody deploys by hand.

The previous SAM deployment (stack `tempo-mcp`, `https://tempo.mcp.bots.taitopilvi.net`) is not managed by this repository any more. It keeps running unchanged until it is decommissioned separately.

## Security and operational notes

- Caller credentials from `X-Tempo-Token`, `X-Jira-Email`, and `X-Jira-Token` are forwarded to Tempo and Jira for that request only; they are not stored or cached.
- The endpoint has no separate API key. The server holds no credentials of its own, so a caller can only do what their own Tempo and Jira tokens allow. Invalid tokens are rejected by Tempo or Jira, not by this server.
- Give personal Tempo and Jira tokens only the scopes they need and rotate them regularly.
- Tempo may rate-limit large reads. Keep summary date ranges reasonably small; the implementation follows pagination links and reports Tempo errors to the MCP caller.
