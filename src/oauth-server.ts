import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  type AuthInfo,
  type AuthMetadataOptions,
  buildOAuthProtectedResourceMetadata,
  getOAuthProtectedResourceMetadataUrl,
  OAuthError,
  OAuthErrorCode,
  type OAuthTokenVerifier,
  oauthMetadataResponse,
} from '@modelcontextprotocol/server';
import type { OAuthStore } from './oauth-store.js';
import {
  atlassianAuthorizeUrl,
  exchangeAtlassianCode,
  exchangeTempoCode,
  findCloudId,
  jiraApiBaseUrl,
  refreshAtlassian,
  refreshTempo,
  tempoAuthorizeUrl,
  type UpstreamConfig,
  type UpstreamCredentials,
  UpstreamGrantError,
  type UpstreamTokens,
} from './upstream-oauth.js';

const MINUTE = 60;
const DAY = 24 * 60 * MINUTE;
const CLIENT_TTL = 365 * DAY;
const FLOW_TTL = 15 * MINUTE;
const CODE_TTL = 5 * MINUTE;
const ACCESS_TOKEN_TTL = 60 * MINUTE;
/** Refresh tokens and grants slide forward on every use; an idle login lapses after this long. */
const GRANT_TTL = 90 * DAY;
/** Refresh upstream access tokens this long before they expire. */
const REFRESH_MARGIN = MINUTE;

const FLOW_COOKIE = '__Host-mcp_flow';
const MAX_REDIRECT_URIS = 10;
const MAX_BODY_BYTES = 16 * 1024;

interface ClientRecord {
  clientId: string;
  clientName?: string;
  redirectUris: string[];
}

/** One browser sign-in in progress: our consent, then Atlassian, then Tempo. */
interface FlowRecord {
  flowId: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  expiresAt: number;
  approved?: boolean;
  atlassian?: UpstreamTokens;
  cloudId?: string;
}

interface CodeRecord {
  grantId: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
}

/** A user's upstream tokens. `version` guards concurrent refreshes of Atlassian's rotating tokens. */
interface GrantRecord {
  grantId: string;
  clientId: string;
  version: number;
  cloudId: string;
  atlassian: UpstreamTokens;
  tempo: UpstreamTokens;
}

interface TokenRecord {
  grantId: string;
  clientId: string;
  expiresAt: number;
}

/** Upstream credentials for one MCP request. */
export interface UpstreamSession {
  tempoAccessToken: string;
  jiraBaseUrl: string;
  jiraAccessToken: string;
}

export interface OAuthServerOptions extends UpstreamConfig {
  store: OAuthStore;
  /** Loaded lazily so metadata and health requests never need the client secrets. */
  credentials: () => Promise<UpstreamCredentials>;
  fetcher?: typeof fetch;
}

/**
 * OAuth 2.1 authorization server for MCP clients that brokers Atlassian and Tempo consent.
 *
 * MCP clients register dynamically and use PKCE; they only ever see this server's opaque tokens.
 * Upstream tokens stay in the store, keyed by grant, and are refreshed on demand. Because the
 * upstream apps use one static client ID, every sign-in first shows this server's own consent page
 * naming the requesting client (MCP confused-deputy mitigation).
 */
export class OAuthServer {
  readonly resourceUrl: URL;
  readonly resourceMetadataUrl: string;
  private readonly metadata: AuthMetadataOptions;
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: OAuthServerOptions) {
    const base = options.publicBaseUrl;
    this.fetcher = options.fetcher ?? fetch;
    this.resourceUrl = new URL(`${base}/mcp`);
    this.resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(this.resourceUrl);
    this.metadata = {
      resourceServerUrl: this.resourceUrl,
      resourceName: 'Jira and Tempo MCP',
      oauthMetadata: {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        authorization_response_iss_parameter_supported: true,
      },
    };
    // Validates the issuer once, at construction, rather than on the first discovery request.
    buildOAuthProtectedResourceMetadata(this.metadata);
  }

  readonly verifier: OAuthTokenVerifier = {
    verifyAccessToken: async (token: string): Promise<AuthInfo> => {
      const record = await this.options.store.get<TokenRecord>(`access#${hash(token)}`);
      if (!record) throw new OAuthError(OAuthErrorCode.InvalidToken, 'Unknown or expired access token');
      return {
        token,
        clientId: record.clientId,
        scopes: [],
        expiresAt: record.expiresAt,
        resource: this.resourceUrl,
        extra: { grantId: record.grantId },
      };
    },
  };

  /** Serves the discovery documents and OAuth endpoints; undefined for any other path. */
  async handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '');
    const method = request.method;
    try {
      // Clients that cannot use the path-aware location fall back to the root document.
      if (path === '/.well-known/oauth-protected-resource' && method === 'GET') {
        return Response.json(buildOAuthProtectedResourceMetadata(this.metadata), {
          headers: { 'access-control-allow-origin': '*' },
        });
      }
      const discovery = oauthMetadataResponse(request, this.metadata);
      if (discovery) return discovery;

      if (path === '/register' && method === 'POST') return await this.register(request);
      if (path === '/authorize' && method === 'GET') return await this.authorize(url);
      if (path === '/authorize' && method === 'POST') return await this.consent(request);
      if (path === '/oauth/callback/atlassian' && method === 'GET') return await this.atlassianCallback(request, url);
      if (path === '/oauth/callback/tempo' && method === 'GET') return await this.tempoCallback(request, url);
      if (path === '/token' && method === 'POST') return await this.token(request);
      return undefined;
    } catch (error) {
      if (error instanceof OAuthError) return oauthErrorResponse(error);
      console.error(error);
      return path === '/token' || path === '/register'
        ? oauthErrorResponse(new OAuthError(OAuthErrorCode.ServerError, 'Internal error'), 500)
        : messagePage(500, 'Sign-in failed', 'Something went wrong. Start the sign-in again from your MCP client.');
    }
  }

  /**
   * Resolves the upstream tokens behind an MCP access token, refreshing any that are about to
   * expire. Returns undefined when the user must sign in again.
   */
  async upstreamSession(grantId: string): Promise<UpstreamSession | undefined> {
    const { store } = this.options;
    const key = `grant#${grantId}`;
    for (let attempt = 0; attempt < 3; attempt++) {
      const grant = await store.get<GrantRecord>(key);
      if (!grant) return undefined;
      const refreshAtlassianNow = expiring(grant.atlassian);
      const refreshTempoNow = expiring(grant.tempo);
      if (!refreshAtlassianNow && !refreshTempoNow) return session(grant);
      if ((refreshAtlassianNow && !grant.atlassian.refreshToken) || (refreshTempoNow && !grant.tempo.refreshToken)) {
        await store.delete(key);
        return undefined;
      }

      const credentials = await this.options.credentials();
      let next: GrantRecord;
      try {
        next = {
          ...grant,
          version: grant.version + 1,
          atlassian: refreshAtlassianNow
            ? rotate(
                grant.atlassian,
                await refreshAtlassian(credentials.atlassian, grant.atlassian.refreshToken!, this.fetcher),
              )
            : grant.atlassian,
          tempo: refreshTempoNow
            ? rotate(
                grant.tempo,
                await refreshTempo(this.options, credentials.tempo, grant.tempo.refreshToken!, this.fetcher),
              )
            : grant.tempo,
        };
      } catch (error) {
        if (!(error instanceof UpstreamGrantError)) throw error;
        // A concurrent request may have rotated the refresh token first; use its result if so.
        const current = await store.get<GrantRecord>(key);
        if (current && current.version !== grant.version) continue;
        console.warn(`Upstream refresh refused for grant ${grantId}: ${error.message}`);
        await store.delete(key);
        return undefined;
      }
      if (await store.putIfVersion(key, next, now() + GRANT_TTL, grant.version)) return session(next);
      // Another request stored a newer grant meanwhile; read it again.
    }
    throw new Error('Could not refresh Jira and Tempo tokens; try again');
  }

  private async register(request: Request): Promise<Response> {
    const body = await readBody(request);
    let metadata: Record<string, unknown>;
    try {
      metadata = JSON.parse(body) as Record<string, unknown>;
    } catch {
      return registrationError('invalid_client_metadata', 'Body must be JSON client metadata');
    }
    const redirectUris = metadata.redirect_uris;
    if (
      !Array.isArray(redirectUris) ||
      redirectUris.length === 0 ||
      redirectUris.length > MAX_REDIRECT_URIS ||
      !redirectUris.every((uri) => typeof uri === 'string' && isAllowedRedirectUri(uri))
    ) {
      return registrationError(
        'invalid_redirect_uri',
        'redirect_uris must list 1-10 https, loopback http, or private-use scheme URIs without fragments',
      );
    }
    const authMethod = metadata.token_endpoint_auth_method ?? 'none';
    if (authMethod !== 'none') {
      return registrationError('invalid_client_metadata', 'Only public clients (token_endpoint_auth_method "none")');
    }
    const grantTypes = metadata.grant_types ?? ['authorization_code', 'refresh_token'];
    if (
      !Array.isArray(grantTypes) ||
      !grantTypes.every((type) => type === 'authorization_code' || type === 'refresh_token')
    ) {
      return registrationError('invalid_client_metadata', 'Only authorization_code and refresh_token grants');
    }
    const clientName =
      typeof metadata.client_name === 'string' ? metadata.client_name.trim().slice(0, 100) || undefined : undefined;

    const client: ClientRecord = { clientId: randomToken(), clientName, redirectUris: redirectUris as string[] };
    await this.options.store.put(`client#${client.clientId}`, client, now() + CLIENT_TTL);
    return Response.json(
      {
        client_id: client.clientId,
        client_id_issued_at: now(),
        client_name: client.clientName,
        redirect_uris: client.redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      { status: 201, headers: { 'cache-control': 'no-store' } },
    );
  }

  private async authorize(url: URL): Promise<Response> {
    const params = url.searchParams;
    const clientId = params.get('client_id');
    const client = clientId ? await this.options.store.get<ClientRecord>(`client#${clientId}`) : undefined;
    if (!client) {
      return messagePage(400, 'Unknown client', 'This MCP client is not registered. Remove and re-add the server.');
    }
    const redirectUri = params.get('redirect_uri');
    if (!redirectUri || !client.redirectUris.some((registered) => redirectUriMatches(registered, redirectUri))) {
      return messagePage(400, 'Invalid redirect', 'The redirect_uri is not registered for this MCP client.');
    }
    // From here on errors go back to the client, as OAuth requires once the redirect URI is trusted.
    const state = params.get('state') ?? undefined;
    if (params.get('response_type') !== 'code') {
      return this.redirectToClient(redirectUri, { error: 'unsupported_response_type', state });
    }
    const codeChallenge = params.get('code_challenge');
    if (!codeChallenge || params.get('code_challenge_method') !== 'S256') {
      return this.redirectToClient(redirectUri, {
        error: 'invalid_request',
        error_description: 'PKCE with code_challenge_method S256 is required',
        state,
      });
    }
    const resource = params.get('resource');
    if (resource && !this.isOwnResource(resource)) {
      return this.redirectToClient(redirectUri, { error: 'invalid_target', state });
    }

    const flow: FlowRecord = {
      flowId: randomToken(),
      clientId: client.clientId,
      redirectUri,
      codeChallenge,
      state,
      expiresAt: now() + FLOW_TTL,
    };
    await this.options.store.put(`flow#${flow.flowId}`, flow, flow.expiresAt);
    return htmlPage(200, 'Sign in to Jira and Tempo', consentBody(client, redirectUri, flow.flowId), {
      'set-cookie': flowCookie(flow.flowId, FLOW_TTL),
    });
  }

  private async consent(request: Request): Promise<Response> {
    const form = new URLSearchParams(await readBody(request));
    const flowId = readCookie(request, FLOW_COOKIE);
    // The SameSite=Lax cookie must match the form, so another site cannot post this consent.
    const flow = flowId && form.get('flow') === flowId ? await this.loadFlow(flowId) : undefined;
    if (!flow) return expiredFlowPage();
    if (form.get('action') !== 'approve') {
      await this.options.store.delete(`flow#${flow.flowId}`);
      return this.redirectToClient(flow.redirectUri, { error: 'access_denied', state: flow.state }, clearFlowCookie());
    }
    await this.options.store.put(`flow#${flow.flowId}`, { ...flow, approved: true }, flow.expiresAt);
    const credentials = await this.options.credentials();
    return redirect(atlassianAuthorizeUrl(this.options, credentials.atlassian, flow.flowId));
  }

  private async atlassianCallback(request: Request, url: URL): Promise<Response> {
    const flow = await this.callbackFlow(request, url, true);
    if (!flow?.approved) return expiredFlowPage();
    const code = url.searchParams.get('code');
    if (url.searchParams.get('error') || !code) return this.abandon(flow, 'Atlassian sign-in was cancelled');

    const credentials = await this.options.credentials();
    let atlassian: UpstreamTokens;
    try {
      atlassian = await exchangeAtlassianCode(this.options, credentials.atlassian, code, this.fetcher);
    } catch (error) {
      if (error instanceof UpstreamGrantError) return this.abandon(flow, 'Atlassian refused the sign-in');
      throw error;
    }
    const cloudId = await findCloudId(this.options, atlassian.accessToken, this.fetcher);
    if (!cloudId) return this.abandon(flow, `The Atlassian consent does not include ${this.options.jiraBaseUrl}`);

    await this.options.store.put(`flow#${flow.flowId}`, { ...flow, atlassian, cloudId }, flow.expiresAt);
    return redirect(tempoAuthorizeUrl(this.options, credentials.tempo, flow.flowId));
  }

  private async tempoCallback(request: Request, url: URL): Promise<Response> {
    // Tempo's authorize page may not echo `state`; the flow cookie still binds the browser.
    const flow = await this.callbackFlow(request, url, false);
    if (!flow?.approved || !flow.atlassian || !flow.cloudId) return expiredFlowPage();
    const code = url.searchParams.get('code');
    if (url.searchParams.get('error') || !code) return this.abandon(flow, 'Tempo sign-in was cancelled');

    const credentials = await this.options.credentials();
    let tempo: UpstreamTokens;
    try {
      tempo = await exchangeTempoCode(this.options, credentials.tempo, code, this.fetcher);
    } catch (error) {
      if (error instanceof UpstreamGrantError) return this.abandon(flow, 'Tempo refused the sign-in');
      throw error;
    }
    if (!(await this.options.store.take(`flow#${flow.flowId}`))) return expiredFlowPage();

    const grant: GrantRecord = {
      grantId: randomToken(),
      clientId: flow.clientId,
      version: 1,
      cloudId: flow.cloudId,
      atlassian: flow.atlassian,
      tempo,
    };
    await this.options.store.put(`grant#${grant.grantId}`, grant, now() + GRANT_TTL);
    const authorizationCode = randomToken();
    const codeRecord: CodeRecord = {
      grantId: grant.grantId,
      clientId: flow.clientId,
      redirectUri: flow.redirectUri,
      codeChallenge: flow.codeChallenge,
    };
    await this.options.store.put(`code#${hash(authorizationCode)}`, codeRecord, now() + CODE_TTL);
    return this.redirectToClient(flow.redirectUri, { code: authorizationCode, state: flow.state }, clearFlowCookie());
  }

  private async token(request: Request): Promise<Response> {
    const form = new URLSearchParams(await readBody(request));
    const clientId = form.get('client_id');
    if (!clientId) throw new OAuthError(OAuthErrorCode.InvalidClient, 'client_id is required');
    const resource = form.get('resource');
    if (resource && !this.isOwnResource(resource)) {
      throw new OAuthError(OAuthErrorCode.InvalidTarget, `Tokens are only issued for ${this.resourceUrl.href}`);
    }

    switch (form.get('grant_type')) {
      case 'authorization_code': {
        const code = form.get('code');
        const verifier = form.get('code_verifier');
        const record = code ? await this.options.store.take<CodeRecord>(`code#${hash(code)}`) : undefined;
        if (
          !record ||
          record.clientId !== clientId ||
          record.redirectUri !== form.get('redirect_uri') ||
          !verifier ||
          !pkceMatches(verifier, record.codeChallenge)
        ) {
          throw new OAuthError(OAuthErrorCode.InvalidGrant, 'Invalid authorization code');
        }
        return this.issueTokens(record.grantId, clientId);
      }
      case 'refresh_token': {
        const refreshToken = form.get('refresh_token');
        const record = refreshToken
          ? await this.options.store.take<TokenRecord>(`refresh#${hash(refreshToken)}`)
          : undefined;
        if (!record || record.clientId !== clientId || !(await this.options.store.get(`grant#${record.grantId}`))) {
          throw new OAuthError(OAuthErrorCode.InvalidGrant, 'Invalid refresh token');
        }
        return this.issueTokens(record.grantId, clientId);
      }
      default:
        throw new OAuthError(OAuthErrorCode.UnsupportedGrantType, 'Use authorization_code or refresh_token');
    }
  }

  private async issueTokens(grantId: string, clientId: string): Promise<Response> {
    const accessToken = randomToken();
    const refreshToken = randomToken();
    const expiresAt = now() + ACCESS_TOKEN_TTL;
    await this.options.store.put(`access#${hash(accessToken)}`, { grantId, clientId, expiresAt }, expiresAt);
    await this.options.store.put(
      `refresh#${hash(refreshToken)}`,
      { grantId, clientId, expiresAt: now() + GRANT_TTL },
      now() + GRANT_TTL,
    );
    return Response.json(
      {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: ACCESS_TOKEN_TTL,
        refresh_token: refreshToken,
      },
      { headers: { 'cache-control': 'no-store', pragma: 'no-cache' } },
    );
  }

  private async loadFlow(flowId: string): Promise<FlowRecord | undefined> {
    return this.options.store.get<FlowRecord>(`flow#${flowId}`);
  }

  /** The flow cookie identifies the browser's sign-in; `state`, when echoed, must agree with it. */
  private async callbackFlow(request: Request, url: URL, requireState: boolean): Promise<FlowRecord | undefined> {
    const flowId = readCookie(request, FLOW_COOKIE);
    const state = url.searchParams.get('state');
    if (!flowId || (requireState ? state !== flowId : state !== null && state !== flowId)) return undefined;
    return this.loadFlow(flowId);
  }

  private async abandon(flow: FlowRecord, description: string): Promise<Response> {
    await this.options.store.delete(`flow#${flow.flowId}`);
    return this.redirectToClient(
      flow.redirectUri,
      { error: 'access_denied', error_description: description, state: flow.state },
      clearFlowCookie(),
    );
  }

  private redirectToClient(
    redirectUri: string,
    params: Record<string, string | undefined>,
    headers: Record<string, string> = {},
  ): Response {
    const target = new URL(redirectUri);
    for (const [name, value] of Object.entries({ ...params, iss: this.options.publicBaseUrl })) {
      if (value !== undefined) target.searchParams.set(name, value);
    }
    return redirect(target.href, headers);
  }

  private isOwnResource(resource: string): boolean {
    const normalized = resource.replace(/#.*$/, '').replace(/\/$/, '');
    return normalized === this.resourceUrl.href || normalized === this.options.publicBaseUrl;
  }
}

function session(grant: GrantRecord): UpstreamSession {
  return {
    tempoAccessToken: grant.tempo.accessToken,
    jiraBaseUrl: jiraApiBaseUrl(grant.cloudId),
    jiraAccessToken: grant.atlassian.accessToken,
  };
}

function expiring(tokens: UpstreamTokens): boolean {
  return tokens.expiresAt !== undefined && tokens.expiresAt - REFRESH_MARGIN <= now();
}

/** Keeps the previous refresh token when a provider does not rotate it. */
function rotate(previous: UpstreamTokens, next: UpstreamTokens): UpstreamTokens {
  return { ...next, refreshToken: next.refreshToken ?? previous.refreshToken };
}

function now(): number {
  return Math.floor(Date.now() / 1000);
}

function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Tokens and codes are stored only as hashes, so a store read does not yield usable credentials. */
function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const FORBIDDEN_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:']);

export function isAllowedRedirectUri(uri: string): boolean {
  if (uri.length > 2000) return false;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.hash || uri.includes('#')) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:') return LOOPBACK_HOSTS.has(url.hostname);
  // Private-use schemes for native apps (RFC 8252 §7.1), e.g. cursor://.
  return /^[a-z][a-z0-9+.-]*:$/.test(url.protocol) && !FORBIDDEN_SCHEMES.has(url.protocol);
}

/** Exact match, except that loopback redirects may use any port (RFC 8252 §7.3). */
export function redirectUriMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  try {
    const a = new URL(registered);
    const b = new URL(requested);
    return (
      a.protocol === 'http:' &&
      b.protocol === 'http:' &&
      LOOPBACK_HOSTS.has(a.hostname) &&
      a.hostname === b.hostname &&
      a.pathname === b.pathname &&
      a.search === b.search &&
      !b.hash
    );
  } catch {
    return false;
  }
}

async function readBody(request: Request): Promise<string> {
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) throw new OAuthError(OAuthErrorCode.InvalidRequest, 'Request body too large');
  return body;
}

function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return undefined;
}

function flowCookie(value: string, maxAge: number): string {
  return `${FLOW_COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

function clearFlowCookie(): Record<string, string> {
  return { 'set-cookie': flowCookie('', 0) };
}

function redirect(location: string, headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store', ...headers } });
}

function oauthErrorResponse(error: OAuthError, status = 400): Response {
  const code = error.code === OAuthErrorCode.InvalidClient ? 401 : status;
  return Response.json(error.toResponseObject(), { status: code, headers: { 'cache-control': 'no-store' } });
}

function registrationError(error: string, description: string): Response {
  return Response.json({ error, error_description: description }, { status: 400 });
}

function expiredFlowPage(): Response {
  return messagePage(
    400,
    'Sign-in expired',
    'This sign-in session is invalid or has expired. Start the sign-in again from your MCP client.',
    clearFlowCookie(),
  );
}

function consentBody(client: ClientRecord, redirectUri: string, flowId: string): string {
  const name = client.clientName ?? 'An unnamed MCP client';
  const target = new URL(redirectUri);
  const destination = target.protocol === 'https:' || target.protocol === 'http:' ? target.host : target.protocol;
  return `
    <p><strong>${escapeHtml(name)}</strong> wants to use Jira and Tempo as you.</p>
    <p>It will be able to read Jira issues and users and to create, change and delete your Tempo worklogs.
    Its sign-in will be returned to <code>${escapeHtml(destination)}</code>.</p>
    <p>Continue only if you started this sign-in from your own MCP client.</p>
    <form method="post" action="/authorize">
      <input type="hidden" name="flow" value="${escapeHtml(flowId)}">
      <button type="submit" name="action" value="approve">Continue to Atlassian and Tempo</button>
      <button type="submit" name="action" value="deny">Cancel</button>
    </form>`;
}

/** `body` is trusted HTML; use {@link messagePage} for plain text. */
function htmlPage(status: number, title: string, body: string, headers: Record<string, string> = {}): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem}button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}</style>
</head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      'x-frame-options': 'DENY',
      ...headers,
    },
  });
}

function messagePage(status: number, title: string, message: string, headers: Record<string, string> = {}): Response {
  return htmlPage(status, title, `<p>${escapeHtml(message)}</p>`, headers);
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
  );
}
