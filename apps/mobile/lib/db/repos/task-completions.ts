import type { Driver } from '../driver'
import { emit } from '../bus'
import type { TaskCompletionRecord } from '../rows'
import { generateId } from '../../utils'
import { toIsoUtc } from '../../wallclock'
import type { TaskCompletionsRepo } from './types'

const COLUMNS = 'id, task_id, member_id, completed_at, stars_earned, created_at, updated_at, completed_by'

const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

/**
 * A UTC instant normalised to 'YYYY-MM-DDTHH:mm:ss.sssZ' (the stored format).
 * An explicit 'Z' or '+hh:mm' offset is required: a string without one would
 * be read in the device zone, silently shifting the instant. Throws otherwise.
 */
export function normalizeInstant(value: string, field: string): string {
  const t = typeof value === 'string' && INSTANT_RE.test(value) ? new Date(value) : null
  if (!t || Number.isNaN(t.getTime())) {
    throw new Error(`${field} must be an ISO-8601 instant with a 'Z' or '+hh:mm' offset; got ${JSON.stringify(value)}`)
  }
  return toIsoUtc(t)
}

/**
 * Insert one completion whose stars_earned is the task's CURRENT star_value,
 * read in the same statement. The member must be active (not soft-deleted)
 * and belong to the task's household. With `onceSinceIso` the insert is
 * skipped when that member already completed the task at or after it, and
 * null is resolved. Call inside a transaction (the skipped/rejected
 * distinction reads after the INSERT). Rejects when task or member is unusable.
 *
 * `completedBy` (schema v7) is the member who marked it done: omitted, it is
 * the member themselves (a self-completion); "Mark done for…" passes the
 * acting member; null records nobody (no member picked on this device). A
 * given actor must be an active member of the task's household too, or the
 * insert is refused.
 */
export async function insertCompletion(
  d: Driver,
  taskId: string,
  memberId: string,
  opts: { id?: string; completedAt?: string; onceSinceIso?: string; completedBy?: string | null } = {}
): Promise<TaskCompletionRecord | null> {
  const id = opts.id ?? generateId()
  const completedAt = normalizeInstant(opts.completedAt ?? toIsoUtc(new Date()), 'completedAt')
  const once = opts.onceSinceIso === undefined ? undefined : normalizeInstant(opts.onceSinceIso, 'onceSinceIso')
  const actor = opts.completedBy === undefined ? memberId : opts.completedBy
  // a: the actor, joined like the member (active, same household); a NULL
  // actor joins nothing and is allowed, a named one must match.
  const usableFrom = `FROM tasks t
       JOIN members m ON m.id = ? AND m.deleted_at IS NULL AND m.household_id = t.household_id
       LEFT JOIN members a ON a.id = ? AND a.deleted_at IS NULL AND a.household_id = t.household_id
      WHERE t.id = ? AND (? IS NULL OR a.id IS NOT NULL)`
  const usableParams = [memberId, actor, taskId, actor]
  const { changes } = await d.run(
    `INSERT INTO task_completions (id, task_id, member_id, completed_at, stars_earned, completed_by)
     SELECT ?, t.id, m.id, ?, t.star_value, a.id
       ${usableFrom}${
        once === undefined
          ? ''
          : ` AND NOT EXISTS (SELECT 1 FROM task_completions x
                               WHERE x.task_id = t.id AND x.member_id = m.id AND x.completed_at >= ?)`
      }`,
    once === undefined ? [id, completedAt, ...usableParams] : [id, completedAt, ...usableParams, once]
  )
  if (changes === 0) {
    const usable = once === undefined ? null : await d.get(`SELECT 1 AS ok ${usableFrom}`, usableParams)
    if (usable) return null
    throw new Error(
      `Cannot complete task ${taskId}: task not found, or member ${memberId}${actor !== null && actor !== memberId ? ` or actor ${actor}` : ''} is missing, removed or in another household`
    )
  }
  return (await d.get<TaskCompletionRecord>(`SELECT ${COLUMNS} FROM task_completions WHERE id = ?`, [id]))!
}

const sinceClause = (col: string, sinceIso?: string): [string, string[]] =>
  sinceIso === undefined ? ['', []] : [` AND ${col} >= ?`, [normalizeInstant(sinceIso, 'sinceIso')]]

export function createTaskCompletionsRepo(d: Driver): TaskCompletionsRepo {
  const repo: TaskCompletionsRepo = {
    get: (id) => d.get<TaskCompletionRecord>(`SELECT ${COLUMNS} FROM task_completions WHERE id = ?`, [id]),

    async create(input) {
      const row = await d.tx((t) =>
        insertCompletion(t, input.task_id, input.member_id, {
          id: input.id,
          completedAt: input.completed_at,
          completedBy: input.completed_by,
        })
      )
      emit('task_completions')
      return row!
    },

    /**
     * Only completed_at can change: stars_earned is the snapshot taken at
     * completion time, task_id only ever becomes null through deleting the
     * task, and member_id and completed_by are pinned (a different value
     * throws, the same value is a no-op): who earned it and who marked it
     * done are the audit trail.
     */
    async update(id, patch) {
      if (patch.stars_earned !== undefined) throw new Error('stars_earned cannot be set: it is snapshotted from the task')
      if (patch.task_id !== undefined) throw new Error('task_id cannot be changed on an existing completion')
      if (patch.member_id !== undefined || patch.completed_by !== undefined) {
        const existing = await repo.get(id)
        if (existing && patch.member_id !== undefined && existing.member_id !== patch.member_id) {
          throw new Error('member_id cannot be changed on an existing completion')
        }
        if (existing && patch.completed_by !== undefined && existing.completed_by !== patch.completed_by) {
          throw new Error('completed_by cannot be changed on an existing completion')
        }
      }
      const sets: string[] = []
      const params: (string | number)[] = []
      if (patch.completed_at !== undefined) {
        sets.push('completed_at = ?')
        params.push(normalizeInstant(patch.completed_at, 'completed_at'))
      }
      if (sets.length === 0) return repo.get(id)
      const { changes } = await d.run(`UPDATE task_completions SET ${sets.join(', ')} WHERE id = ?`, [...params, id])
      if (changes === 0) return null
      emit('task_completions')
      return repo.get(id)
    },

    async remove(id) {
      const { changes } = await d.run('DELETE FROM task_completions WHERE id = ?', [id])
      if (changes > 0) emit('task_completions')
      return changes > 0
    },

    listForTask(taskId, opts) {
      const limit = opts?.limit
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
        return Promise.reject(new Error(`limit must be a non-negative integer; got ${limit}`))
      }
      return d.all<TaskCompletionRecord>(
        `SELECT ${COLUMNS} FROM task_completions WHERE task_id = ?
          ORDER BY completed_at DESC, id${limit === undefined ? '' : ' LIMIT ?'}`,
        limit === undefined ? [taskId] : [taskId, limit]
      )
    },

    listForMember(memberId, opts) {
      const [clause, extra] = sinceClause('completed_at', opts?.sinceIso)
      return d.all<TaskCompletionRecord>(
        `SELECT ${COLUMNS} FROM task_completions WHERE member_id = ?${clause}
          ORDER BY completed_at DESC, id`,
        [memberId, ...extra]
      )
    },

    listForHousehold(householdId, opts) {
      const [clause, extra] = sinceClause('c.completed_at', opts?.sinceIso)
      return d.all<TaskCompletionRecord>(
        `SELECT ${COLUMNS.split(', ').map((c) => `c.${c}`).join(', ')}
           FROM task_completions c JOIN members m ON m.id = c.member_id
          WHERE m.household_id = ?${clause}
          ORDER BY c.completed_at DESC, c.id`,
        [householdId, ...extra]
      )
    },
  }
  return repo
}
