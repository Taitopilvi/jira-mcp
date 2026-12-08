/** Non-secret production settings for the Jira MCP stack. Credentials never belong here. */
export const PROJECT_TAG_KEY = 'factory:project';
export const PROJECT_TAG_VALUE = 'prj_3d7a81bd';

export const STACK_NAME = 'jira-mcp';

/** Jira Cloud site the server talks to; callers supply only their own email and API token. */
export const JIRA_BASE_URL = 'https://taitopilvi.atlassian.net';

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
