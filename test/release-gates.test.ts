import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DOMAIN_NAME, HOSTED_ZONE_ID, HOSTED_ZONE_NAME } from '../infra/config.js';

/**
 * AC-1, AC-7 and AC-8 are manual checks: live DNS, delegation, CAA and the production release cannot
 * be proven by repository tests. These tests pin that the recorded manual answers exist, are scoped
 * to the corrected `.app` name, match the configured stack inputs, and that the release contract the
 * manual AC-8 check exercises is consistent. They make no claim about live DNS state.
 */
const root = resolve(import.meta.dirname, '..');
const readme = readFileSync(join(root, 'README.md'), 'utf8');
const deployYaml = readFileSync(join(root, 'factory', 'deploy.yaml'), 'utf8');

const recorded = readme.slice(readme.indexOf('Recorded answers from the change review (CHG-2)'));

describe('external release gates (manual checks)', () => {
  it('AC-1: the recorded hosted-zone and delegation answer is for taitopilvi.app and matches the configured zone', () => {
    expect(HOSTED_ZONE_NAME).toBe('taitopilvi.app');
    expect(DOMAIN_NAME).toBe(`jira-mcp.${HOSTED_ZONE_NAME}`);
    expect(recorded).toContain(`\`${HOSTED_ZONE_ID}\` is the active public hosted zone for \`${HOSTED_ZONE_NAME}\``);
    expect(recorded).toContain('account `729867313907`');
    expect(recorded).toContain('**Delegation:**');
    expect(recorded).toContain('confirmed on 2026-12-08 for the corrected `.app` name');
    // Earlier `.apps` answers are explicitly not evidence for `.app`.
    expect(readme).toMatch(/superseded `taitopilvi\.apps` name are not evidence for `taitopilvi\.app`/);
    expect(readme).toContain('release stays blocked');
  });

  it('AC-7: the recorded CAA answer authorizes Amazon for jira-mcp.taitopilvi.app and its parents', () => {
    expect(recorded).toContain('**CAA:**');
    expect(recorded).toContain('has no CAA records');
    expect(recorded).toContain(`CAA for \`${DOMAIN_NAME}\` and its parent domains allows Amazon`);
    expect(readme).toContain('`amazon.com`');
    expect(readme).toContain('Other Amazon-issued CA identifiers count only if verified');
    // No execute-api fallback for the custom domain or smoke test.
    expect(deployYaml).not.toMatch(/execute-api/);
    expect(readme).toContain('The custom domain is not replaced with the default execute-api URL');
  });

  it('AC-8: the release smoke test targets the corrected /health within 300 seconds and /mcp is documented', () => {
    expect(deployYaml).toContain(`curl -fsS -o /dev/null https://${DOMAIN_NAME}/health`);
    expect(deployYaml).toMatch(/smoke_timeout_seconds:\s*300\b/);
    expect(readme).toContain(`https://${DOMAIN_NAME}/mcp`);
    expect(readme).toContain('The release itself is still the end-to-end check');
  });

  it('CHG-4 AC-8: documents the OAuth app and secret prerequisites that the release depends on', () => {
    expect(readme).toContain('### OAuth apps and secret');
    expect(readme).toContain(
      'Without the apps and the secret, the endpoint deploys and `/health` passes, but sign-in fails',
    );
    expect(readme).toContain('Confirm them for this Tempo installation');
  });
});

describe('verify script', () => {
  it('AC-8: npm run verify runs the format check, lint, strict typecheck, architecture rules and tests', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    const tsconfig = readFileSync(join(root, 'tsconfig.json'), 'utf8');
    expect(pkg.scripts.verify).toBe(
      'npm run format:check && npm run lint && npm run check && npm run depcruise && npm test',
    );
    expect(pkg.scripts['format:check']).toBe('oxfmt --check');
    expect(pkg.scripts.lint).toBe('oxlint --deny-warnings');
    expect(pkg.scripts.check).toBe('tsc --noEmit');
    expect(pkg.scripts.test).toBe('vitest run');
    expect(tsconfig).toMatch(/"strict":\s*true/);
  });
});

describe('project tools release checks', () => {
  it('AC-10: npm run verify and npm run build run the format check, lint, typecheck, architecture rules, tests, bundle and synth', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts.verify).toBe(
      'npm run format:check && npm run lint && npm run check && npm run depcruise && npm test',
    );
    expect(pkg.scripts.build).toBe('npm run check && npm run bundle && npm test && npm run synth');
  });
});
