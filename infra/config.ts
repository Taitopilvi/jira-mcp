/** Non-secret production settings for the Jira MCP stack. Credentials never belong here. */
export const PROJECT_TAG_KEY = 'factory:project';
export const PROJECT_TAG_VALUE = 'prj_3d7a81bd';

export const STACK_NAME = 'jira-mcp';

/** Jira Cloud site the server talks to; callers supply only their own email and API token. */
export const JIRA_BASE_URL = 'https://taitopilvi.atlassian.net';

/** Directory holding the esbuild bundle produced by `npm run bundle`. */
export const DEFAULT_LAMBDA_ASSET_PATH = 'dist/lambda';
