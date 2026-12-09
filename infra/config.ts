/** Non-secret production settings for the Jira MCP stack. Credentials never belong here. */
export const PROJECT_TAG_KEY = 'factory:project';
export const PROJECT_TAG_VALUE = 'prj_3d7a81bd';

export const STACK_NAME = 'jira-mcp';

/** The only Jira Cloud site users can authorize; the server calls it through the Atlassian API gateway. */
export const JIRA_BASE_URL = 'https://taitopilvi.atlassian.net';

/**
 * Name of the existing Secrets Manager secret holding the Atlassian and Tempo OAuth app credentials,
 * created outside the stack: `{"atlassianClientId","atlassianClientSecret","tempoClientId","tempoClientSecret"}`.
 * Only its name is configured here; the values never enter the repository or the template.
 */
export const OAUTH_SECRET_NAME = 'jira-mcp/oauth';

/** Tempo's OAuth authorize page (served inside the Jira site) and token endpoint. */
export const TEMPO_AUTHORIZE_URL = `${JIRA_BASE_URL}/plugins/servlet/ac/io.tempo.jira/oauth-authorize/`;
export const TEMPO_TOKEN_URL = 'https://api.tempo.io/oauth/token/';

/** Directory holding the esbuild bundle produced by `npm run bundle`. */
export const DEFAULT_LAMBDA_ASSET_PATH = 'dist/lambda';

/** Public hostname served by the API Gateway custom domain. */
export const DOMAIN_NAME = 'jira-mcp.taitopilvi.app';

/**
 * Existing Route 53 hosted zone for `taitopilvi.app` in account 729867313907. The CHG-2 reviewer
 * confirmed it is the active public hosted zone for the corrected `.app` domain. Referenced by
 * explicit attributes so synthesis never performs a lookup. CloudFormation/ACM creates the
 * certificate's DNS validation record in this zone during deployment; synthesis itself cannot prove
 * the zone is public, delegated, or that CAA allows Amazon.
 */
export const HOSTED_ZONE_ID = 'Z02981463O900APNVEBFN';
export const HOSTED_ZONE_NAME = 'taitopilvi.app';

/**
 * Optional, non-secret override of the MCP server's worklog instructions (`DEFAULT_WORKLOG_INSTRUCTIONS` in
 * `src/server.ts`), set as the Lambda's `WORKLOG_INSTRUCTIONS` variable. `undefined` sets no variable and keeps the
 * built-in default. Newlines may be real line breaks or `\n`. All Lambda environment variables share a 4 KB limit.
 */
export const WORKLOG_INSTRUCTIONS: string | undefined = undefined;
