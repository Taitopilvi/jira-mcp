import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { Certificate, CertificateValidation } from 'aws-cdk-lib/aws-certificatemanager';
import { AttributeType, BillingMode, Table, TableEncryption } from 'aws-cdk-lib/aws-dynamodb';
import { CorsHttpMethod, DomainName, HttpApi, HttpMethod } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { Architecture, Code, Function, Runtime } from 'aws-cdk-lib/aws-lambda';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { ARecord, HostedZone, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { ApiGatewayv2DomainProperties } from 'aws-cdk-lib/aws-route53-targets';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import type { Construct } from 'constructs';

export interface JiraMcpStackProps extends StackProps {
  /** Jira Cloud site URL; not a secret. */
  readonly jiraBaseUrl: string;
  /** Name of the existing Secrets Manager secret with the Atlassian and Tempo OAuth app credentials. */
  readonly oauthSecretName: string;
  /** Tempo OAuth authorize page and token endpoint; not secrets. */
  readonly tempoAuthorizeUrl: string;
  readonly tempoTokenUrl: string;
  /** Directory containing the bundled handler `app.cjs`. */
  readonly lambdaAssetPath: string;
  /** Public hostname of the custom domain, e.g. `jira-mcp.taitopilvi.app`. */
  readonly domainName: string;
  /** ID of the existing Route 53 public hosted zone that contains `domainName`. */
  readonly hostedZoneId: string;
  /** Name of that hosted zone, e.g. `taitopilvi.app`. */
  readonly hostedZoneName: string;
  /** Optional, non-secret override of the MCP worklog instructions; unset keeps the server's default. */
  readonly worklogInstructions?: string;
}

/**
 * Environment-agnostic production stack: it synthesises without AWS credentials,
 * an account id, or context lookups, so Factory can build it offline.
 */
export class JiraMcpStack extends Stack {
  constructor(scope: Construct, id: string, props: JiraMcpStackProps) {
    super(scope, id, props);

    for (const [name, value] of Object.entries({
      jiraBaseUrl: props.jiraBaseUrl,
      tempoAuthorizeUrl: props.tempoAuthorizeUrl,
      tempoTokenUrl: props.tempoTokenUrl,
    })) {
      if (!/^https:\/\/\S+$/.test(value)) throw new Error(`${name} must be an https URL, got ${value}`);
    }

    if (props.domainName !== props.hostedZoneName && !props.domainName.endsWith(`.${props.hostedZoneName}`)) {
      throw new Error(`domainName ${props.domainName} is not inside hosted zone ${props.hostedZoneName}`);
    }

    // Explicit attributes, never HostedZone.fromLookup: the build has no AWS access.
    const zone = HostedZone.fromHostedZoneAttributes(this, 'HostedZone', {
      hostedZoneId: props.hostedZoneId,
      zoneName: props.hostedZoneName,
    });

    // CloudFormation/ACM writes the DNS validation record into this same zone during deployment.
    const certificate = new Certificate(this, 'Certificate', {
      domainName: props.domainName,
      validation: CertificateValidation.fromDns(zone),
    });

    const domain = new DomainName(this, 'CustomDomain', {
      domainName: props.domainName,
      certificate,
    });

    // An explicit log group so it carries the project tag and a bounded retention.
    const logGroup = new LogGroup(this, 'McpFunctionLogs', {
      retention: RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // OAuth clients, in-progress sign-ins, and users' upstream Jira/Tempo tokens. Every item expires
    // through the `ttl` attribute. Losing the table only signs everyone out, so it is not retained.
    const oauthTable = new Table(this, 'OAuthTable', {
      partitionKey: { name: 'pk', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
      encryption: TableEncryption.AWS_MANAGED,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // Imported by name, never created, so the template carries no secret value.
    const oauthSecret = Secret.fromSecretNameV2(this, 'OAuthAppSecret', props.oauthSecretName);

    const fn = new Function(this, 'McpFunction', {
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      timeout: Duration.seconds(30),
      memorySize: 512,
      code: Code.fromAsset(props.lambdaAssetPath),
      handler: 'app.handler',
      logGroup,
      environment: {
        JIRA_BASE_URL: props.jiraBaseUrl,
        PUBLIC_BASE_URL: `https://${props.domainName}`,
        OAUTH_TABLE_NAME: oauthTable.tableName,
        OAUTH_SECRET_ID: props.oauthSecretName,
        TEMPO_AUTHORIZE_URL: props.tempoAuthorizeUrl,
        TEMPO_TOKEN_URL: props.tempoTokenUrl,
        NODE_OPTIONS: '--enable-source-maps',
        ...(props.worklogInstructions === undefined ? {} : { WORKLOG_INSTRUCTIONS: props.worklogInstructions }),
      },
    });

    oauthTable.grantReadWriteData(fn);
    oauthSecret.grantRead(fn);

    const api = new HttpApi(this, 'McpApi', {
      description: 'MCP Streamable HTTP endpoint for Tempo and Jira',
      defaultDomainMapping: { domainName: domain },
      corsPreflight: {
        allowHeaders: ['authorization', 'content-type', 'mcp-protocol-version', 'mcp-session-id'],
        exposeHeaders: ['www-authenticate'],
        allowMethods: [CorsHttpMethod.POST, CorsHttpMethod.GET, CorsHttpMethod.DELETE, CorsHttpMethod.OPTIONS],
        allowOrigins: ['*'],
      },
    });

    const integration = new HttpLambdaIntegration('McpIntegration', fn);
    // Public setup instructions page.
    api.addRoutes({ path: '/', methods: [HttpMethod.GET], integration });
    api.addRoutes({ path: '/mcp', methods: [HttpMethod.ANY], integration });
    api.addRoutes({ path: '/health', methods: [HttpMethod.GET], integration });
    // OAuth 2.1 authorization server for MCP clients (discovery, registration, sign-in, tokens).
    for (const path of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-authorization-server',
      '/oauth/callback/atlassian',
      '/oauth/callback/tempo',
    ]) {
      api.addRoutes({ path, methods: [HttpMethod.GET], integration });
    }
    api.addRoutes({ path: '/authorize', methods: [HttpMethod.GET, HttpMethod.POST], integration });
    api.addRoutes({ path: '/register', methods: [HttpMethod.POST], integration });
    api.addRoutes({ path: '/token', methods: [HttpMethod.POST], integration });

    const aliasTarget = RecordTarget.fromAlias(
      new ApiGatewayv2DomainProperties(domain.regionalDomainName, domain.regionalHostedZoneId),
    );
    // The alias lives in the same zone that ACM validates against.
    new ARecord(this, 'AliasRecord', { zone, recordName: props.domainName, target: aliasTarget });

    new CfnOutput(this, 'McpEndpoint', {
      description: 'MCP Streamable HTTP endpoint',
      value: `https://${props.domainName}/mcp`,
    });
    new CfnOutput(this, 'OAuthCallbackUrls', {
      description: 'Redirect URLs to register in the Atlassian and Tempo OAuth apps',
      value: ['atlassian', 'tempo']
        .map((provider) => `https://${props.domainName}/oauth/callback/${provider}`)
        .join(' '),
    });
    new CfnOutput(this, 'HealthEndpoint', {
      description: 'Unauthenticated health check',
      value: `https://${props.domainName}/health`,
    });
    new CfnOutput(this, 'ApiGatewayEndpoint', {
      description: 'Default execute-api URL of the HTTP API',
      value: api.apiEndpoint,
    });
  }
}
