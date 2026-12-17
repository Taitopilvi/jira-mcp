import { escapeHtml, htmlPage } from './html.js';

export const MCP_URL = 'https://jira-mcp.taitopilvi.app/mcp';

const TOOLS: ReadonlyArray<readonly [name: string, description: string]> = [
  ['get_issues', 'search Jira issues by key or summary'],
  ['get_users', 'find Jira users and their account IDs'],
  ['get_project', 'look up one Jira project by ID or key'],
  ['get_projects', 'list the Jira projects visible to you'],
  ['create_worklog', 'log time to a Jira issue in Tempo'],
  ['update_worklog', 'change an existing Tempo worklog'],
  ['delete_worklog', 'delete a Tempo worklog (after confirmation)'],
  ['get_worklogs', 'fetch Tempo worklogs for a date range'],
  ['summarize_worklogs', 'total worklogs by issue, author or day'],
  ['get_plans', 'list Tempo Planner plans'],
  ['create_plan', 'create a Tempo plan'],
  ['update_plan', 'change an existing Tempo plan'],
  ['delete_plan', 'delete a Tempo plan (after confirmation)'],
];

function code(text: string): string {
  return `<pre style="overflow-x:auto"><code>${escapeHtml(text)}</code></pre>`;
}

function json(value: unknown): string {
  return code(JSON.stringify(value, null, 2));
}

const body = `
<p>This is an <a href="https://modelcontextprotocol.io/">MCP</a> server for Jira and Tempo. It lets your AI tool
search Jira issues, users and projects, and read and change your Tempo worklogs and plans. Every call is made with your
own Jira and Tempo permissions.</p>

<h2>MCP URL</h2>
${code(MCP_URL)}
<p>Add only this URL to your AI tool. You do not need a token, API key or header: you sign in through your browser.</p>

<h2>Signing in</h2>
<p>On first use, your AI tool opens a browser:</p>
<ol>
  <li>This server's consent page names your AI tool and asks you to continue.</li>
  <li>Atlassian asks you to allow Jira access.</li>
  <li>Tempo asks you to allow Tempo access.</li>
</ol>
<p>After that the tool refreshes its sign-in automatically. You sign in again only after about 90 days of inactivity
or if you revoke the Atlassian or Tempo access.</p>

<h2>Tools</h2>
<ul>
${TOOLS.map(([name, description]) => `  <li><code>${name}</code>: ${escapeHtml(description)}</li>`).join('\n')}
</ul>

<h2>Setup</h2>

<h3 id="claude-desktop">Claude Desktop</h3>
<p>Open <strong>Settings → Connectors</strong>, choose <strong>Add custom connector</strong>, give it a name (for example
<code>Tempo</code>) and enter the MCP URL:</p>
${code(MCP_URL)}
<p>Then choose <strong>Connect</strong> and sign in through the browser.</p>

<h3 id="claude-code">Claude Code</h3>
<p>Run:</p>
${code(`claude mcp add --transport http tempo ${MCP_URL}`)}
<p>Then run <code>/mcp</code> in Claude Code, choose <code>tempo</code> and sign in through the browser.</p>

<h3 id="cursor">Cursor</h3>
<p>Add the server to <code>~/.cursor/mcp.json</code> (all projects) or <code>.cursor/mcp.json</code> (one project):</p>
${json({ mcpServers: { tempo: { url: MCP_URL } } })}
<p>Cursor shows the server under <strong>Settings → MCP</strong>, where you can sign in.</p>

<h3 id="vs-code">VS Code (GitHub Copilot)</h3>
<p>Add the server to <code>.vscode/mcp.json</code> in your workspace:</p>
${json({ servers: { tempo: { type: 'http', url: MCP_URL } } })}
<p>Start the server from the file or the <strong>MCP: List Servers</strong> command, sign in through the browser, and use
the tools in Copilot Chat in agent mode.</p>

<h3 id="chatgpt">ChatGPT</h3>
<p>In <strong>Settings → Connectors</strong>, turn on developer mode under <strong>Advanced</strong>, then create a
custom connector with the MCP URL and OAuth authentication:</p>
${code(MCP_URL)}
<p>Availability depends on your ChatGPT plan and workspace settings; a workspace admin may need to allow custom
connectors.</p>

<h3 id="windsurf">Windsurf</h3>
<p>Add the server to <code>~/.codeium/windsurf/mcp_config.json</code> (or open <strong>Settings → Cascade → MCP
servers</strong> and edit the configuration there):</p>
${json({ mcpServers: { tempo: { serverUrl: MCP_URL } } })}
<p>Refresh the MCP servers in Cascade and sign in through the browser.</p>
`;

/** Public, static setup page served at `GET /`. It needs no credentials or OAuth configuration. */
export function indexPage(): Response {
  return htmlPage(200, 'Jira and Tempo MCP server', body, { cacheControl: 'public, max-age=300' });
}
