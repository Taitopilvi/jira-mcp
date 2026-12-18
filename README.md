# Tempo MCP

A serverless MCP server for Tempo Timesheets and Tempo Planner with OAuth sign-in. It runs on AWS Lambda behind API Gateway and exposes thirteen tools:

- `get_issues` searches Jira by issue key or summary and returns issue ID/key mappings.
- `get_users` searches Jira users and returns display-name/email-to-account-ID mappings.
- `create_worklog` creates a Tempo worklog for a Jira issue.
- `update_worklog` updates selected fields of an existing worklog while preserving the rest. Only worklogs that started within the last 14 days (14 × 24 h before now; start date and time read as UTC, 00:00:00 when there is no start time) can be updated, and the new start must also be within the last 14 days; otherwise the tool returns an error and changes nothing.
- `delete_worklog` permanently deletes a worklog after explicit confirmation. It reads the worklog first: only worklogs that started within the last 14 days can be deleted; older ones are refused with an error and kept. `create_worklog` has no such limit.
- `get_worklogs` fetches individual worklogs—including Jira issue keys, descriptions, authors, time, billable time, and attributes—for a date range.
- `summarize_worklogs` fetches a date range and totals worklogs by issue, author, or day.
- `get_plans` lists Tempo Planner plans (time allocated to people), optionally filtered by a `from`/`to` date range (YYYY-MM-DD) and an `assigneeAccountId`. It reads every result page and adds Jira issue keys to `ISSUE` plan items.
- `create_plan` creates a plan for an `assigneeAccountId` with `startDate`, `endDate` and `secondsPerDay`, plus optional `includeNonWorkingDays`, `description` and `startTime` (`HH:MM`, 24-hour, for example `09:30`; left out, Tempo's default applies). Target either a Jira issue with `issueKey` (resolved to its issue ID, plan item type `ISSUE`) or another Tempo plan item with both `planItemId` and `planItemType` (for example a Jira project ID with `PROJECT`). Supplying both, neither, or only half of the pair is rejected.
- `update_plan` updates selected fields of an existing plan by `planId`, preserving the rest (including `startTime`, `rule` and `recurrenceEndDate`); it can also change the assignee or retarget the plan with the same targeting rules. It accepts an optional `recurrenceEndDate` (YYYY-MM-DD). For a recurring plan (a `rule` other than `NEVER`), Tempo requires a `recurrenceEndDate`, so one is always sent: the caller's value if given; otherwise the new `endDate` if `endDate` changes (for example when splitting a plan in two); otherwise the plan's current `recurrenceEndDate`, or its `endDate` if it has none.
- Daily load: the `create_plan` and `update_plan` descriptions tell agents to check the assignee's existing plans for the same days with `get_plans` first, to keep the total planned time on any day at or below 7.5 h (27000 seconds), and to tell the user about overlapping plans. This is guidance only; the tools do not check the daily total.
- `delete_plan` permanently deletes a plan by `planId` and requires `confirm: true`.
- `get_project` looks up one Jira project by `projectIdOrKey`, either a numeric project ID (for example the `planItem.id` of a `PROJECT` plan) or a project key such as `APP`, and returns its ID, key, name, project type and lead. An unknown project, or one not visible to your Jira account, returns a tool error.
- `get_projects` lists the Jira projects visible to you (up to `limit`, 1–100, default 50) with the same fields and the project count, for example to find the project ID for `planItemId` + `planItemType: PROJECT`.

The plan tools (`get_plans`, `create_plan` and `update_plan`) show the Jira project key and name next to the ID of `PROJECT` plan items. Each distinct project is looked up once per call; if a lookup fails, the plan is still returned with the project ID only.

The plan tools need Tempo Planner access: the Tempo OAuth app (see [OAuth apps and secret](#oauth-apps-and-secret)) and the signed-in user must have the Tempo Planner permission to view and manage plans (shown in Tempo settings as the Plans/Planner view and manage permission; confirm the exact name for this Tempo installation). Without it, the plan tools return Tempo's authorization error as a tool error.

The endpoint supports current MCP Streamable HTTP plus the stateless 2025-era protocol. Responses are JSON-only, which is a good fit for API Gateway/Lambda; long-lived MCP subscriptions and server notifications are intentionally not supported.

### Worklog instructions

On connect, the server sends Taitopilvi's worklog instructions to the client in the `instructions` field of the MCP `initialize` response: which Jira issue each internal, non-billable work category (meetings, internal IT, holidays, saldovapaa (time off from the flexitime balance), recruitment, sales and so on) is logged to. The instructions are guidance only; they do not restrict the tools. The built-in Finnish default is `DEFAULT_WORKLOG_INSTRUCTIONS` in `src/server.ts`. To override it, set the `WORKLOG_INSTRUCTIONS` environment variable (UTF-8; newlines as real line breaks or `\n`); an unset, empty or whitespace-only value keeps the default. In production, set it through `WORKLOG_INSTRUCTIONS` in `infra/config.ts` and release, as a manual edit in the Lambda console is overwritten by the next deploy.

## Endpoint

Production runs at `https://jira-mcp.taitopilvi.app`:

- Index page with setup instructions for AI tools (no sign-in needed): `https://jira-mcp.taitopilvi.app/`
- MCP: `https://jira-mcp.taitopilvi.app/mcp`
- Health (no credentials needed): `https://jira-mcp.taitopilvi.app/health`, which returns `{"status":"ok"}`

### Connecting a client

Add only the MCP URL to your client. No tokens or headers are needed:

```json
{
  "mcpServers": {
    "tempo": {
      "url": "https://jira-mcp.taitopilvi.app/mcp"
    }
  }
}
```

In Claude Code: `claude mcp add --transport http tempo https://jira-mcp.taitopilvi.app/mcp`. Exact client configuration syntax varies by MCP host.

On first use, the client opens a browser:

1. This server's consent page names the client and asks you to continue.
2. Atlassian asks you to allow Jira access (`read:jira-user`, `read:jira-work`, `offline_access`) for `https://taitopilvi.atlassian.net`.
3. Tempo asks you to allow Tempo access.

The client then receives its own tokens and refreshes them automatically. You sign in again only after about 90 days of inactivity or if you revoke the Atlassian or Tempo access. Every Jira and Tempo call runs with your own permissions.

OAuth is the only way to authenticate: the earlier `X-Tempo-Token`, `X-Jira-Email` and `X-Jira-Token` headers are no longer accepted (CHG-4).

### How sign-in works

The MCP server is its own OAuth 2.1 authorization server, because Atlassian and Tempo do not support the dynamic client registration that MCP clients use:

- Discovery: `/mcp` answers 401 with a `WWW-Authenticate` challenge pointing to `/.well-known/oauth-protected-resource/mcp`, which names this server's `/.well-known/oauth-authorization-server`.
- Clients register at `/register` (public clients only), then authorize at `/authorize` with S256 PKCE and exchange codes at `/token`.
- After the consent page, the server sends you to Atlassian and then Tempo. Their callbacks are `/oauth/callback/atlassian` and `/oauth/callback/tempo`.
- The server keeps your Atlassian and Tempo tokens and gives the client only its own opaque tokens. Access tokens last one hour, and refresh tokens rotate on every use.
- Jira is called through `https://api.atlassian.com/ex/jira/{cloudId}` for the configured site only. Sign-in is refused if your Atlassian consent does not include it.

## Development

Requires Node.js 22+. No AWS credentials or SAM CLI are needed.

```sh
npm ci
npm run verify   # format check, lint, type-check, dependency rules, tests
npm run build    # type-check, bundle the Lambda with esbuild, test, and `cdk synth` to cdk.out/
```

Tests cover the MCP tools, the OAuth flow, pagination and summary calculations without contacting Tempo or Jira, and synthesise the CDK stack offline.

## Infrastructure and releases

The infrastructure is an AWS CDK application in `infra/` (stack `jira-mcp`, account `729867313907`, region `eu-north-1`). It creates the Node.js 22 arm64 Lambda, the HTTP API (`ANY /mcp`, `GET /health` and the OAuth routes), a DynamoDB table for OAuth state, a DNS-validated regional ACM certificate, the API Gateway custom domain, and a Route 53 alias record for `jira-mcp.taitopilvi.app`. Every resource is tagged `factory:project=prj_3d7a81bd`.

### OAuth apps and secret

Two OAuth apps and one secret are created outside the stack before a release:

- **Atlassian:** an OAuth 2.0 (3LO) app in the Atlassian developer console with the Jira API scopes `read:jira-user` and `read:jira-work`. Its callback URL is `https://jira-mcp.taitopilvi.app/oauth/callback/atlassian`, and its distribution must allow the Taitopilvi site.
- **Tempo:** an OAuth app in Tempo settings, created by a Jira admin, with redirect URI `https://jira-mcp.taitopilvi.app/oauth/callback/tempo`. The Tempo authorize and token URLs are `TEMPO_AUTHORIZE_URL` and `TEMPO_TOKEN_URL` in `infra/config.ts`. Confirm them for this Tempo installation; a Forge-installed Tempo uses a different authorize URL. For the plan tools, the app also needs the Tempo Planner permission to view and manage plans.
- **Secret:** a Secrets Manager secret named `jira-mcp/oauth` in account `729867313907`, `eu-north-1`, with the JSON value `{"atlassianClientId": "…", "atlassianClientSecret": "…", "tempoClientId": "…", "tempoClientSecret": "…"}`. The stack imports it by name and grants the function read access only. The value never appears in the repository or the template.

The stack output `OAuthCallbackUrls` lists both callback URLs. Without the apps and the secret, the endpoint deploys and `/health` passes, but sign-in fails.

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

- The server stores client registrations, in-progress sign-ins, its own tokens and each user's Atlassian and Tempo tokens in the DynamoDB table, encrypted at rest. Its own tokens and codes are stored only as SHA-256 hashes. Every item expires through the `ttl` attribute, and deleting the table only signs everyone out.
- Atlassian and Tempo tokens never leave the server. A client can do only what its signed-in user can do in Jira and Tempo.
- Every sign-in shows this server's consent page naming the requesting client, because the upstream apps use one shared client ID. Only approve sign-ins you started yourself.
- Sign-ins are bound to the browser with a `__Host-` HttpOnly cookie and `state`. Codes are single use and bound to the client, redirect URI and PKCE verifier.
- Tempo may rate-limit large reads. Keep summary date ranges reasonably small; the implementation follows pagination links and reports Tempo errors to the MCP caller.
