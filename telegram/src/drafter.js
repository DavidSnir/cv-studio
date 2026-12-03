// Runs draft and revision turns through the generation pipeline (core/generate) instead of the agent skill.
// Everything else (chat follow-ups, health, sessions) stays with the wrapped agent service.
import { join } from 'node:path';

const REASONS = {
  quota: 'The selected model reached its usage limit. Choose another model or wait for the limit to reset.',
  auth: 'The model provider denied access. Check the sign-in in OpenCode.',
  unavailable: 'OpenCode is not reachable.',
  timeout: 'The model call timed out.',
  invalid_output: 'The model did not return a usable draft.',
};

const STEPS = {
  'step requirements': 'Reading the vacancy',
  'step evidence': 'Matching your evidence',
  'step draft': 'Writing the resume',
};

// `run({ vacancy, directory, previous, changes, signal, log })` resolves to the pipeline result.
export function createPipelineAgent({ agent, agentDir, run, timeoutMs = 20 * 60_000, now = () => Date.now(), logger = console }) {
  return {
    ...agent,
    async runTurn(input) {
      const { request, onStatus = () => {}, signal } = input;
      if (!request) return agent.runTurn(input);
      const startedAt = now();
      const timeout = AbortSignal.timeout(timeoutMs);
      const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const stopped = () => (signal?.aborted
        ? { state: 'interrupted', startedAt }
        : { state: 'timed_out', startedAt });
      // /stop and the time limit must free the bot even if a call underneath ignores the signal.
      // The pipeline writes nothing once its signal is aborted.
      const aborted = new Promise((resolve) => {
        if (both.aborted) resolve(null);
        else both.addEventListener('abort', () => resolve(null), { once: true });
      });
      try {
        const work = run({
          vacancy: request.vacancy,
          directory: join(agentDir, request.targetDirectory),
          previous: request.previousDirectory ? join(agentDir, request.previousDirectory) : null,
          changes: request.changes || '',
          signal: both,
          sessionID: input.sessionID,
          log: (message) => onStatus({ label: STEPS[message] || 'Checking the draft', elapsedMs: now() - startedAt }),
        });
        work.catch(() => {});
        const result = await Promise.race([work, aborted]);
        if (!result || both.aborted) return stopped();
        if (result.status !== 'ok') {
          const codes = [...new Set(result.errors.map((error) => error.code))].join(', ');
          return { state: 'failed', startedAt, error: `The draft did not pass the checks (${codes}). Nothing was written or retried.` };
        }
        const notes = result.warnings.length ? ` ${result.warnings.length} point(s) to check by hand are in gaps.md.` : '';
        return { state: 'completed', startedAt, text: `Draft written to ${request.targetDirectory}.${notes}`, messageId: null };
      } catch (error) {
        if (both.aborted) return stopped();
        logger.warn?.('Pipeline turn failed.', { code: error?.code });
        return { state: 'failed', startedAt, error: `${REASONS[error?.code] || 'The draft could not be generated.'} Nothing was retried automatically.` };
      }
    },
  };
}

// The real pipeline run. Imported lazily so tests and a missing install do not break bot startup.
export function createPipelineRun({ client, model }) {
  return async ({ vacancy, directory, previous, changes, signal, log, sessionID }) => {
    const [{ generate }, { createOpenCodeEngine }, { openMemory, resolveMemoryPath }, { measureFit }] = await Promise.all([
      import('../../packages/core/generate/index.js'),
      import('../../packages/core/engine/index.js'),
      import('../../packages/core/memory/index.js'),
      import('../../cv-preview/cli/measure-fit.js'),
    ]);
    const memory = openMemory({ path: resolveMemoryPath(), readOnly: true });
    try {
      return await generate({
        memory, vacancy, directory, previous, changes, signal, log,
        // Run in the draft's own session so it shows the work instead of staying empty.
        engine: createOpenCodeEngine({ client, model, sessionID }),
        measureFit: ({ markdown }) => measureFit({ markdown }),
      });
    } finally {
      memory.close();
    }
  };
}
