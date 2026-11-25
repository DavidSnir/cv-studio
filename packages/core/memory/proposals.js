import { randomUUID } from 'node:crypto';
import { MemoryError } from './errors.js';
import { applyOps } from './ops.js';
import { checkState } from './rules.js';
import { renderDiff } from './diff.js';
import * as store from './store.js';

const issueKey = (i) => `${i.code}|${i.target_id ?? ''}|${i.message}`;
const warningKey = (i) => `${i.code}|${i.target_id ?? ''}`;

function requireActor(actor) {
  if (typeof actor !== 'string' || actor.trim() === '') {
    throw new MemoryError('invalid_actor', 'An actor (who is making this change) is required.');
  }
}

// Applies the ops to the open transaction and checks the result. Only problems the ops introduce
// block (errors already in stored memory are reported by validate(), not held against a fix).
function evaluate(db, ops, at, now) {
  const clock = now();
  const before = checkState(store.loadState(db), { now: clock });
  const applied = applyOps(db, ops, at);
  if (applied.issues.length) return { ...applied, errors: applied.issues, warnings: [] };
  const after = checkState(store.loadState(db), { now: clock });
  const oldErrors = new Set(before.errors.map(issueKey));
  const oldWarnings = new Set(before.warnings.map(warningKey));
  const withIndex = (i) => {
    const op_index = i.target_id === undefined ? undefined : applied.touched.get(i.target_id);
    return op_index === undefined ? i : { ...i, op_index };
  };
  return {
    ...applied,
    errors: after.errors.filter((i) => !oldErrors.has(issueKey(i))).map(withIndex),
    warnings: after.warnings.filter((i) => !oldWarnings.has(warningKey(i))).map(withIndex),
  };
}

export function propose(ctx, changes, { actor, note } = {}) {
  const { db, now } = ctx;
  requireActor(actor);
  if (!Array.isArray(changes) || changes.length === 0) {
    throw new MemoryError('empty_proposal', 'A proposal needs a non-empty array of operations.');
  }
  if (note !== undefined && note !== null && typeof note !== 'string') {
    throw new MemoryError('invalid_note', 'The note must be a string.');
  }
  const at = now().toISOString();
  let result;
  let base;
  // IMMEDIATE takes the write lock, so the base ID is the state the diff is computed on.
  db.exec('BEGIN IMMEDIATE');
  try {
    base = store.latestChangeId(db);
    result = evaluate(db, changes, at, now);
  } finally {
    db.exec('ROLLBACK');
  }
  if (result.errors.length) return { ok: false, errors: result.errors, warnings: result.warnings };

  const id = randomUUID();
  const diff = renderDiff(result.changes, result.warnings);
  db.prepare(
    `INSERT INTO proposals (id, status, base_change_id, actor, note, ops, diff, warnings, created_at)
     VALUES (?, 'open', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    base,
    actor,
    note ?? null,
    JSON.stringify(result.resolved),
    diff,
    JSON.stringify(result.warnings),
    now().toISOString(),
  );
  return { ok: true, id, diff, warnings: result.warnings };
}

function loadOpen(db, id) {
  const row = db.prepare('SELECT * FROM proposals WHERE id = ?').get(String(id));
  if (!row) throw new MemoryError('proposal_unknown', `No proposal with ID "${id}".`);
  if (row.status !== 'open') {
    throw new MemoryError('proposal_not_open', `Proposal ${id} is already ${row.status}.`);
  }
  return row;
}

export function commit(ctx, proposalId, { actor } = {}) {
  const { db, now } = ctx;
  requireActor(actor);
  const at = now().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = loadOpen(db, proposalId);
    if (row.base_change_id !== store.latestChangeId(db)) {
      throw new MemoryError(
        'proposal_stale',
        `Memory changed since proposal ${proposalId} was made; propose again.`,
      );
    }
    const result = evaluate(db, JSON.parse(row.ops), at, now);
    if (result.errors.length) {
      throw new MemoryError(
        'proposal_invalid',
        `Proposal ${proposalId} no longer passes validation: ${result.errors[0].message}`,
      );
    }
    const changeIds = result.changes.map((c) =>
      store.insertChange(db, { ...c, at, actor, note: row.note, proposal_id: row.id }),
    );
    db.prepare(
      `UPDATE proposals SET status = 'committed', resolved_at = ?, resolved_by = ? WHERE id = ?`,
    ).run(at, actor, row.id);
    db.exec('COMMIT');
    return { changeIds };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// The update only touches a proposal that is still open, so a concurrent commit is never undone.
export function discard(ctx, proposalId, { actor } = {}) {
  const { db, now } = ctx;
  const row = loadOpen(db, proposalId);
  const res = db
    .prepare(
      `UPDATE proposals SET status = 'discarded', resolved_at = ?, resolved_by = ?
       WHERE id = ? AND status = 'open'`,
    )
    .run(now().toISOString(), typeof actor === 'string' ? actor : null, row.id);
  if (res.changes === 0) {
    throw new MemoryError('proposal_not_open', `Proposal ${proposalId} is no longer open.`);
  }
}
