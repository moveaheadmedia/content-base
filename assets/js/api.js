// Talks to the Content Base server. Every call is same-origin JSON with the session cookie.

export class ApiError extends Error {
  constructor(message, { status, problems = [], data = {} } = {}) {
    super(message);
    this.status = status;
    this.problems = problems;
    this.data = data;
  }
}

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('The server could not be reached. Check your connection and try again.', { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new ApiError(data.error || `Something went wrong (${res.status}).`, { status: res.status, problems: data.problems || [], data });
    if (res.status === 401 && path !== '/api/login') window.dispatchEvent(new CustomEvent('cb:signed-out'));
    throw err;
  }
  return data;
}

export const get = path => api('GET', path);
export const post = (path, body = {}) => api('POST', path, body);
export const del = path => api('DELETE', path);

// Waits for a background ClickUp job to finish, reporting progress along the way.
export async function waitForJob(id, onProgress = () => {}, { timeoutMs = 10 * 60000 } = {}) {
  const until = Date.now() + timeoutMs;
  let delay = 700;
  for (;;) {
    const { job } = await get(`/api/jobs/${id}`);
    onProgress(job);
    if (job.status === 'done' || job.status === 'failed') return job;
    if (Date.now() > until) return job;
    await new Promise(r => setTimeout(r, delay));
    delay = Math.min(2500, delay + 300);
  }
}
