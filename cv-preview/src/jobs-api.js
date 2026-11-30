// The one client for /__cv-preview/jobs, used by Job search and the resume tracker.
const endpoint = '/__cv-preview/jobs';

export async function jobsApi(route, payload) {
  const response = await fetch(endpoint + route, {
    method: payload === undefined ? 'GET' : 'POST',
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { 'X-CV-Studio': 'job-search', ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  if (!response.headers.get('content-type')?.includes('application/json'))
    throw new Error('This needs the local CV Studio server (make on).');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
  return result;
}
