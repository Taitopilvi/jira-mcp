import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const bin = (name: string) => join(root, 'node_modules', '.bin', name);

/** The build runs without AWS credentials or account information. */
function offlineEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^(AWS_|CDK_DEFAULT_)/.test(key)) env[key] = value;
  }
  return {
    ...env,
    HOME: home,
    AWS_CONFIG_FILE: join(home, 'no-config'),
    AWS_SHARED_CREDENTIALS_FILE: join(home, 'no-credentials'),
    AWS_EC2_METADATA_DISABLED: 'true',
    CDK_DISABLE_CLI_TELEMETRY: 'true',
  };
}

let workDir: string;
let outDir: string;

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), 'jira-mcp-synth-'));
  outDir = join(workDir, 'cdk.out');
  const lambdaDir = join(workDir, 'lambda');
  const env = offlineEnv(workDir);
  execFileSync(
    bin('esbuild'),
    [
      'src/app.ts',
      '--bundle',
      '--format=cjs',
      '--platform=node',
      '--target=node22',
      '--minify',
      '--sourcemap',
      `--outfile=${join(lambdaDir, 'app.cjs')}`,
      '--log-level=warning',
    ],
    { cwd: root, env, stdio: 'pipe' },
  );
  execFileSync(
    bin('cdk'),
    ['synth', '--quiet', '--no-notices', '--no-version-reporting', '-o', outDir, '-c', `lambdaAssetPath=${lambdaDir}`],
    { cwd: root, env, stdio: 'pipe' },
  );
}, 180_000);

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe('offline CDK synthesis', () => {
  it('AC-3: produces a cloud assembly with the template and bundled Lambda asset, without AWS lookups', () => {
    const manifest = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8')) as {
      missing?: unknown[];
      artifacts: Record<string, { type: string; environment?: string; properties?: { templateFile?: string } }>;
    };
    expect(manifest.missing ?? []).toEqual([]);
    const stack = manifest.artifacts['jira-mcp'];
    expect(stack?.type).toBe('aws:cloudformation:stack');
    expect(stack?.environment).toBe('aws://unknown-account/unknown-region');
    expect(existsSync(join(outDir, stack?.properties?.templateFile ?? 'missing'))).toBe(true);

    const assetDirs = readdirSync(outDir).filter((name) => name.startsWith('asset.'));
    expect(assetDirs.some((dir) => existsSync(join(outDir, dir, 'app.cjs')))).toBe(true);
    expect(assetDirs.some((dir) => existsSync(join(outDir, dir, 'app.cjs.map')))).toBe(true);
    expect(existsSync(join(root, 'cdk.context.json'))).toBe(false);
  });

  it('AC-2: the offline template uses the .app certificate, confirmed zone ID and .app outputs', () => {
    const template = JSON.parse(readFileSync(join(outDir, 'jira-mcp.template.json'), 'utf8')) as {
      Resources: Record<string, { Type: string; Properties: Record<string, unknown> }>;
      Outputs: Record<string, { Value: unknown }>;
    };
    const byType = (type: string) => Object.values(template.Resources).filter((r) => r.Type === type);
    const [certificate] = byType('AWS::CertificateManager::Certificate');
    expect(certificate?.Properties).toMatchObject({
      DomainName: 'jira-mcp.taitopilvi.app',
      ValidationMethod: 'DNS',
      DomainValidationOptions: [{ DomainName: 'jira-mcp.taitopilvi.app', HostedZoneId: 'Z02981463O900APNVEBFN' }],
    });
    expect(byType('AWS::ApiGatewayV2::DomainName')[0]?.Properties.DomainName).toBe('jira-mcp.taitopilvi.app');
    expect(byType('AWS::Route53::RecordSet')[0]?.Properties).toMatchObject({
      Name: 'jira-mcp.taitopilvi.app.',
      HostedZoneId: 'Z02981463O900APNVEBFN',
    });
    expect(template.Outputs['McpEndpoint']?.Value).toBe('https://jira-mcp.taitopilvi.app/mcp');
    expect(template.Outputs['HealthEndpoint']?.Value).toBe('https://jira-mcp.taitopilvi.app/health');
  });

  it('AC-3: the artifact set (cdk.out/ and node_modules/) is enough to run the CDK CLI in an empty directory', () => {
    // Mirrors the Factory deploy step: only the artifacts, no checkout, no install.
    const staging = join(workDir, 'deploy');
    mkdirSync(staging);
    cpSync(outDir, join(staging, 'cdk.out'), { recursive: true });
    symlinkSync(join(root, 'node_modules'), join(staging, 'node_modules'), 'dir');
    expect(readdirSync(staging).toSorted()).toEqual(['cdk.out', 'node_modules']);
    const stacks = execFileSync('npx', ['--no-install', 'cdk', 'ls', '--app', 'cdk.out', '--no-notices'], {
      cwd: staging,
      env: offlineEnv(workDir),
      encoding: 'utf8',
      stdio: 'pipe',
    });
    expect(stacks.trim().split('\n')).toContain('jira-mcp');
  }, 120_000);
});
