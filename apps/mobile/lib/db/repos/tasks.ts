import type { Driver } from '../driver'
import { emit } from '../bus'
import type { TaskCompletionRecord, TaskRecord } from '../rows'
import { generateId } from '../../utils'
import { insertCompletion, normalizeInstant } from './task-completions'
import {
  TASK_ASSIGNEES as A,
  assignedMembersSql,
  decodeAssigned,
  hasMemberSql,
  memberSetFromInput,
  normaliseMemberIds,
  reconcileLegacy,
  writeMembers,
} from './assignees'
import type { TaskWithMembers, TasksRepo } from './types'

const COLUMNS = 'id, household_id, assigned_member_id, title, description, category, recurrence, star_value, created_at, updated_at'

/** Columns create() and update() may write (id and created_at are handled apart). */
const WRITABLE = ['household_id', 'assigned_member_id', 'title', 'description', 'category', 'recurrence', 'star_value'] as const

const COMPLETION_COLUMNS = ['id', 'task_id', 'member_id', 'completed_at', 'stars_earned', 'created_at', 'updated_at', 'completed_by'] as const

/** The task's members as JSON (assignedMembersSql); the alias must be `t`. */
const ASSIGNED = `${assignedMembersSql(A, 't')} AS assigned`

/** Member filter (two placeholders: the member id twice); legacy-only rows match too. */
const MEMBER_FILTER = ` AND ${hasMemberSql(A, 't')}`

type WithAssigned = TaskRecord & { assigned: string | null }

function withMembers(row: WithAssigned): TaskWithMembers {
  const { assigned, ...task } = row
  return { ...task, memberIds: decodeAssigned(assigned, task.assigned_member_id).map((m) => m.id) }
}

type JoinedRow = WithAssigned & { [K in (typeof COMPLETION_COLUMNS)[number] as `c_${K}`]: TaskCompletionRecord[K] | null }

function pick(input: object, keys: readonly string[]): [string[], (string | number | null)[]] {
  const cols: string[] = []
  const vals: (string | number | null)[] = []
  for (const k of keys) {
    const v = (input as Record<string, unknown>)[k]
    if (v === undefined) continue
    cols.push(k)
    vals.push(v as string | number | null)
  }
  return [cols, vals]
}

export function createTasksRepo(d: Driver): TasksRepo {
  const repo: TasksRepo = {
    async get(id) {
      const row = await d.get<WithAssigned>(`SELECT ${COLUMNS}, ${ASSIGNED} FROM tasks t WHERE id = ?`, [id])
      return row ? withMembers(row) : null
    },

    async create(input) {
      const id = input.id ?? generateId()
      if (input.memberIds != null) normaliseMemberIds(input.memberIds)
      const members = memberSetFromInput(input, input.assigned_member_id, undefined)
      // The legacy column is written in the INSERT itself (the primary
      // member), so writeMembers only adds join rows: no extra 'U' is logged
      // and a caller-supplied updated_at is kept.
      const [cols, vals] = pick(
        members === undefined ? input : { ...input, assigned_member_id: members[0] ?? null },
        WRITABLE
      )
      // created_at / updated_at only when given; the schema defaults them.
      for (const k of ['created_at', 'updated_at'] as const) {
        const v = (input as Partial<TaskRecord>)[k]
        if (v !== undefined) {
          cols.push(k)
          vals.push(normalizeInstant(v, k))
        }
      }
      await d.tx(async (t) => {
        await t.run(
          `INSERT INTO tasks (id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`,
          [id, ...vals]
        )
        if (members !== undefined && members.length > 0) await writeMembers(t, A, id, members)
      })
      emit('tasks')
      if (members !== undefined && members.length > 0) emit('task_members')
      return (await repo.get(id))!
    },

    /**
     * Undefined fields in the patch are left alone; null clears a nullable
     * column. memberIds / assigned_member_id follow the rules on TasksRepo.
     */
    async update(id, patch) {
      if (patch.memberIds != null) normaliseMemberIds(patch.memberIds)
      const touchesMembers = patch.memberIds != null || patch.assigned_member_id !== undefined
      const [cols, vals] = pick(patch, WRITABLE.filter((k) => k !== 'assigned_member_id'))
      if (cols.length === 0 && !touchesMembers) return repo.get(id)
      const outcome = await d.tx(async (t) => {
        const current = await t.get<{ assigned_member_id: string | null }>('SELECT assigned_member_id FROM tasks WHERE id = ?', [id])
        if (!current) return null
        if (cols.length > 0) {
          await t.run(`UPDATE tasks SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...vals, id])
        }
        const members = touchesMembers ? memberSetFromInput(patch, patch.assigned_member_id, current.assigned_member_id) : undefined
        // No new set: persist the read-side reconciliation (see assignees.ts).
        const membersChanged =
          members !== undefined ? await writeMembers(t, A, id, members) : await reconcileLegacy(t, A, id)
        return { rowChanged: cols.length > 0, membersChanged }
      })
      if (!outcome) return null
      if (outcome.rowChanged || outcome.membersChanged) emit('tasks')
      if (outcome.membersChanged) emit('task_members')
      return repo.get(id)
    },

    async setMembers(id, memberIds) {
      const ids = normaliseMemberIds(memberIds)
      const changed = await d.tx(async (t) => {
        if (!(await t.get('SELECT 1 FROM tasks WHERE id = ?', [id]))) return null
        return writeMembers(t, A, id, ids)
      })
      if (changed === null) return null
      if (changed) {
        emit('tasks')
        emit('task_members')
      }
      return repo.get(id)
    },

    /**
     * Deleting a task keeps its completions: the schema's ON DELETE SET NULL
     * nulls task_id, so the stars they earned stay in the balances. Both
     * tables are emitted for that cascade.
     */
    async remove(id) {
      const { changes } = await d.run('DELETE FROM tasks WHERE id = ?', [id])
      if (changes === 0) return false
      emit('tasks')
      emit('task_completions')
      emit('task_members') // member rows cascade with the task
      return true
    },

    async list(householdId, opts) {
      const memberId = opts?.memberId
      const rows = await d.all<WithAssigned>(
        `SELECT ${COLUMNS}, ${ASSIGNED} FROM tasks t WHERE household_id = ?${memberId === undefined ? '' : MEMBER_FILTER}
          ORDER BY created_at DESC, id`,
        memberId === undefined ? [householdId] : [householdId, memberId, memberId]
      )
      return rows.map(withMembers)
    },

    async listWithCompletions(householdId, opts) {
      const since = opts?.completionsSinceIso === undefined ? undefined : normalizeInstant(opts.completionsSinceIso, 'completionsSinceIso')
      const memberId = opts?.memberId
      const params: string[] = []
      if (since !== undefined) params.push(since)
      params.push(householdId)
      if (memberId !== undefined) params.push(memberId, memberId)
      const rows = await d.all<JoinedRow>(
        `SELECT ${COLUMNS.split(', ').map((c) => `t.${c}`).join(', ')}, ${ASSIGNED},
                ${COMPLETION_COLUMNS.map((c) => `c.${c} AS c_${c}`).join(', ')}
           FROM tasks t
           LEFT JOIN task_completions c ON c.task_id = t.id${since === undefined ? '' : ' AND c.completed_at >= ?'}
          WHERE t.household_id = ?${memberId === undefined ? '' : MEMBER_FILTER}
          ORDER BY t.created_at DESC, t.id, c.completed_at DESC, c.id`,
        params
      )
      const out: (TaskWithMembers & { completions: TaskCompletionRecord[] })[] = []
      let current: (typeof out)[number] | undefined
      for (const row of rows) {
        if (!current || current.id !== row.id) {
          const { id, household_id, assigned_member_id, title, description, category, recurrence, star_value, created_at, updated_at, assigned } = row
          current = {
            ...withMembers({ id, household_id, assigned_member_id, title, description, category, recurrence, star_value, created_at, updated_at, assigned }),
            completions: [],
          }
          out.push(current)
        }
        if (row.c_id !== null) {
          current.completions.push({
            id: row.c_id,
            task_id: row.c_task_id,
            member_id: row.c_member_id!,
            completed_at: row.c_completed_at!,
            stars_earned: row.c_stars_earned!,
            created_at: row.c_created_at!,
            updated_at: row.c_updated_at!,
            completed_by: row.c_completed_by,
          })
        }
      }
      return out
    },

    complete: (async (
      taskId: string,
      memberId: string,
      opts?: { completedAt?: string; onceSinceIso?: string; completedBy?: string | null }
    ) => {
      const row = await d.tx((t) => insertCompletion(t, taskId, memberId, opts))
      if (row) emit('task_completions')
      return row
    }) as TasksRepo['complete'],

    async uncomplete(taskId, memberId, sinceIso) {
      const since = normalizeInstant(sinceIso, 'sinceIso')
      const { changes } = await d.tx((t) =>
        t.run(
          `DELETE FROM task_completions WHERE id = (
             SELECT id FROM task_completions
              WHERE task_id = ? AND member_id = ? AND completed_at >= ?
              ORDER BY completed_at DESC, id DESC LIMIT 1)`,
          [taskId, memberId, since]
        )
      )
      if (changes === 0) return false
      emit('task_completions')
      return true
    },
  }
  return repo
}
