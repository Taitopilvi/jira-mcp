export interface JiraUser {
  accountId: string;
  accountType?: string;
  displayName: string;
  emailAddress?: string;
  active: boolean;
  timeZone?: string;
  self?: string;
}

export interface JiraConfig {
  baseUrl?: string;
  email?: string;
  apiToken?: string;
}

export interface JiraIssue {
  id: string;
  key: string;
  summary: string;
}

interface IssuePickerResponse {
  sections?: Array<{
    issues?: Array<{ id: string | number; key: string; summary?: string; summaryText?: string }>;
  }>;
}

export class JiraClient {
  constructor(
    private readonly config: JiraConfig,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async getUsers(query?: string, limit = 50): Promise<JiraUser[]> {
    const { baseUrl, email, apiToken } = this.config;
    if (!baseUrl || !email || !apiToken) {
      throw new Error(
        'Jira user lookup requires the JiraBaseUrl stack parameter and X-Jira-Email and X-Jira-Token headers',
      );
    }

    const users: JiraUser[] = [];
    const pageSize = 1000;
    let startAt = 0;
    while (true) {
      const params = new URLSearchParams({ startAt: String(startAt), maxResults: String(pageSize) });
      const response = await this.fetcher(`${baseUrl.replace(/\/$/, '')}/rest/api/3/users/search?${params}`, {
        headers: {
          authorization: `Basic ${Buffer.from(`${email}:${apiToken}`).toString('base64')}`,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 1000);
        throw new Error(`Jira API returned ${response.status}: ${detail}`);
      }

      const page = (await response.json()) as JiraUser[];
      users.push(...page);
      if (page.length < pageSize) break;
      startAt += page.length;
    }

    const needle = query?.trim().toLocaleLowerCase();
    return users
      .filter(
        (user) =>
          !needle ||
          [user.displayName, user.emailAddress, user.accountId].some((value) =>
            value?.toLocaleLowerCase().includes(needle),
          ),
      )
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .slice(0, limit);
  }

  async getIssues(query: string, limit = 50, projectKey?: string): Promise<JiraIssue[]> {
    const { baseUrl, email, apiToken } = this.requireConfig('Jira issue lookup');
    const params = new URLSearchParams({ query });
    if (projectKey) params.set('currentJQL', `project = "${projectKey}"`);
    const response = await this.fetcher(`${baseUrl}/rest/api/3/issue/picker?${params}`, {
      headers: {
        authorization: `Basic ${Buffer.from(`${email}:${apiToken}`).toString('base64')}`,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 1000);
      throw new Error(`Jira API returned ${response.status}: ${detail}`);
    }

    const payload = (await response.json()) as IssuePickerResponse;
    const unique = new Map<string, JiraIssue>();
    for (const section of payload.sections ?? []) {
      for (const issue of section.issues ?? []) {
        unique.set(issue.key, {
          id: String(issue.id),
          key: issue.key,
          summary: issue.summaryText ?? issue.summary ?? '',
        });
      }
    }
    return [...unique.values()].slice(0, limit);
  }

  async getIssueKeys(issueIds: string[]): Promise<Map<string, string>> {
    if (issueIds.length === 0) return new Map();
    const { baseUrl, email, apiToken } = this.requireConfig('Jira issue-key lookup');
    const result = new Map<string, string>();

    for (let offset = 0; offset < issueIds.length; offset += 100) {
      const chunk = issueIds.slice(offset, offset + 100);
      const response = await this.fetcher(`${baseUrl}/rest/api/3/search/jql`, {
        method: 'POST',
        headers: {
          authorization: `Basic ${Buffer.from(`${email}:${apiToken}`).toString('base64')}`,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          jql: `id in (${chunk.map((id) => Number(id)).join(',')})`,
          fields: [],
          maxResults: chunk.length,
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 1000);
        throw new Error(`Jira API returned ${response.status}: ${detail}`);
      }
      const payload = (await response.json()) as { issues?: Array<{ id: string; key: string }> };
      for (const issue of payload.issues ?? []) result.set(issue.id, issue.key);
    }
    return result;
  }

  async getIssueId(issueKey: string): Promise<string> {
    const issues = await this.searchByJql(`key = "${issueKey}"`, 1);
    const issue = issues.find((candidate) => candidate.key.toUpperCase() === issueKey.toUpperCase());
    if (!issue) throw new Error(`Jira issue ${issueKey} was not found or is not visible to the configured user`);
    return issue.id;
  }

  private async searchByJql(jql: string, maxResults: number): Promise<Array<{ id: string; key: string }>> {
    const { baseUrl, email, apiToken } = this.requireConfig('Jira issue lookup');
    const response = await this.fetcher(`${baseUrl}/rest/api/3/search/jql`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${email}:${apiToken}`).toString('base64')}`,
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jql, fields: [], maxResults }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 1000);
      throw new Error(`Jira API returned ${response.status}: ${detail}`);
    }
    const payload = (await response.json()) as { issues?: Array<{ id: string; key: string }> };
    return payload.issues ?? [];
  }

  private requireConfig(operation: string): Required<JiraConfig> {
    const { baseUrl, email, apiToken } = this.config;
    if (!baseUrl || !email || !apiToken) {
      throw new Error(
        `${operation} requires the JiraBaseUrl stack parameter and X-Jira-Email and X-Jira-Token headers`,
      );
    }
    return { baseUrl: baseUrl.replace(/\/$/, ''), email, apiToken };
  }
}
