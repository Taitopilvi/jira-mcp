import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../infra/build-app.js';

let workDir: string;
let template: Template;

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), 'jira-mcp-stack-'));
  const assetDir = join(workDir, 'lambda');
  mkdirSync(assetDir);
  writeFileSync(join(assetDir, 'app.cjs'), 'exports.handler = async () => ({ statusCode: 200 });\n');
  const { stack } = buildApp({ outdir: join(workDir, 'cdk.out'), context: { lambdaAssetPath: assetDir } });
  template = Template.fromStack(stack);
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

type Resource = { Type: string; Properties?: Record<string, unknown> };

function resources(): Record<string, Resource> {
  return template.toJSON().Resources as Record<string, Resource>;
}

describe('JiraMcpStack', () => {
  it('AC-2: runs the handler on Node.js 22 arm64 with the existing timeout, memory and source maps', () => {
    template.resourceCountIs('AWS::Lambda::Function', 1);
    template.hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      Timeout: 30,
      MemorySize: 512,
      Handler: 'app.handler',
      Environment: {
        Variables: {
          JIRA_BASE_URL: 'https://taitopilvi.atlassian.net',
          NODE_OPTIONS: '--enable-source-maps',
        },
      },
    });
  });

  it('AC-2: exposes ANY /mcp and GET /health on an HTTP API with the existing CORS configuration', () => {
    template.resourceCountIs('AWS::ApiGatewayV2::Api', 1);
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      ProtocolType: 'HTTP',
      CorsConfiguration: {
        AllowHeaders: [
          'content-type',
          'mcp-protocol-version',
          'mcp-session-id',
          'x-tempo-token',
          'x-jira-email',
          'x-jira-token',
        ],
        AllowMethods: ['POST', 'GET', 'DELETE', 'OPTIONS'],
        AllowOrigins: ['*'],
      },
    });
    const routeKeys = Object.values(template.findResources('AWS::ApiGatewayV2::Route'))
      .map((route) => (route as Resource).Properties?.RouteKey)
      .toSorted();
    expect(routeKeys).toEqual(['ANY /mcp', 'GET /health']);
    template.hasResourceProperties('AWS::ApiGatewayV2::Integration', {
      IntegrationType: 'AWS_PROXY',
      PayloadFormatVersion: '2.0',
    });
  });

  it('AC-2: contains no caller credentials or secrets; the only Jira setting is the base URL', () => {
    const fn = Object.values(template.findResources('AWS::Lambda::Function'))[0] as Resource;
    const environment = fn.Properties?.Environment as { Variables: Record<string, string> } | undefined;
    const variables = environment?.Variables ?? {};
    expect(Object.keys(variables).toSorted()).toEqual(['JIRA_BASE_URL', 'NODE_OPTIONS']);
    expect(Object.values(template.findResources('AWS::SecretsManager::Secret'))).toHaveLength(0);
    expect(Object.values(template.findResources('AWS::SSM::Parameter'))).toHaveLength(0);
    expect(template.toJSON().Parameters ?? {}).not.toHaveProperty('JiraBaseUrl');
    // The credential header names appear only in the CORS allow-list, never with values.
    const json = JSON.stringify(template.toJSON());
    expect(json).not.toMatch(/@taitopilvi|Bearer |Basic |ATATT|apiToken|password/i);
  });

  it('AC-5: serves jira-mcp.taitopilvi.apps through a DNS-validated ACM certificate and API Gateway custom domain', () => {
    template.resourceCountIs('AWS::CertificateManager::Certificate', 1);
    template.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: 'jira-mcp.taitopilvi.apps',
      ValidationMethod: 'DNS',
      DomainValidationOptions: [{ DomainName: 'jira-mcp.taitopilvi.apps', HostedZoneId: 'Z02981463O900APNVEBFN' }],
    });
    template.resourceCountIs('AWS::ApiGatewayV2::DomainName', 1);
    template.hasResourceProperties('AWS::ApiGatewayV2::DomainName', {
      DomainName: 'jira-mcp.taitopilvi.apps',
      DomainNameConfigurations: [{ EndpointType: 'REGIONAL', CertificateArn: Match.anyValue() }],
    });
    template.resourceCountIs('AWS::ApiGatewayV2::ApiMapping', 1);
    template.hasResourceProperties('AWS::ApiGatewayV2::ApiMapping', {
      DomainName: Match.anyValue(),
      Stage: '$default',
    });
  });

  it('AC-5: creates the Route 53 alias record in the explicitly configured hosted zone', () => {
    template.resourceCountIs('AWS::Route53::RecordSet', 1);
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: 'jira-mcp.taitopilvi.apps.',
      Type: 'A',
      HostedZoneId: 'Z02981463O900APNVEBFN',
      AliasTarget: {
        DNSName: Match.anyValue(),
        HostedZoneId: Match.anyValue(),
      },
    });
    template.resourceCountIs('AWS::Route53::HostedZone', 0);
  });

  it('AC-5: outputs the public MCP and health URLs', () => {
    template.hasOutput('McpEndpoint', { Value: 'https://jira-mcp.taitopilvi.apps/mcp' });
    template.hasOutput('HealthEndpoint', { Value: 'https://jira-mcp.taitopilvi.apps/health' });
  });

  it('AC-5: synthesises without lookups or lookup context', () => {
    const { app } = buildApp({
      outdir: join(workDir, 'cdk.out.lookups'),
      context: { lambdaAssetPath: join(workDir, 'lambda') },
    });
    const assembly = app.synth();
    expect(assembly.manifest.missing ?? []).toEqual([]);
    expect(existsSync(join(process.cwd(), 'cdk.context.json'))).toBe(false);
    const stack = assembly.getStackByName('jira-mcp');
    expect(stack.environment.account).toBe('unknown-account');
    expect(JSON.stringify(stack.template)).not.toMatch(/fromLookup|hosted-zone:/);
  });

  it('AC-7: tags every taggable resource with factory:project=prj_3d7a81bd', () => {
    const tagged = new Set([
      'AWS::Lambda::Function',
      'AWS::IAM::Role',
      'AWS::Logs::LogGroup',
      'AWS::ApiGatewayV2::Api',
      'AWS::ApiGatewayV2::Stage',
      'AWS::ApiGatewayV2::DomainName',
      'AWS::CertificateManager::Certificate',
    ]);
    const all = Object.entries(resources());
    for (const type of tagged) {
      expect(
        all.some(([, r]) => r.Type === type),
        `${type} is synthesised`,
      ).toBe(true);
    }
    for (const [id, resource] of all) {
      const tags = resource.Properties?.Tags;
      if (!tagged.has(resource.Type) && tags === undefined) continue;
      const value = Array.isArray(tags)
        ? (tags as Array<{ Key: string; Value: string }>).find((t) => t.Key === 'factory:project')?.Value
        : (tags as Record<string, string> | undefined)?.['factory:project'];
      expect(value, `${id} (${resource.Type})`).toBe('prj_3d7a81bd');
    }
  });
});
