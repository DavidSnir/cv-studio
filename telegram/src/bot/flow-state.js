// What the bot is waiting for the user to type, kept in its own database so a restart does not lose it.
// Nothing here expires: a late answer to /setup must still go to the wizard, never to a drafting model.
// Approvals are deliberately not here: after a restart nothing is submitted without approving again.
import { ProfileWizard } from '../profile.js';

export function createFlowState(store) {
  const pasted = new Map();
  function read(name) {
    try {
      return JSON.parse(store.getSetting(`flow:${name}`) ?? 'null');
    } catch {
      return null;
    }
  }
  function write(name, value) {
    if (value) store.setSetting(`flow:${name}`, JSON.stringify(value));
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
    vacancy: (identity) => pasted.get(identity) ?? store.getSetting(`vacancy:${identity}`) ?? undefined,
    // A description pasted for a saved job lasts until restart, so a wrong paste is not permanent.
    setVacancy: (identity, text) => pasted.set(identity, text),
    // The requirements given to /new exist nowhere else and later revisions need them.
    keepVacancy: (identity, text) => store.setSetting(`vacancy:${identity}`, text),
  };
}
