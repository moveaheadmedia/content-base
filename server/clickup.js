// A small ClickUp API v2 client: rate limiting, retries on 429 and 5xx, and the handful
// of calls Content Base needs. The token only ever lives on the server.

const BASE = 'https://api.clickup.com/api/v2';
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class ClickUpError extends Error {
  constructor(message, { status, body } = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export function createClickUp({ token, fetchImpl = globalThis.fetch, perMinute = 90, log = () => {} } = {}) {
  // Token bucket: bursts of up to 20 calls, then `perMinute` a minute on average.
  const burst = 20;
  let tokens = burst;
  let last = Date.now();
  let chain = Promise.resolve();

  const takeToken = () => {
    const run = async () => {
      for (;;) {
        const now = Date.now();
        tokens = Math.min(burst, tokens + ((now - last) / 60000) * perMinute);
        last = now;
        if (tokens >= 1) { tokens -= 1; return; }
        await sleep(Math.ceil(((1 - tokens) / perMinute) * 60000));
      }
    };
    chain = chain.then(run, run);
    return chain;
  };

  async function api(method, path, body, { retries = 5, query } = {}) {
    if (!token) throw new ClickUpError('ClickUp is not connected: CLICKUP_TOKEN is not set on the server.', { status: 0 });
    // A POST that creates something is not repeated after a network error or a 5xx: ClickUp may
    // already have made it. Setting a custom field (POST .../field/...) is safe to repeat.
    const repeatable = method !== 'POST' || /\/field\//.test(path);
    const qs = query ? '?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null)).toString() : '';
    for (let attempt = 0; ; attempt++) {
      await takeToken();
      let res;
      try {
        res = await fetchImpl(BASE + path + qs, {
          method,
          headers: { Authorization: token, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch (error) {
        if (repeatable && attempt < retries) { await sleep(1000 * 2 ** attempt); continue; }
        throw new ClickUpError(`ClickUp could not be reached (${error.message}).`, { status: 0 });
      }
      const text = await res.text();
      let data;
      try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
      if (res.status === 429 && attempt < retries) {
        const reset = Number(res.headers.get?.('x-ratelimit-reset')) * 1000;
        const wait = reset > Date.now() ? reset - Date.now() + 500 : 15000;
        log(`ClickUp rate limit hit, waiting ${Math.round(wait / 1000)} s`);
        tokens = 0;
        await sleep(Math.min(wait, 65000));
        continue;
      }
      if (res.status >= 500 && repeatable && attempt < retries) { await sleep(1500 * 2 ** attempt); continue; }
      if (!res.ok) {
        const why = data?.err || data?.error || text.slice(0, 200);
        throw new ClickUpError(`ClickUp ${method} ${path.replace(/\?.*/, '')} failed (${res.status}): ${why}`, { status: res.status, body: data });
      }
      return data;
    }
  }

  return {
    api,
    get connected() { return Boolean(token); },

    getList: listId => api('GET', `/list/${listId}`),
    getFields: async listId => (await api('GET', `/list/${listId}/field`)).fields || [],
    getTeams: async () => (await api('GET', '/team')).teams || [],

    // One page of up to 100 tasks, subtasks included, closed included.
    listTasksPage: (listId, { page = 0, updatedGt } = {}) => api('GET', `/list/${listId}/task`, undefined, {
      query: {
        page,
        subtasks: 'true',
        include_closed: 'true',
        archived: 'false',
        date_updated_gt: updatedGt || undefined,
      },
    }),

    async listAllTasks(listId, { updatedGt, maxPages = 200 } = {}) {
      const out = [];
      for (let page = 0; page < maxPages; page++) {
        const data = await this.listTasksPage(listId, { page, updatedGt });
        out.push(...(data.tasks || []));
        if (data.last_page !== false || !(data.tasks || []).length) break;
      }
      return out;
    },

    getTask: (id, { subtasks = false, markdown = true } = {}) => api('GET', `/task/${id}`, undefined, {
      query: { include_subtasks: subtasks ? 'true' : undefined, include_markdown_description: markdown ? 'true' : undefined },
    }),
    createTask: (listId, body) => api('POST', `/list/${listId}/task`, body),
    updateTask: (id, body) => api('PUT', `/task/${id}`, body),
    setField: (taskId, fieldId, value, extra = {}) => api('POST', `/task/${taskId}/field/${fieldId}`, { value, ...extra }),
    clearField: (taskId, fieldId) => api('DELETE', `/task/${taskId}/field/${fieldId}`),
    addDependency: (taskId, dependsOn) => api('POST', `/task/${taskId}/dependency`, { depends_on: dependsOn }),
    createField: (listId, body) => api('POST', `/list/${listId}/field`, body),
    addComment: (taskId, text) => api('POST', `/task/${taskId}/comment`, { comment_text: text, notify_all: false }),
  };
}
