export interface WorklogAttribute {
  key: string;
  value: string;
}

export interface CreateWorklogInput {
  issueId: string;
  timeSpentSeconds: number;
  startDate: string;
  startTime?: string;
  authorAccountId: string;
  description?: string;
  billableSeconds?: number;
  attributes?: WorklogAttribute[];
}

export interface TempoWorklog {
  self?: string;
  tempoWorklogId: number;
  jiraWorklogId?: number;
  issue?: { self?: string; key?: string; id?: string | number };
  timeSpentSeconds: number;
  billableSeconds?: number;
  startDate: string;
  startTime?: string;
  description?: string;
  createdAt?: string;
  updatedAt?: string;
  author?: { self?: string; accountId?: string; displayName?: string };
  attributes?: WorklogAttribute[];
}

interface WorklogPage {
  results: TempoWorklog[];
  metadata?: { next?: string };
}

export interface ListWorklogsInput {
  from: string;
  to: string;
  authorAccountId?: string;
  projectKey?: string;
  issueKeys?: string[];
}

export class TempoApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class TempoClient {
  constructor(
    private readonly token: string,
    private readonly baseUrl = process.env.TEMPO_API_BASE_URL ?? 'https://api.tempo.io/4',
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async createWorklog(input: CreateWorklogInput): Promise<TempoWorklog> {
    return this.request<TempoWorklog>('/worklogs', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async getWorklog(tempoWorklogId: number): Promise<TempoWorklog> {
    return this.request<TempoWorklog>(`/worklogs/${tempoWorklogId}`);
  }

  async updateWorklog(tempoWorklogId: number, input: CreateWorklogInput): Promise<TempoWorklog> {
    return this.request<TempoWorklog>(`/worklogs/${tempoWorklogId}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  }

  async deleteWorklog(tempoWorklogId: number): Promise<void> {
    await this.requestWithoutBody(`/worklogs/${tempoWorklogId}`, { method: 'DELETE' });
  }

  async listWorklogs(input: ListWorklogsInput): Promise<TempoWorklog[]> {
    const query = new URLSearchParams({ from: input.from, to: input.to, limit: '1000', offset: '0' });
    if (input.projectKey) query.set('project', input.projectKey);
    for (const issue of input.issueKeys ?? []) query.append('issue', issue);

    const worklogs: TempoWorklog[] = [];
    const worklogsPath = input.authorAccountId
      ? `/worklogs/user/${encodeURIComponent(input.authorAccountId)}`
      : '/worklogs';
    let path: string | undefined = `${worklogsPath}?${query}`;
    while (path) {
      const page: WorklogPage = await this.request<WorklogPage>(path);
      worklogs.push(...page.results);
      path = page.metadata?.next;
      if (path?.startsWith(this.baseUrl)) path = path.slice(this.baseUrl.length);
    }
    // Keep this guard even though the user endpoint should already filter.
    // It prevents an upstream/API regression from producing organization-wide totals.
    return input.authorAccountId
      ? worklogs.filter((worklog) => worklog.author?.accountId === input.authorAccountId)
      : worklogs;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.fetch(path, init);
    return response.json() as Promise<T>;
  }

  private async requestWithoutBody(path: string, init: RequestInit): Promise<void> {
    await this.fetch(path, init);
  }

  private async fetch(path: string, init: RequestInit): Promise<Response> {
    const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
    const response = await this.fetcher(url, {
      ...init,
      headers: {
        authorization: `Bearer ${this.token}`,
        'content-type': 'application/json',
        accept: 'application/json',
        ...init.headers,
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 1000);
      throw new TempoApiError(response.status, `Tempo API returned ${response.status}: ${detail}`);
    }
    return response;
  }
}
