import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import {
  bearerAuthChallengeResponse,
  OAuthError,
  OAuthErrorCode,
  requireBearerAuth,
} from '@modelcontextprotocol/server';
import type { APIGatewayProxyEventV2, APIGatewayProxyHandlerV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import * as z from 'zod/v4';
import { indexPage } from './index-page.js';
import { OAuthServer } from './oauth-server.js';
import { DynamoOAuthStore } from './oauth-store.js';
import { createTempoMcpHandler } from './server.js';
import type { UpstreamCredentials } from './upstream-oauth.js';

/**
 * Builds the Lambda handler. `getOAuth` is called per request so tests can inject a server, and
 * production builds it once from the environment on first use.
 */
export function createHandler(getOAuth: () => OAuthServer, fetcher: typeof fetch = fetch): APIGatewayProxyHandlerV2 {
  return async (event): Promise<APIGatewayProxyResultV2> => {
    if (event.requestContext.http.method === 'GET' && event.rawPath.endsWith('/health')) {
      return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"status":"ok"}' };
    }
    // The public setup page needs no OAuth configuration, so a missing secret or table can't break it.
    if (event.requestContext.http.method === 'GET' && event.rawPath === '/') {
      return fromWebResponse(indexPage());
    }

    const oauth = getOAuth();
    const request = toWebRequest(event);
    if (event.rawPath.replace(/\/+$/, '') !== '/mcp') {
      const response = await oauth.handle(request);
      return fromWebResponse(response ?? Response.json({ error: 'not_found' }, { status: 404 }));
    }

    // Every MCP request carries one of this server's access tokens; the upstream Jira and Tempo
    // tokens behind it never leave the server.
    const auth = await requireBearerAuth({
      verifier: oauth.verifier,
      resourceMetadataUrl: oauth.resourceMetadataUrl,
      expectedResource: oauth.resourceUrl,
    })(request);
    if (auth instanceof Response) return fromWebResponse(auth);
    const upstream = await oauth.upstreamSession(String(auth.extra?.grantId));
    if (!upstream) {
      const error = new OAuthError(OAuthErrorCode.InvalidToken, 'Sign in to Jira and Tempo again');
      return fromWebResponse(bearerAuthChallengeResponse(error, { resourceMetadataUrl: oauth.resourceMetadataUrl }));
    }

    // Tokens differ per user, so the MCP handler is not cached across invocations.
    const mcpHandler = createTempoMcpHandler(upstream.tempoAccessToken, fetcher, {
      baseUrl: upstream.jiraBaseUrl,
      accessToken: upstream.jiraAccessToken,
    });
    try {
      return await fromWebResponse(await mcpHandler.fetch(request));
    } finally {
      await mcpHandler.close();
    }
  };
}

let productionOAuth: OAuthServer | undefined;

export const handler = createHandler(() => (productionOAuth ??= oauthFromEnvironment()));

const credentialsSchema = z.object({
  atlassianClientId: z.string().min(1),
  atlassianClientSecret: z.string().min(1),
  tempoClientId: z.string().min(1),
  tempoClientSecret: z.string().min(1),
});

function oauthFromEnvironment(): OAuthServer {
  const env = (name: string): string => {
    const value = process.env[name];
    if (!value) throw new Error(`${name} is not configured`);
    return value;
  };
  const secretId = env('OAUTH_SECRET_ID');
  const secrets = new SecretsManagerClient({});
  let credentials: Promise<UpstreamCredentials> | undefined;
  const loadCredentials = async (): Promise<UpstreamCredentials> => {
    const { SecretString } = await secrets.send(new GetSecretValueCommand({ SecretId: secretId }));
    const parsed = credentialsSchema.parse(JSON.parse(SecretString ?? '{}'));
    return {
      atlassian: { clientId: parsed.atlassianClientId, clientSecret: parsed.atlassianClientSecret },
      tempo: { clientId: parsed.tempoClientId, clientSecret: parsed.tempoClientSecret },
    };
  };

  return new OAuthServer({
    store: new DynamoOAuthStore(env('OAUTH_TABLE_NAME')),
    publicBaseUrl: env('PUBLIC_BASE_URL'),
    // The Jira site stays server-side so users can only authorize the configured site.
    jiraBaseUrl: env('JIRA_BASE_URL'),
    tempoAuthorizeUrl: env('TEMPO_AUTHORIZE_URL'),
    tempoTokenUrl: env('TEMPO_TOKEN_URL'),
    // Cached for the container's lifetime; a failed load is retried on the next request.
    credentials: () =>
      (credentials ??= loadCredentials().catch((error: unknown) => {
        credentials = undefined;
        throw error;
      })),
  });
}

function toWebRequest(event: APIGatewayProxyEventV2): Request {
  const host = event.headers['x-forwarded-host'] ?? event.headers.host ?? event.requestContext.domainName;
  const query = event.rawQueryString ? `?${event.rawQueryString}` : '';
  const body = event.body ? (event.isBase64Encoded ? Buffer.from(event.body, 'base64') : event.body) : undefined;
  const headers = new Headers(event.headers as Record<string, string>);
  // HTTP API payload v2 moves cookies out of the headers.
  if (event.cookies?.length) headers.set('cookie', event.cookies.join('; '));
  return new Request(`https://${host}${event.rawPath}${query}`, {
    method: event.requestContext.http.method,
    headers,
    body,
  });
}

async function fromWebResponse(response: Response): Promise<APIGatewayProxyResultV2> {
  const cookies = response.headers.getSetCookie();
  const headers = Object.fromEntries([...response.headers.entries()].filter(([name]) => name !== 'set-cookie'));
  const extra = cookies.length ? { cookies } : {};
  const contentType = response.headers.get('content-type') ?? '';
  if (!response.body || contentType.includes('application/json') || contentType.startsWith('text/')) {
    return { statusCode: response.status, headers, body: await response.text(), ...extra };
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  return { statusCode: response.status, headers, body: bytes.toString('base64'), isBase64Encoded: true, ...extra };
}
