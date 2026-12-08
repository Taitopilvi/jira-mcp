import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const readme = readFileSync(join(resolve(import.meta.dirname, '..'), 'README.md'), 'utf8');

describe('README', () => {
  it('AC-5: documents the corrected jira-mcp.taitopilvi.app endpoint, unchanged tools and credential headers', () => {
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
    for (const header of ['X-Tempo-Token', 'X-Jira-Email', 'X-Jira-Token']) expect(readme).toContain(header);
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
});
