import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const readme = readFileSync(join(resolve(import.meta.dirname, '..'), 'README.md'), 'utf8');

describe('README', () => {
  it('CHG-9 AC-5: names the index page under Endpoint', () => {
    const endpoint = readme.slice(readme.indexOf('## Endpoint'), readme.indexOf('### Connecting a client'));
    expect(endpoint).toContain('`https://jira-mcp.taitopilvi.app/`');
    expect(endpoint).toMatch(/Index page/);
  });

  it('AC-5: documents the corrected jira-mcp.taitopilvi.app endpoint and unchanged tools', () => {
    expect(readme).toContain('https://jira-mcp.taitopilvi.app/mcp');
    expect(readme).toContain('https://jira-mcp.taitopilvi.app/health');
    for (const tool of [
      'get_issues',
      'get_users',
      'create_worklog',
      'update_worklog',
      'delete_worklog',
      'get_worklogs',
      'summarize_worklogs',
    ]) {
      expect(readme).toContain(`\`${tool}\``);
    }
  });

  it('CHG-4 AC-7: documents URL-only client setup, the sign-in flow and the removed headers', () => {
    expect(readme).toContain('"url": "https://jira-mcp.taitopilvi.app/mcp"');
    expect(readme).not.toContain('"headers"');
    expect(readme).not.toContain('YOUR_TEMPO_API_TOKEN');
    expect(readme).toContain('/.well-known/oauth-protected-resource/mcp');
    expect(readme).toContain('S256 PKCE');
    expect(readme).toMatch(/`X-Tempo-Token`, `X-Jira-Email` and `X-Jira-Token` headers are no longer accepted/);
  });

  it('CHG-4 AC-7: documents the OAuth app registrations, callback URLs, scopes and secret', () => {
    expect(readme).toContain('https://jira-mcp.taitopilvi.app/oauth/callback/atlassian');
    expect(readme).toContain('https://jira-mcp.taitopilvi.app/oauth/callback/tempo');
    expect(readme).toContain('`read:jira-user` and `read:jira-work`');
    expect(readme).toContain('named `jira-mcp/oauth`');
    for (const key of ['atlassianClientId', 'atlassianClientSecret', 'tempoClientId', 'tempoClientSecret']) {
      expect(readme).toContain(`"${key}"`);
    }
    expect(readme).toContain('only as SHA-256 hashes');
  });

  it('AC-5: documents the CDK/Factory release, DNS inputs and the unmanaged old SAM endpoint', () => {
    expect(readme).toContain('factory/deploy.yaml');
    expect(readme).toContain('cdk deploy --app cdk.out');
    expect(readme).toContain('Z02981463O900APNVEBFN');
    expect(readme).toMatch(/tempo\.mcp\.bots\.taitopilvi\.net`?\) is not managed/);
    expect(readme).not.toMatch(/sam (build|deploy)/);
  });

  it('AC-5: separates configured zone values from live DNS facts and documents both release prerequisites', () => {
    expect(readme).not.toContain('jira-mcp.taitopilvi.apps');
    expect(readme).toContain('The configured hosted zone is `taitopilvi.app` with ID `Z02981463O900APNVEBFN`');
    expect(readme).toContain('CertificateValidation.fromDns(zone)');
    expect(readme).toContain('CloudFormation/ACM creates the DNS validation record');
    expect(readme).toMatch(/not evidence for `taitopilvi\.app`/);
    expect(readme).toMatch(/do not prove live DNS, delegation or CAA state/);
    expect(readme).toContain('**Hosted zone and delegation:**');
    expect(readme).toContain('**CAA:**');
    expect(readme).toContain('`amazon.com`');
    expect(readme).toContain('release stays blocked');
    expect(readme).toContain('Recorded answers from the change review (CHG-2)');
    expect(readme).toContain('`Z02981463O900APNVEBFN` is the active public hosted zone for `taitopilvi.app`');
    expect(readme).toContain('CAA for `jira-mcp.taitopilvi.app` and its parent domains allows Amazon');
    expect(readme).toContain('confirmed on 2026-12-08');
    expect(readme).toContain('`device-budget.taitopilvi.app`');
    expect(readme).toContain('has no CAA records');
    expect(readme).not.toMatch(/cdk deploy(?! --app cdk\.out)|aws route53|route 53 console/i);
  });

  it('AC-7: documents the four plan tools and the Tempo Planner permission prerequisite', () => {
    for (const tool of ['get_plans', 'create_plan', 'update_plan', 'delete_plan']) {
      expect(readme).toContain(`\`${tool}\``);
    }
    expect(readme).toContain('Tempo Planner permission to view and manage plans');
    expect(readme).toContain('`confirm: true`');
  });

  it('AC-9: documents the project tools, the PROJECT plan item enrichment and the thirteen tools', () => {
    for (const tool of ['get_project', 'get_projects']) {
      expect(readme).toContain(`\`${tool}\``);
    }
    expect(readme).toContain('exposes thirteen tools');
    expect(readme).not.toContain('exposes eleven tools');
    expect(readme).toContain('show the Jira project key and name next to the ID of `PROJECT` plan items');
    expect(readme).toContain('`projectIdOrKey`');
  });

  it('AC-6: documents the worklog instructions sent on connect and how to override them', () => {
    expect(readme).toContain('### Worklog instructions');
    expect(readme).toContain('`instructions` field of the MCP `initialize` response');
    expect(readme).toContain('`DEFAULT_WORKLOG_INSTRUCTIONS` in `src/server.ts`');
    expect(readme).toContain('`WORKLOG_INSTRUCTIONS` environment variable');
    expect(readme).toContain('real line breaks or `\\n`');
    expect(readme).toContain('`WORKLOG_INSTRUCTIONS` in `infra/config.ts`');
  });

  it('AC-4: the worklog instructions section mentions saldovapaa among the covered categories', () => {
    const section = readme.split('### Worklog instructions')[1]?.split('\n## ')[0] ?? '';
    expect(section).toContain('holidays, saldovapaa (time off from the flexitime balance), recruitment');
  });
});
