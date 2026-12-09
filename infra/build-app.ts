import { App, type AppProps, Tags } from 'aws-cdk-lib';
import {
  DEFAULT_LAMBDA_ASSET_PATH,
  DOMAIN_NAME,
  HOSTED_ZONE_ID,
  HOSTED_ZONE_NAME,
  JIRA_BASE_URL,
  OAUTH_SECRET_NAME,
  PROJECT_TAG_KEY,
  PROJECT_TAG_VALUE,
  STACK_NAME,
  TEMPO_AUTHORIZE_URL,
  TEMPO_TOKEN_URL,
  WORKLOG_INSTRUCTIONS,
} from './config.js';
import { JiraMcpStack } from './stack.js';

/** Builds the CDK app. `lambdaAssetPath` context overrides where the bundled handler is read from. */
export function buildApp(props: AppProps = {}): { app: App; stack: JiraMcpStack } {
  const app = new App(props);
  const assetPath: unknown = app.node.tryGetContext('lambdaAssetPath');
  const stack = new JiraMcpStack(app, STACK_NAME, {
    description: 'Jira/Tempo MCP server (Factory managed)',
    jiraBaseUrl: JIRA_BASE_URL,
    oauthSecretName: OAUTH_SECRET_NAME,
    tempoAuthorizeUrl: TEMPO_AUTHORIZE_URL,
    tempoTokenUrl: TEMPO_TOKEN_URL,
    domainName: DOMAIN_NAME,
    hostedZoneId: HOSTED_ZONE_ID,
    hostedZoneName: HOSTED_ZONE_NAME,
    worklogInstructions: WORKLOG_INSTRUCTIONS,
    lambdaAssetPath: typeof assetPath === 'string' && assetPath ? assetPath : DEFAULT_LAMBDA_ASSET_PATH,
  });
  Tags.of(app).add(PROJECT_TAG_KEY, PROJECT_TAG_VALUE);
  return { app, stack };
}
