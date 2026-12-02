import { createJobSearchRunner } from '../../cv-preview/server/job-search.js';

const identityPattern = /^[a-f0-9]{64}$/;

export function createJobHub({ directory, runner = createJobSearchRunner(directory) }) {
  async function run(operation, payload, options) {
    try {
      return await runner(operation, payload, options);
    } catch (error) {
      if (error.status) throw error;
      throw Object.assign(new Error('Job Hub is unavailable. Check job-hub/.venv and job-hub/.env.'), { status: 503 });
    }
  }

  return {
    async search({ keywords, country, pages, maxRequests }, options) {
      return run('search', {
        keywords,
        country,
        pages,
        max_requests: maxRequests,
        search_approved: true,
      }, options);
    },
    async boards({ keywords, location, sites, results, hours }, options) {
      return run('boards', {
        keywords, location, sites, results, hours, search_approved: true,
      }, options);
    },
    async saved({ page = 1 } = {}, options) {
      if (!Number.isInteger(page) || page < 1 || page > 100_000) throw Object.assign(new Error('Choose a valid saved-jobs page.'), { status: 400 });
      return run('saved', { page, sort: 'last_seen' }, options);
    },
    async detail(identity, options) {
      if (!identityPattern.test(identity)) throw Object.assign(new Error('Select a saved job from the list.'), { status: 400 });
      return run('detail', { identity }, options);
    },
    async status(options) {
      return run('status', {}, options);
    },
  };
}
