import { jobsApi } from './jobs-api.js';

const slugOf = (job) => job.job_url?.split('resume://agent/resumes/')[1];

async function folderIndex() {
  try {
    const response = await fetch('/__cv-preview/resumes?index=1', { cache: 'no-store' });
    const data = await response.json();
    return response.ok && data.kind === 'index' ? data.resumes : [];
  } catch { return []; }
}

// One row per application, tracked ones first (latest status date), each with its resume versions.
export async function loadApplications() {
  // One backend call: it also adds rows for new resume folders.
  const [{ jobs, items }, folders] = await Promise.all([jobsApi('/applications', {}), folderIndex()]);
  const tracked = new Map(items.map((item) => [item.identity, item]));
  const versions = new Map(folders.map((folder) => [folder.slug, folder.versions]));
  return jobs
    .map((job) => ({ job, tracked: tracked.get(job.identity), versions: versions.get(slugOf(job)) || [] }))
    .sort((a, b) => (b.tracked?.status_date || '').localeCompare(a.tracked?.status_date || '') ||
      (a.job.company || '').localeCompare(b.job.company || ''));
}

// Newest first; `open` receives the chosen file's path inside agent/resumes.
export function versionButtons({ job, versions }, open) {
  return versions.map((version) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'rt-version';
    button.textContent = version.name;
    button.setAttribute('aria-label', `Open ${version.name} for ${job.company || job.title}`);
    button.addEventListener('click', () => open(version.path));
    return button;
  });
}
