import { useMutation, useQueryClient } from '@tanstack/react-query';
import { getRepos } from '../../lib/db/client';
import { useHousehold } from '../../contexts/HouseholdContext';
import { householdDayWindow } from '../../lib/taskDay';
import { completeTaskFor } from '../../lib/mark-done-for';
import { requireAdminAccess } from '../../lib/pin-guard';
import { buildTaskPatch } from './taskPatch';
import type { Task } from '@skylite/shared';

type CreateTaskInput = {
  title: string;
  description?: string;
  category?: string;
  assigned_member_id?: string;
  /** Every member (schema v4), primary first. */
  memberIds?: string[];
  star_value?: number;
  recurrence?: string;
};

type UpdateTaskInput = {
  id: string;
} & Partial<CreateTaskInput>;

export function useCreateTask() {
  const queryClient = useQueryClient();
  const { household } = useHousehold();

  return useMutation({
    mutationFn: async (input: CreateTaskInput) => {
      if (!household?.id) throw new Error('No household');
      const repos = await getRepos();
      return repos.tasks.create({
        household_id: household.id,
        title: input.title,
        description: input.description ?? null,
        category: input.category ?? null,
        assigned_member_id: input.assigned_member_id ?? null,
        memberIds: input.memberIds,
        star_value: input.star_value ?? 1,
        recurrence: input.recurrence ?? null,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tasks', household?.id] });
    },
  });
}

export function useUpdateTask() {
  const queryClient = useQueryClient();
  const { household } = useHousehold();

  return useMutation({
    mutationFn: async (input: UpdateTaskInput) => {
      const { id, ...updates } = input;
      const patch = buildTaskPatch(updates);
      const repos = await getRepos();
      const updated = await repos.tasks.update(id, patch);
      if (!updated) throw new Error('Task not found');
      return updated;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tasks', household?.id] });
    },
  });
}

export function useDeleteTask() {
  const queryClient = useQueryClient();
  const { household } = useHousehold();

  return useMutation({
    mutationFn: async (taskId: string) => {
      const repos = await getRepos();
      // Completions are kept (task_id becomes null), so earned stars stay.
      await repos.tasks.remove(taskId);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tasks', household?.id] });
    },
  });
}

type CompletableTask = Task & { memberIds?: readonly string[] | null };

/**
 * Shared by useCompleteTask and useCompleteTaskFor: completes `task` for
 * `memberId` through completeTaskFor (lib/mark-done-for), which holds the
 * backstops (non-members of a shared task refused, admin access to credit
 * someone else), then refreshes everything a completion changes.
 *
 * stars_earned is the task's current star_value, read inside the insert.
 * onceSinceIso (completeTaskFor): at most one completion per member and
 * household day, so a double tap (or a second device) cannot award the stars
 * twice.
 */
function useCompleteRunner() {
  const queryClient = useQueryClient();
  const { household, currentMember, currentMemberStored, members, timezone } = useHousehold();

  const run = async (task: CompletableTask, memberId: string) => {
    const repos = await getRepos();
    return completeTaskFor(task, memberId, {
      actorId: currentMember?.id,
      // Only the stored profile is recorded as completed_by, never the fallback.
      actorIsStored: currentMemberStored,
      activeMemberIds: members.map((m) => m.id),
      dayStartIso: householdDayWindow(timezone).startIso,
      requireAdmin: (reason) => requireAdminAccess(reason),
      alreadyDone: async (taskId, id, sinceIso) =>
        (await repos.taskCompletions.listForMember(id, { sinceIso })).some((c) => c.task_id === taskId),
      complete: (taskId, id, opts) => repos.tasks.complete(taskId, id, opts),
      targetName: members.find((m) => m.id === memberId)?.name,
    });
  };

  // Returned (awaited) on purpose: the mutation stays pending until the
  // refetches land, so screens' in-flight guards cover the stale window in
  // which the list still says "not done".
  const refresh = (task: { id: string }) =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['tasks', household?.id] }),
      queryClient.invalidateQueries({ queryKey: ['star-balances', household?.id] }),
      queryClient.invalidateQueries({ queryKey: ['task-completions', task.id] }),
    ]);

  return { run, refresh, currentMember };
}

/**
 * Completes a task for the device's current member (stars go to them). A
 * shared task is completed by its own members only (lib/tasks-segment
 * completionState); the UI hides Mark Done, completeTaskFor is the backstop.
 */
export function useCompleteTask() {
  const { run, refresh, currentMember } = useCompleteRunner();

  return useMutation({
    mutationFn: async (task: CompletableTask) => {
      if (!currentMember) throw new Error('No current member');
      return run(task, currentMember.id);
    },
    onSuccess: (_completion, task) => refresh(task),
  });
}

/**
 * "Mark done for…" (issue #202): completes a task for `memberId`, who earns
 * the stars. Crediting someone other than the current member needs admin
 * access (requireAdminAccess inside completeTaskFor); it rejects with
 * AdminAccessDeniedError when the PIN is cancelled.
 */
export function useCompleteTaskFor() {
  const { run, refresh } = useCompleteRunner();

  return useMutation({
    mutationFn: ({ task, memberId }: { task: CompletableTask; memberId: string }) => run(task, memberId),
    onSuccess: (_completion, { task }) => refresh(task),
  });
}
