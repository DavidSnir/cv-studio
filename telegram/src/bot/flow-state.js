// What the bot is waiting for the user to type, kept in its own database so a restart does not lose it.
// Approvals are deliberately not here: after a restart nothing is submitted without approving again.
import { ProfileWizard } from '../profile.js';

const day = 24 * 60 * 60_000;

export function createFlowState(store, { now = Date.now } = {}) {
  // A forgotten question must not swallow a message days later.
  function read(name) {
    try {
      const saved = JSON.parse(store.getSetting(`flow:${name}`) ?? 'null');
      return saved && now() - saved.at < day ? saved.value : null;
    } catch {
      return null;
    }
  }
  function write(name, value) {
    if (value) store.setSetting(`flow:${name}`, JSON.stringify({ at: now(), value }));
    else store.clearSetting(`flow:${name}`);
  }
  return {
    get awaitingNewVacancy() { return read('awaitingNewVacancy') === true; },
    set awaitingNewVacancy(value) { write('awaitingNewVacancy', value); },
    get awaitingVacancy() { return read('awaitingVacancy'); },
    set awaitingVacancy(value) { write('awaitingVacancy', value); },
    get pendingRevision() { return read('pendingRevision'); },
    set pendingRevision(value) { write('pendingRevision', value); },
    get wizard() {
      const saved = read('wizard');
      if (!saved) return null;
      const wizard = new ProfileWizard(saved.draft);
      wizard.index = saved.index;
      return wizard;
    },
    set wizard(wizard) { write('wizard', wizard && { draft: wizard.draft, index: wizard.index }); },
    // A pasted description serves its application's later revisions too, so it does not expire.
    vacancy: (identity) => store.getSetting(`vacancy:${identity}`) ?? undefined,
    setVacancy: (identity, text) => store.setSetting(`vacancy:${identity}`, text),
  };
}
