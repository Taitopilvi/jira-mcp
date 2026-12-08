import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const deployYaml = readFileSync(join(root, 'factory', 'deploy.yaml'), 'utf8');

/** Reads `key: value` from the YAML text, ignoring comments; the file is small and flat by design. */
function value(key: string): string | undefined {
  const line = deployYaml
    .split('\n')
    .map((l) => l.replace(/\s+#.*$/, ''))
    .find((l) => new RegExp(`^\\s*-?\\s*${key}:`).test(l));
  return line?.slice(line.indexOf(':') + 1).trim();
}

describe('factory/deploy.yaml', () => {
  it('AC-6: is version 1 with only the allowed top-level keys', () => {
    expect(value('version')).toBe('1');
    const topLevel = deployYaml
      .split('\n')
      .filter((l) => /^[a-z_]+:/.test(l))
      .map((l) => l.slice(0, l.indexOf(':')));
    expect(topLevel).toEqual(['version', 'build', 'environments']);
  });

  it('AC-6: builds offline on node22 and ships only the CDK assembly and local CDK runtime', () => {
    expect(value('image')).toBe('node22');
    expect(value('command')).toBe('npm ci && npm run build');
    expect(value('artifacts')).toBe('[cdk.out/, node_modules/]');
  });

  it('AC-6: deploys production from the assembly with approval prompts disabled and smoke-tests the public health URL', () => {
    expect(value('name')).toBe('production');
    const deploy = value('deploy') ?? '';
    expect(deploy).toMatch(/^npx --no-install cdk deploy /);
    expect(deploy).toContain('--app cdk.out');
    expect(deploy).toContain('--require-approval never');
    expect(value('smoke')).toBe('curl -fsS -o /dev/null https://jira-mcp.taitopilvi.app/health');
    expect(value('smoke_timeout_seconds')).toBe('300');
    expect(value('requires_approval')).toBe('false');
  });

  it('AC-6: smoke-tests the same corrected public address that the stack outputs for /health', () => {
    expect(value('smoke')).toContain('https://jira-mcp.taitopilvi.app/health');
    expect(deployYaml).not.toMatch(/rollback|AKIA|secret|token/i);
    expect(deployYaml).not.toMatch(/execute-api|taitopilvi\.apps/);
  });
});
