// One owner for workspace visibility and keyboard navigation; each workspace owns its data.
export function initWorkspaceTabs() {
  const tabs = [...document.querySelectorAll('.studio-tabs [role="tab"]')];
  function select(tab) {
    for (const item of tabs) {
      const active = item === tab;
      item.setAttribute('aria-selected', String(active));
      item.tabIndex = active ? 0 : -1;
      document.getElementById(item.getAttribute('aria-controls')).hidden = !active;
    }
    document.body.dataset.workspace = tab.dataset.workspace;
    document.querySelector('#privacy-copy').textContent = tab.dataset.workspace === 'jobs' ? 'Search & apply on request' : 'Local & private';
    window.dispatchEvent(new CustomEvent('studio:workspace', { detail: { workspace: tab.dataset.workspace } }));
  }
  for (const tab of tabs) {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const index = tabs.indexOf(tab);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
        (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      select(tabs[next]);
      tabs[next].focus();
    });
  }
  select(tabs[0]);
}
