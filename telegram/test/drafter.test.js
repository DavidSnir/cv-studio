import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPipelineAgent } from '../src/drafter.js';

const request = { vacancy: { company: 'Co', role: 'Dev', text: 'X' }, targetDirectory: 'resumes/co-dev/v2', previousDirectory: 'resumes/co-dev/v1', changes: 'shorter' };
const make = (run) => createPipelineAgent({
  agent: { createSession: async () => ({ id: 's' }), runTurn: async () => ({ state: 'completed', text: 'chat' }) },
  agentDir: 'agent', run, logger: {},
});

test('a draft request runs the pipeline into the requested directory', async () => {
  let seen;
  const agent = make(async (input) => { seen = input; input.log('step draft'); return { status: 'ok', warnings: [] }; });
  const statuses = [];
  const result = await agent.runTurn({ sessionID: 's', text: 'prompt', request, onStatus: (s) => statuses.push(s.label) });
  assert.equal(result.state, 'completed');
  assert.equal(seen.directory, join('agent', 'resumes/co-dev/v2'));
  assert.equal(seen.previous, join('agent', 'resumes/co-dev/v1'));
  assert.deepEqual(statuses, ['Writing the resume']);
});

test('a turn without a request goes to the agent', async () => {
  const agent = make(async () => { throw new Error('not expected'); });
  assert.equal((await agent.runTurn({ sessionID: 's', text: 'hello' })).text, 'chat');
});

test('rejection, quota and stop are reported without retrying', async () => {
  const rejected = await make(async () => ({ status: 'rejected', errors: [{ code: 'unknown_id' }] })).runTurn({ request });
  assert.match(rejected.error, /unknown_id/);
  const quota = await make(async () => { throw Object.assign(new Error('x'), { code: 'quota' }); }).runTurn({ request });
  assert.match(quota.error, /usage limit/);
  const controller = new AbortController();
  const stopped = await make(async () => { controller.abort(); throw new Error('x'); }).runTurn({ request, signal: controller.signal });
  assert.equal(stopped.state, 'interrupted');
});
