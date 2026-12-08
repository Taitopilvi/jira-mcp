import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { CorsHttpMethod, HttpApi, HttpMethod } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { Architecture, Code, Function, Runtime } from 'aws-cdk-lib/aws-lambda';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import type { Construct } from 'constructs';

export interface JiraMcpStackProps extends StackProps {
  /** Jira Cloud site URL; not a secret. */
  readonly jiraBaseUrl: string;
  /** Directory containing the bundled handler `app.cjs`. */
  readonly lambdaAssetPath: string;
}

/**
 * Environment-agnostic production stack: it synthesises without AWS credentials,
 * an account id, or context lookups, so Factory can build it offline.
 */
export class JiraMcpStack extends Stack {
  constructor(scope: Construct, id: string, props: JiraMcpStackProps) {
    super(scope, id, props);

    if (!/^https:\/\/\S+$/.test(props.jiraBaseUrl)) {
      throw new Error(`jiraBaseUrl must be an https URL, got ${props.jiraBaseUrl}`);
    }

    // An explicit log group so it carries the project tag and a bounded retention.
    const logGroup = new LogGroup(this, 'McpFunctionLogs', {
      retention: RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });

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
        NODE_OPTIONS: '--enable-source-maps',
      },
    });

    const api = new HttpApi(this, 'McpApi', {
      description: 'MCP Streamable HTTP endpoint for Tempo and Jira',
      corsPreflight: {
        allowHeaders: [
          'content-type',
          'mcp-protocol-version',
          'mcp-session-id',
          'x-tempo-token',
          'x-jira-email',
          'x-jira-token',
        ],
        allowMethods: [CorsHttpMethod.POST, CorsHttpMethod.GET, CorsHttpMethod.DELETE, CorsHttpMethod.OPTIONS],
        allowOrigins: ['*'],
      },
    });

    const integration = new HttpLambdaIntegration('McpIntegration', fn);
    api.addRoutes({ path: '/mcp', methods: [HttpMethod.ANY], integration });
    api.addRoutes({ path: '/health', methods: [HttpMethod.GET], integration });

    new CfnOutput(this, 'ApiGatewayEndpoint', {
      description: 'Default execute-api URL of the HTTP API',
      value: api.apiEndpoint,
    });
  }
}
