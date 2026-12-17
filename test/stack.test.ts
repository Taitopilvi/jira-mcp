import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../infra/build-app.js';
import {
  DOMAIN_NAME,
  HOSTED_ZONE_ID,
  HOSTED_ZONE_NAME,
  JIRA_BASE_URL,
  OAUTH_SECRET_NAME,
  TEMPO_AUTHORIZE_URL,
  TEMPO_TOKEN_URL,
  WORKLOG_INSTRUCTIONS,
} from '../infra/config.js';
import { JiraMcpStack } from '../infra/stack.js';

let workDir: string;
let assetDir: string;
let template: Template;

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), 'jira-mcp-stack-'));
  assetDir = join(workDir, 'lambda');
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
  it('AC-4: runs the handler on Node.js 22 arm64 with the existing timeout, memory and source maps', () => {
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
          PUBLIC_BASE_URL: 'https://jira-mcp.taitopilvi.app',
          OAUTH_TABLE_NAME: Match.anyValue(),
          OAUTH_SECRET_ID: 'jira-mcp/oauth',
          TEMPO_AUTHORIZE_URL: 'https://taitopilvi.atlassian.net/plugins/servlet/ac/io.tempo.jira/oauth-authorize/',
          TEMPO_TOKEN_URL: 'https://api.tempo.io/oauth/token/',
          NODE_OPTIONS: '--enable-source-maps',
        },
      },
    });
  });

  it('CHG-9 AC-4: routes GET / to the function and keeps the existing routes', () => {
    const routes = Object.values(template.findResources('AWS::ApiGatewayV2::Route')) as Resource[];
    const root = routes.find((route) => route.Properties?.RouteKey === 'GET /');
    const mcp = routes.find((route) => route.Properties?.RouteKey === 'ANY /mcp');
    expect(root).toBeDefined();
    expect(root?.Properties?.Target).toEqual(mcp?.Properties?.Target);
    expect(routes).toHaveLength(12);
  });

  it('CHG-4 AC-6: exposes /mcp, /health and the OAuth endpoints with bearer-token CORS', () => {
    template.resourceCountIs('AWS::ApiGatewayV2::Api', 1);
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      ProtocolType: 'HTTP',
      CorsConfiguration: {
        AllowHeaders: ['authorization', 'content-type', 'mcp-protocol-version', 'mcp-session-id'],
        ExposeHeaders: ['www-authenticate'],
        AllowMethods: ['POST', 'GET', 'DELETE', 'OPTIONS'],
        AllowOrigins: ['*'],
      },
    });
    const routeKeys = Object.values(template.findResources('AWS::ApiGatewayV2::Route'))
      .map((route) => (route as Resource).Properties?.RouteKey)
      .toSorted();
    expect(routeKeys).toEqual([
      'ANY /mcp',
      'GET /',
      'GET /.well-known/oauth-authorization-server',
      'GET /.well-known/oauth-protected-resource',
      'GET /.well-known/oauth-protected-resource/mcp',
      'GET /authorize',
      'GET /health',
      'GET /oauth/callback/atlassian',
      'GET /oauth/callback/tempo',
      'POST /authorize',
      'POST /register',
      'POST /token',
    ]);
    template.hasResourceProperties('AWS::ApiGatewayV2::Integration', {
      IntegrationType: 'AWS_PROXY',
      PayloadFormatVersion: '2.0',
    });
  });

  it('CHG-4 AC-6: contains no secret values; OAuth app credentials come from an imported secret', () => {
    const fn = Object.values(template.findResources('AWS::Lambda::Function'))[0] as Resource;
    const environment = fn.Properties?.Environment as { Variables: Record<string, string> } | undefined;
    const variables = environment?.Variables ?? {};
    expect(Object.keys(variables).toSorted()).toEqual([
      'JIRA_BASE_URL',
      'NODE_OPTIONS',
      'OAUTH_SECRET_ID',
      'OAUTH_TABLE_NAME',
      'PUBLIC_BASE_URL',
      'TEMPO_AUTHORIZE_URL',
      'TEMPO_TOKEN_URL',
    ]);
    expect(Object.values(template.findResources('AWS::SecretsManager::Secret'))).toHaveLength(0);
    expect(Object.values(template.findResources('AWS::SSM::Parameter'))).toHaveLength(0);
    expect(template.toJSON().Parameters ?? {}).not.toHaveProperty('JiraBaseUrl');
    const json = JSON.stringify(template.toJSON());
    expect(json).not.toMatch(/@taitopilvi|Bearer |Basic |ATATT|apiToken|password|clientSecret/i);
    expect(json).not.toMatch(/x-tempo-token|x-jira-email|x-jira-token/i);
  });

  it('CHG-4 AC-6: stores OAuth state in an encrypted on-demand DynamoDB table whose items expire', () => {
    template.resourceCountIs('AWS::DynamoDB::Table', 1);
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }],
      BillingMode: 'PAY_PER_REQUEST',
      TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true },
      SSESpecification: { SSEEnabled: true },
    });
  });

  it('CHG-4 AC-6: lets the function read the OAuth app secret and use the table, nothing broader', () => {
    const statements = Object.values(template.findResources('AWS::IAM::Policy')).flatMap(
      (policy) =>
        (policy as { Properties: { PolicyDocument: { Statement: Array<Record<string, unknown>> } } }).Properties
          .PolicyDocument.Statement,
    );
    const actions = statements.flatMap((statement) => [statement.Action].flat());
    expect(actions).toEqual(expect.arrayContaining(['secretsmanager:GetSecretValue', 'dynamodb:PutItem']));
    expect(actions).not.toContain('secretsmanager:*');
    expect(actions).not.toContain('dynamodb:*');
    expect(JSON.stringify(statements)).toContain(':secret:jira-mcp/oauth-??????');
  });

  it('AC-2, AC-4: serves jira-mcp.taitopilvi.app through an ACM certificate DNS-validated in the confirmed zone and an API Gateway custom domain', () => {
    template.resourceCountIs('AWS::CertificateManager::Certificate', 1);
    template.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: 'jira-mcp.taitopilvi.app',
      ValidationMethod: 'DNS',
      DomainValidationOptions: [{ DomainName: 'jira-mcp.taitopilvi.app', HostedZoneId: 'Z02981463O900APNVEBFN' }],
    });
    template.resourceCountIs('AWS::ApiGatewayV2::DomainName', 1);
    template.hasResourceProperties('AWS::ApiGatewayV2::DomainName', {
      DomainName: 'jira-mcp.taitopilvi.app',
      DomainNameConfigurations: [{ EndpointType: 'REGIONAL', CertificateArn: Match.anyValue() }],
    });
    template.resourceCountIs('AWS::ApiGatewayV2::ApiMapping', 1);
    template.hasResourceProperties('AWS::ApiGatewayV2::ApiMapping', {
      DomainName: Match.anyValue(),
      Stage: '$default',
    });
  });

  it('AC-2, AC-4: creates the Route 53 alias record in the same confirmed hosted zone that ACM validates against', () => {
    template.resourceCountIs('AWS::Route53::RecordSet', 1);
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: 'jira-mcp.taitopilvi.app.',
      Type: 'A',
      HostedZoneId: 'Z02981463O900APNVEBFN',
      AliasTarget: {
        DNSName: Match.anyValue(),
        HostedZoneId: Match.anyValue(),
      },
    });
    template.resourceCountIs('AWS::Route53::HostedZone', 0);
    expect(JSON.stringify(template.toJSON())).not.toContain('taitopilvi.apps');
  });

  it('AC-2: configures the confirmed taitopilvi.app zone by explicit attributes', () => {
    expect(DOMAIN_NAME).toBe('jira-mcp.taitopilvi.app');
    expect(HOSTED_ZONE_NAME).toBe('taitopilvi.app');
    expect(HOSTED_ZONE_ID).toBe('Z02981463O900APNVEBFN');
    const stackSource = readFileSync(join(import.meta.dirname, '..', 'infra', 'stack.ts'), 'utf8');
    expect(stackSource).toContain('HostedZone.fromHostedZoneAttributes(');
    expect(stackSource).toContain('CertificateValidation.fromDns(zone)');
    expect(stackSource).not.toMatch(/fromLookup\(/);
  });

  it('AC-2, AC-4: outputs the corrected .app MCP, health and OAuth callback URLs', () => {
    template.hasOutput('McpEndpoint', { Value: 'https://jira-mcp.taitopilvi.app/mcp' });
    template.hasOutput('HealthEndpoint', { Value: 'https://jira-mcp.taitopilvi.app/health' });
    template.hasOutput('OAuthCallbackUrls', {
      Value:
        'https://jira-mcp.taitopilvi.app/oauth/callback/atlassian https://jira-mcp.taitopilvi.app/oauth/callback/tempo',
    });
  });

  it('AC-2: synthesises without lookups or lookup context', () => {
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

  it('AC-4: tags every taggable resource with factory:project=prj_3d7a81bd', () => {
    const tagged = new Set([
      'AWS::Lambda::Function',
      'AWS::IAM::Role',
      'AWS::Logs::LogGroup',
      'AWS::ApiGatewayV2::Api',
      'AWS::ApiGatewayV2::Stage',
      'AWS::ApiGatewayV2::DomainName',
      'AWS::CertificateManager::Certificate',
      'AWS::DynamoDB::Table',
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

  it('AC-4: sets no WORKLOG_INSTRUCTIONS variable when infra/config.ts gives none', () => {
    expect(WORKLOG_INSTRUCTIONS).toBeUndefined();
    const fn = Object.values(resources()).find((r) => r.Type === 'AWS::Lambda::Function');
    const environment = fn?.Properties?.Environment as { Variables: Record<string, string> };
    expect(environment.Variables).not.toHaveProperty('WORKLOG_INSTRUCTIONS');
  });

  it('AC-4: sets WORKLOG_INSTRUCTIONS to the configured worklog instructions text', () => {
    const text = 'Sisäiset palaverit: TAIT-227\nLomat: hae kuluvan vuoden tiketti';
    const stack = new JiraMcpStack(new App({ outdir: join(workDir, 'cdk.out.override') }), 'override', {
      jiraBaseUrl: JIRA_BASE_URL,
      oauthSecretName: OAUTH_SECRET_NAME,
      tempoAuthorizeUrl: TEMPO_AUTHORIZE_URL,
      tempoTokenUrl: TEMPO_TOKEN_URL,
      domainName: DOMAIN_NAME,
      hostedZoneId: HOSTED_ZONE_ID,
      hostedZoneName: HOSTED_ZONE_NAME,
      lambdaAssetPath: assetDir,
      worklogInstructions: text,
    });
    Template.fromStack(stack).hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ WORKLOG_INSTRUCTIONS: text, OAUTH_SECRET_ID: 'jira-mcp/oauth' }) },
    });
  });
});
