import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const readme = readFileSync(join(resolve(import.meta.dirname, '..'), 'README.md'), 'utf8');

describe('README', () => {
  it('AC-9: documents the new endpoint, unchanged tools and credential headers', () => {
    expect(readme).toContain('https://jira-mcp.taitopilvi.apps/mcp');
    expect(readme).toContain('https://jira-mcp.taitopilvi.apps/health');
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

  it('AC-9: documents the CDK/Factory release, DNS inputs and the unmanaged old SAM endpoint', () => {
    expect(readme).toContain('factory/deploy.yaml');
    expect(readme).toContain('cdk deploy --app cdk.out');
    expect(readme).toContain('Z02981463O900APNVEBFN');
    expect(readme).toMatch(/tempo\.mcp\.bots\.taitopilvi\.net`?\) is not managed/);
    expect(readme).not.toMatch(/sam (build|deploy)/);
  });
});
