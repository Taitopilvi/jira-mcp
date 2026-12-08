import type { APIGatewayProxyHandlerV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { getSecrets } from './config.js';
import { createTempoMcpHandler } from './server.js';

// API Gateway HTTP APIs deliver header names lowercased.
const TEMPO_TOKEN_HEADER = 'x-tempo-token';
const JIRA_EMAIL_HEADER = 'x-jira-email';
const JIRA_TOKEN_HEADER = 'x-jira-token';

export const handler: APIGatewayProxyHandlerV2 = async (event): Promise<APIGatewayProxyResultV2> => {
  if (event.requestContext.http.method === 'GET' && event.rawPath.endsWith('/health')) {
    return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"status":"ok"}' };
  }

  // The server holds no credentials of its own: every call runs with the caller's
  // Tempo and Jira tokens, so those headers double as the endpoint's authentication.
  const tempoToken = event.headers[TEMPO_TOKEN_HEADER]?.trim();
  const jiraEmail = event.headers[JIRA_EMAIL_HEADER]?.trim();
  const jiraToken = event.headers[JIRA_TOKEN_HEADER]?.trim();
  if (!tempoToken || !jiraEmail || !jiraToken) {
    return {
      statusCode: 401,
      headers: { 'content-type': 'application/json' },
      body: `{"error":"send ${TEMPO_TOKEN_HEADER}, ${JIRA_EMAIL_HEADER}, and ${JIRA_TOKEN_HEADER} headers"}`,
    };
  }

  // The Jira site URL stays server-side so callers cannot redirect credentials elsewhere.
  const { jiraBaseUrl } = await getSecrets();
  // Tokens can differ per request, so the handler is not cached across invocations.
  const mcpHandler = createTempoMcpHandler(tempoToken, fetch, {
    baseUrl: jiraBaseUrl,
    email: jiraEmail,
    apiToken: jiraToken,
  });
  try {
    const request = toWebRequest(event);
    const response = await mcpHandler.fetch(request);
    return await fromWebResponse(response);
  } finally {
    await mcpHandler.close();
  }
};

function toWebRequest(event: Parameters<APIGatewayProxyHandlerV2>[0]): Request {
  const host = event.headers['x-forwarded-host'] ?? event.headers.host ?? event.requestContext.domainName;
  const query = event.rawQueryString ? `?${event.rawQueryString}` : '';
  const body = event.body
    ? event.isBase64Encoded ? Buffer.from(event.body, 'base64') : event.body
    : undefined;
  return new Request(`https://${host}${event.rawPath}${query}`, {
    method: event.requestContext.http.method,
    headers: event.headers as Record<string, string>,
    body,
  });
}

async function fromWebResponse(response: Response): Promise<APIGatewayProxyResultV2> {
  const headers = Object.fromEntries(response.headers.entries());
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json') || contentType.startsWith('text/')) {
    return { statusCode: response.status, headers, body: await response.text() };
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  return { statusCode: response.status, headers, body: bytes.toString('base64'), isBase64Encoded: true };
}
