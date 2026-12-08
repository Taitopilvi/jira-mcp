/**
 * OAuth 2.0 clients for the two upstream services. Neither Atlassian nor Tempo supports dynamic client
 * registration, so this server holds one registered app per service and brokers user consent to them.
 */

export interface OAuthAppCredentials {
  clientId: string;
  clientSecret: string;
}

export interface UpstreamCredentials {
  atlassian: OAuthAppCredentials;
  tempo: OAuthAppCredentials;
}

export interface UpstreamConfig {
  /** Public origin of this server, e.g. `https://jira-mcp.taitopilvi.app`; callbacks live under it. */
  publicBaseUrl: string;
  /** The only Jira Cloud site users may authorize; its cloud ID is resolved from Atlassian consent. */
  jiraBaseUrl: string;
  tempoAuthorizeUrl: string;
  tempoTokenUrl: string;
}

export interface UpstreamTokens {
  accessToken: string;
  refreshToken?: string;
  /** Seconds since epoch; absent when the provider does not report a lifetime. */
  expiresAt?: number;
}

export const ATLASSIAN_AUTHORIZE_URL = 'https://auth.atlassian.com/authorize';
export const ATLASSIAN_TOKEN_URL = 'https://auth.atlassian.com/oauth/token';
export const ATLASSIAN_RESOURCES_URL = 'https://api.atlassian.com/oauth/token/accessible-resources';
/** `read:jira-user` for user search, `read:jira-work` for issue search, `offline_access` for refresh tokens. */
export const ATLASSIAN_SCOPES = ['read:jira-user', 'read:jira-work', 'offline_access'];

/** The upstream refused a code or refresh token; the user has to sign in again. */
export class UpstreamGrantError extends Error {}

export function callbackUrl(config: UpstreamConfig, provider: 'atlassian' | 'tempo'): string {
  return `${config.publicBaseUrl}/oauth/callback/${provider}`;
}

export function atlassianAuthorizeUrl(config: UpstreamConfig, app: OAuthAppCredentials, state: string): string {
  const params = new URLSearchParams({
    audience: 'api.atlassian.com',
    client_id: app.clientId,
    scope: ATLASSIAN_SCOPES.join(' '),
    redirect_uri: callbackUrl(config, 'atlassian'),
    state,
    response_type: 'code',
    prompt: 'consent',
  });
  return `${ATLASSIAN_AUTHORIZE_URL}?${params}`;
}

export function tempoAuthorizeUrl(config: UpstreamConfig, app: OAuthAppCredentials, state: string): string {
  const params = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: callbackUrl(config, 'tempo'),
    state,
  });
  return `${config.tempoAuthorizeUrl}?${params}`;
}

export async function exchangeAtlassianCode(
  config: UpstreamConfig,
  app: OAuthAppCredentials,
  code: string,
  fetcher: typeof fetch,
): Promise<UpstreamTokens> {
  return tokenRequest('Atlassian', ATLASSIAN_TOKEN_URL, 'json', fetcher, {
    grant_type: 'authorization_code',
    client_id: app.clientId,
    client_secret: app.clientSecret,
    code,
    redirect_uri: callbackUrl(config, 'atlassian'),
  });
}

/** Atlassian rotates refresh tokens: the returned token replaces the one sent. */
export async function refreshAtlassian(
  app: OAuthAppCredentials,
  refreshToken: string,
  fetcher: typeof fetch,
): Promise<UpstreamTokens> {
  return tokenRequest('Atlassian', ATLASSIAN_TOKEN_URL, 'json', fetcher, {
    grant_type: 'refresh_token',
    client_id: app.clientId,
    client_secret: app.clientSecret,
    refresh_token: refreshToken,
  });
}

export async function exchangeTempoCode(
  config: UpstreamConfig,
  app: OAuthAppCredentials,
  code: string,
  fetcher: typeof fetch,
): Promise<UpstreamTokens> {
  return tokenRequest('Tempo', config.tempoTokenUrl, 'form', fetcher, {
    grant_type: 'authorization_code',
    client_id: app.clientId,
    client_secret: app.clientSecret,
    code,
    redirect_uri: callbackUrl(config, 'tempo'),
  });
}

export async function refreshTempo(
  config: UpstreamConfig,
  app: OAuthAppCredentials,
  refreshToken: string,
  fetcher: typeof fetch,
): Promise<UpstreamTokens> {
  return tokenRequest('Tempo', config.tempoTokenUrl, 'form', fetcher, {
    grant_type: 'refresh_token',
    client_id: app.clientId,
    client_secret: app.clientSecret,
    refresh_token: refreshToken,
    redirect_uri: callbackUrl(config, 'tempo'),
  });
}

/**
 * Returns the cloud ID of the configured Jira site, or undefined when the user's Atlassian consent
 * does not cover it. Calls go to `https://api.atlassian.com/ex/jira/{cloudId}`, never a caller URL.
 */
export async function findCloudId(
  config: UpstreamConfig,
  accessToken: string,
  fetcher: typeof fetch,
): Promise<string | undefined> {
  const response = await fetcher(ATLASSIAN_RESOURCES_URL, {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`Atlassian accessible-resources returned ${response.status}: ${await detail(response)}`);
  }
  const sites = (await response.json()) as Array<{ id: string; url: string }>;
  const wanted = normalizeSite(config.jiraBaseUrl);
  return sites.find((site) => normalizeSite(site.url) === wanted)?.id;
}

export function jiraApiBaseUrl(cloudId: string): string {
  return `https://api.atlassian.com/ex/jira/${encodeURIComponent(cloudId)}`;
}

async function tokenRequest(
  provider: string,
  url: string,
  encoding: 'json' | 'form',
  fetcher: typeof fetch,
  body: Record<string, string>,
): Promise<UpstreamTokens> {
  const response = await fetcher(url, {
    method: 'POST',
    headers: {
      'content-type': encoding === 'json' ? 'application/json' : 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: encoding === 'json' ? JSON.stringify(body) : new URLSearchParams(body).toString(),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const text = await detail(response);
    // 400/401 from a token endpoint means the code or refresh token is no longer usable.
    if (response.status === 400 || response.status === 401) {
      throw new UpstreamGrantError(`${provider} token endpoint returned ${response.status}: ${text}`);
    }
    throw new Error(`${provider} token endpoint returned ${response.status}: ${text}`);
  }
  const payload = (await response.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!payload.access_token) throw new Error(`${provider} token endpoint returned no access token`);
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    expiresAt: typeof payload.expires_in === 'number' ? Math.floor(Date.now() / 1000) + payload.expires_in : undefined,
  };
}

async function detail(response: Response): Promise<string> {
  return (await response.text()).slice(0, 500);
}

function normalizeSite(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}
