/**
 * Repository contracts for the local database. Interfaces only -- the
 * implementations land in later tasks, one file per repository in this
 * folder (`members.ts` -> `createMembersRepo(d)`), each over the `Driver` it
 * is given. `createRepos()` (index.ts) wires them together.
 *
 * Conventions every implementation must follow:
 *   - A repository only ever uses the `Driver` passed to its factory. Never
 *     import the client (`getDb`/`getRepos`) here -- inside `repos.tx()` that
 *     driver is the transaction's, and reaching for the app-wide one would
 *     deadlock. ESLint (no-restricted-imports) and a unit test enforce this.
 *   - `create` generates the id (lib/utils generateId) and timestamps unless
 *     given, and returns the stored record.
 *   - `update` takes a patch; it returns the updated record, or null when the
 *     id does not exist. It never needs to set updated_at (the trigger does).
 *   - `remove` resolves true when a row was deleted.
 *   - Multi-statement writes run inside one `d.tx()` on the factory's driver
 *     (a SAVEPOINT when the repo is already inside `repos.tx()`).
 *   - Upserts use INSERT ... ON CONFLICT (...) DO UPDATE, which keeps the
 *     existing row's id and logs a 'U'. The OR-REPLACE conflict resolution is
 *     banned on synced tables (see migrations.ts); a unit test greps for it.
 *   - Many writes of one shape (reorder, bulk insert) use `d.batch()`.
 *   - Prefer one aggregating SQL query over JS loops (JSI calls are costly).
 *   - After every write, call `emit(table)` from lib/db/bus for each table
 *     the write changed (cascades included: deleting a list emits 'lists'
 *     and 'list_items'). hooks/useLocalInvalidation.ts turns that into
 *     TanStack Query invalidations.
 *
 * Time formats:
 *   - events.start_time / end_time / original_start, every exdates entry, the
 *     `addExdate` / `removeSeriesOverridesFrom` arguments and the `listRange`
 *     bounds are WALL-CLOCK strings 'YYYY-MM-DDTHH:mm:ss' (no offset, no Z,
 *     no millis). The events repo validates every such argument with
 *     assertWallClock() and throws a clear error (naming the field) before
 *     running any SQL, so a `toISOString()` value fails loudly instead of
 *     being stored or compared as the wrong time.
 *   - Timezone rule: every wall-clock string is in the HOUSEHOLD timezone,
 *     households.timezone (IANA name). households.create fills it with
 *     deviceTimeZone() from lib/wallclock (Intl resolvedOptions().timeZone,
 *     fallback 'UTC') unless given. Repositories never convert: they store,
 *     compare and range-filter the strings as-is (lexical order is time order
 *     within one zone). Conversion to and from instants happens in the
 *     caller -- screens, hooks, notification scheduling -- with
 *     toWallClock(date, household.timezone) / parseWallClock(s,
 *     household.timezone). Omitting the tz argument means the device zone.
 *   - Every other timestamp (created_at, updated_at, completed_at, deleted_at,
 *     `sinceIso`) is UTC ISO-8601 with millis and Z (toIsoUtc).
 *   - meals.date is 'YYYY-MM-DD'.
 *
 * Default sort order of every list-returning method (ties broken by id):
 *   - members.list, lists.list/listWithCounts/listWithItems: sort_order asc
 *     (lists have a user-controlled order via reorder(); the old cloud
 *     hook also ordered lists by sort_order)
 *   - listItems.list and the items inside listWithItems: sort_order asc
 *   - events.list: created_at desc; events.listRange: start_time asc
 *   - tasks.list/listWithCompletions: created_at desc (completions inside:
 *     completed_at desc)
 *   - taskCompletions.listFor*: completed_at desc
 *   - rewards.list: star_cost asc
 *   - redemptions.listFor*: created_at desc
 *   - recipes.list/search: title asc (case-insensitive); recipes.getMany:
 *     same, missing ids skipped
 *   - meals.listRange: date asc, then breakfast, lunch, dinner, snack
 *
 * Synced (external) calendars: the cloud `synced_events` / `synced_calendars`
 * tables are DROPPED locally and have no repository. Event views therefore
 * carry no `isSynced` flag; every local event is editable.
 */
import type {
  AlbumRecord,
  EventRecord,
  HouseholdRecord,
  ListItemRecord,
  ListRecord,
  MediaRecord,
  MealRecord,
  MemberRecord,
  NotificationPrefsRecord,
  PantryItemCreate,
  PantryItemPatch,
  PantryItemRecord,
  RecipeRecord,
  RewardRecord,
  RewardRedemptionRecord,
  TaskCompletionRecord,
  TaskRecord,
} from '../rows'
import type { Json } from '@skylite/shared'

/** The member an event belongs to, joined in by events.listRange. */
export interface EventMember {
  id: string
  name: string
  color: string
}

/**
 * An event as the calendar reads it: the stored record plus its member's
 * name and color (null when the event has no member). Soft-deleted members
 * are still joined, so their past events keep a name.
 */
export type EventView = EventRecord & {
  /** The primary member (events.member_id), joined. */
  member: EventMember | null
  /** Every member of the event (schema v4, event_members): primary first, then household order. */
  memberIds: string[]
  /** The same members with name and color, in the same order. */
  members: EventMember[]
}

/**
 * An event with its member set (schema v4). `memberIds` is read from
 * event_members, primary first, then members.sort_order; member_id mirrors
 * memberIds[0] (see lib/db/repos/assignees.ts).
 */
export type EventWithMembers = EventRecord & { memberIds: string[] }

/** A task with its member set (schema v4, task_members); assigned_member_id mirrors memberIds[0]. */
export type TaskWithMembers = TaskRecord & { memberIds: string[] }

/** A list with all of its items (sort_order asc). */
export type ListWithItems = ListRecord & { items: ListItemRecord[] }

/** Fields callers never supply on create. */
type Generated = 'id' | 'created_at' | 'updated_at'

/** Create input: generated fields optional, everything else as declared. */
export type CreateInput<T> = Omit<T, Generated> & Partial<Pick<T, Extract<keyof T, Generated>>>
export type Patch<T> = Partial<Omit<T, 'id' | 'created_at'>>

export interface CrudRepo<T, C = CreateInput<T>> {
  get(id: string): Promise<T | null>
  create(input: C): Promise<T>
  update(id: string, patch: Patch<T>): Promise<T | null>
  remove(id: string): Promise<boolean>
}

// --- Household & members ----------------------------------------------------

type HouseholdCreate = Pick<HouseholdRecord, 'name'> &
  Partial<Pick<HouseholdRecord, 'id' | 'timezone' | 'sleep_start' | 'sleep_end' | 'settings'>>

/** A partial settings object; merged into households.settings with json_patch. */
export type HouseholdSettingsPatch = { [key: string]: Json | undefined }

export interface HouseholdsRepo {
  /** The single local household, or null before onboarding. */
  get(): Promise<HouseholdRecord | null>
  /**
   * Fails if a household already exists (single-row table). `timezone`
   * defaults to deviceTimeZone() (lib/wallclock), never the schema's 'UTC'
   * placeholder, unless given.
   */
  create(input: HouseholdCreate): Promise<HouseholdRecord>
  /**
   * Plain columns are overwritten. `settings`, when present, is MERGED into
   * the stored object in SQL (`settings = json_patch(settings, ?)`, RFC 7396):
   * keys in the patch overwrite, nested objects merge recursively, a key set
   * to null is removed, keys not mentioned are kept. It never replaces the
   * whole object, so two screens saving different settings cannot clobber
   * each other.
   */
  update(patch: Patch<HouseholdRecord>): Promise<HouseholdRecord | null>
  /**
   * Merge `partial` into settings exactly like update({ settings: partial })
   * (one UPDATE with json_patch). Resolves the updated record, or null when
   * there is no household.
   */
  patchSettings(partial: HouseholdSettingsPatch): Promise<HouseholdRecord | null>
  /** Wipes the household and, by cascade, all of its data. */
  remove(): Promise<boolean>
}

type MemberCreate = Pick<MemberRecord, 'household_id' | 'name' | 'color'> &
  Partial<Pick<MemberRecord, 'id' | 'role' | 'avatar_url' | 'sort_order'>>

export interface MembersRepo extends CrudRepo<MemberRecord, MemberCreate> {
  /** sort_order asc; soft-deleted members excluded unless asked. */
  list(householdId: string, opts?: { includeDeleted?: boolean }): Promise<MemberRecord[]>
  /** Sets deleted_at; history (completions, redemptions) is kept. */
  softDelete(id: string): Promise<boolean>
  reorder(orderedIds: readonly string[]): Promise<void>
}

// --- Calendar ---------------------------------------------------------------

type EventCreate = Pick<EventRecord, 'household_id' | 'title' | 'start_time'> &
  Partial<Omit<EventRecord, 'household_id' | 'title' | 'start_time' | 'created_at' | 'updated_at'>> & {
    memberIds?: string[] | null
  }

/**
 * create/update validate start_time, end_time and original_start (and every
 * exdates entry) with assertWallClock and throw on anything else.
 *
 * Members (schema v4): create and update take `memberIds`, the whole set,
 * primary first; member_id is then derived from it (memberIds[0] or null) and
 * any member_id passed alongside is ignored. A create or patch that only has
 * the legacy member_id (code written before v4) keeps working: an unchanged
 * member_id leaves the set alone, any other value makes the set just that
 * member (or empty for null). Every member must belong to the event's
 * household, or the write throws and changes nothing.
 */
export interface EventsRepo extends CrudRepo<EventWithMembers, EventCreate> {
  /**
   * Every event of the household with its members, created_at desc, in one
   * query. `memberId` keeps only events that member is in.
   */
  list(householdId: string, opts?: { memberId?: string }): Promise<EventWithMembers[]>
  /**
   * Replace the event's member set (one transaction): memberIds[0] becomes
   * the primary (member_id), an empty array clears both. Resolves the event,
   * or null when it does not exist. Emits 'events' and 'event_members' when
   * something changed.
   */
  setMembers(id: string, memberIds: readonly string[]): Promise<EventWithMembers | null>
  /**
   * Single events overlapping [start, end) plus every recurring master (and
   * its overrides) that could produce an occurrence there, each with its
   * member joined (one query), start_time asc. `start`/`end` are wall-clock
   * strings, validated with assertWallClock. Expansion happens in the caller.
   * Each view carries every member (memberIds, members). There is no member
   * filter here on purpose: a series and its overrides must be expanded
   * together, so callers filter the expanded occurrences
   * (lib/member-filter.ts).
   */
  listRange(householdId: string, start: string, end: string): Promise<EventView[]>
  /**
   * Append an exdate to a recurring master (delete one occurrence).
   * `occurrenceStart` is a wall-clock string, validated with assertWallClock.
   */
  /**
   * Delete one occurrence of a recurring series: append `occurrenceStart`
   * (validated with assertWallClock) to the master's exdates, unless it is
   * already there (no duplicates; the array is kept sorted). Resolves the
   * updated master, or null when `masterId` does not exist or is not a
   * recurring master (recurrence_rule NULL). An override already stored for
   * that occurrence is deleted in the same transaction.
   */
  addExdate(masterId: string, occurrenceStart: string): Promise<EventWithMembers | null>
  /**
   * The override rows of a series (recurrence_parent_id = seriesId), each
   * replacing one occurrence (identified by original_start), original_start
   * asc. Empty for an unknown id.
   */
  listSeriesOverrides(seriesId: string): Promise<EventWithMembers[]>
  /**
   * Delete the series' overrides whose original_start >= fromWallClock
   * (validated with assertWallClock); the "this and following" edit/delete
   * path. Resolves the number of rows deleted and emits 'events' when > 0.
   */
  removeSeriesOverridesFrom(seriesId: string, fromWallClock: string): Promise<number>
  /**
   * Create or update THE calendar event of a meal (at most one per meal: the
   * unique partial index events_meal), in one statement with
   * ON CONFLICT (meal_id) DO UPDATE.
   *
   * New event: household of the meal; title = the meal's title; start_time =
   * the meal's date + the slot's time from households.settings.meal_plan
   * .meal_times[meal_type] ('HH:mm', defaults breakfast 08:00, lunch 12:00,
   * snack 15:00, dinner 18:00, also used when the setting is missing or
   * malformed); end_time = start + 45 minutes; reminder_minutes NULL.
   * Times are household wall clock strings (see wallclock.ts): the date and
   * the slot time are joined as written and the 45 minutes are wall-clock
   * minutes, like the rest of the app (lib/recurrence.ts shiftWallClock), so
   * they are the same on a DST-change day and in every device timezone. A
   * slot time that the household's DST jump skips is resolved forward
   * (02:30 becomes 03:30) and the end is counted from that (see
   * lib/meal-event-time.ts).
   *
   * Existing event (replan): ONLY the title follows the meal. Times, reminder,
   * description, member and everything else the user edited stay, including a
   * move the user made on the calendar. (A change of the meal's date moves the
   * event in meals.update, see MealsRepo.) Emits 'events' only when the event
   * was created or its title changed.
   *
   * Deleting the meal deletes the event (events.meal_id ON DELETE CASCADE,
   * logged as a 'D'); see MealsRepo.remove. Resolves the event, or null when
   * the meal does not exist.
   */
  upsertForMeal(mealId: string): Promise<EventWithMembers | null>
  /**
   * The calendar events linked to these meals (at most one each), wherever the
   * user moved them, each with its members (memberIds, as every other read).
   * One query per 500 ids; unknown ids and meals without an event are
   * skipped; no particular order. Resolves [] for no ids without touching the
   * database. Writes nothing and emits nothing.
   */
  listForMeals(mealIds: readonly string[]): Promise<EventWithMembers[]>
}

// --- Tasks & stars -----------------------------------------------------------

type TaskCreate = Pick<TaskRecord, 'household_id' | 'title'> &
  Partial<Omit<TaskRecord, 'household_id' | 'title' | 'created_at' | 'updated_at'>> & {
    memberIds?: string[] | null
  }

/**
 * Members (schema v4) follow the same rules as EventsRepo: `memberIds` is the
 * whole set, assigned_member_id mirrors memberIds[0], and a legacy
 * assigned_member_id-only write still works.
 */
export interface TasksRepo extends CrudRepo<TaskWithMembers, TaskCreate> {
  /** created_at desc, with members. `memberId` keeps only tasks that member is in. */
  list(householdId: string, opts?: { memberId?: string }): Promise<TaskWithMembers[]>
  /** Replace the task's member set; see EventsRepo.setMembers. */
  setMembers(id: string, memberIds: readonly string[]): Promise<TaskWithMembers | null>
  /**
   * Tasks (created_at desc) with their members and completions (completed_at
   * desc) attached, in one query. `completionsSinceIso` (UTC ISO) limits the
   * attached completions to completed_at >= it (e.g. today's, for a daily
   * chore board); every task is returned either way. `memberId` keeps only
   * tasks that member is in.
   */
  listWithCompletions(
    householdId: string,
    opts?: { completionsSinceIso?: string; memberId?: string }
  ): Promise<(TaskWithMembers & { completions: TaskCompletionRecord[] })[]>
  /**
   * Record a completion. stars_earned is always the task's CURRENT
   * star_value, read in the same statement (INSERT ... SELECT star_value FROM
   * tasks); callers cannot supply a star count. Rejects when the task does
   * not exist. Returns the completion row.
   *
   * `completedBy` (schema v7) is who marked it done: omitted, the member
   * themselves; "Mark done for…" passes the acting member; null records
   * nobody. A named actor must be an active member of the household.
   */
  complete(
    taskId: string,
    memberId: string,
    opts?: { completedAt?: string; onceSinceIso?: undefined; completedBy?: string | null }
  ): Promise<TaskCompletionRecord>
  /**
   * With `onceSinceIso` (UTC ISO, e.g. the household-day start from
   * lib/taskDay.ts) the insert is skipped, atomically, when that member
   * already completed the task at or after it: a double tap or a second
   * device cannot award the stars twice. Resolves null when skipped; still
   * rejects for an unknown or soft-deleted member or task.
   */
  complete(
    taskId: string,
    memberId: string,
    opts: { completedAt?: string; onceSinceIso: string; completedBy?: string | null }
  ): Promise<TaskCompletionRecord | null>
  /** Remove a member's most recent completion of the task inside the given window. */
  uncomplete(taskId: string, memberId: string, sinceIso: string): Promise<boolean>
}

/**
 * No stars_earned: like tasks.complete, create snapshots the task's current
 * star_value. task_id is required here; it only becomes null later, when the
 * task is deleted (ON DELETE SET NULL keeps the earned stars). completed_by
 * defaults to member_id (see tasks.complete).
 */
type TaskCompletionCreate = { task_id: string } & Pick<TaskCompletionRecord, 'member_id'> &
  Partial<Pick<TaskCompletionRecord, 'id' | 'completed_at' | 'completed_by'>>

/**
 * Every listFor* method returns completed_at desc. A completion whose task
 * was deleted has task_id null; it still counts towards balances and shows up
 * in listForMember / listForHousehold (scoped through members.household_id).
 */
export interface TaskCompletionsRepo extends CrudRepo<TaskCompletionRecord, TaskCompletionCreate> {
  /** `limit` caps the rows returned (newest first); omitted means all. */
  listForTask(taskId: string, opts?: { limit?: number }): Promise<TaskCompletionRecord[]>
  listForMember(memberId: string, opts?: { sinceIso?: string }): Promise<TaskCompletionRecord[]>
  /** All completions of the household's members (join through members, one query). */
  listForHousehold(householdId: string, opts?: { sinceIso?: string }): Promise<TaskCompletionRecord[]>
}

/** Matches StarBalance in hooks/queries/useTasksQuery.ts. */
export interface StarBalance {
  memberId: string
  earned: number
  spent: number
  balance: number
}

/** Implemented over lib/db/queries/balances.ts. */
export interface BalancesRepo {
  /**
   * Earned (task_completions.stars_earned, including completions of deleted
   * tasks) minus spent (the stars_spent snapshot of redemptions with status
   * pending or approved), per non-deleted member in members.list order,
   * computed in one SQL aggregate.
   */
  forHousehold(householdId: string): Promise<StarBalance[]>
  /** Same figures for one member, via correlated per-member subqueries (one query). */
  forMember(memberId: string): Promise<StarBalance>
}

// --- Lists -------------------------------------------------------------------

/** list_type defaults to 'shopping'. */
type ListCreate = Pick<ListRecord, 'household_id' | 'name'> &
  Partial<Pick<ListRecord, 'id' | 'is_default' | 'sort_order' | 'list_type'>>

export interface ListsRepo extends CrudRepo<ListRecord, ListCreate> {
  /** sort_order asc. */
  list(householdId: string): Promise<ListRecord[]>
  /** Lists with unchecked/total item counts, one aggregate query, sort_order asc. */
  listWithCounts(householdId: string): Promise<(ListRecord & { item_count: number; unchecked_count: number })[]>
  /**
   * Every list of the household with all of its items, in exactly two
   * queries (lists, then all their items), regardless of the number of
   * lists. Lists and items both sort_order asc. Replaces useListsQuery's
   * per-list loads.
   */
  listWithItems(householdId: string): Promise<ListWithItems[]>
  reorder(orderedIds: readonly string[]): Promise<void>
}

type ListItemCreate = Pick<ListItemRecord, 'list_id' | 'text'> &
  Partial<Pick<ListItemRecord, 'id' | 'checked' | 'sort_order'>>

export interface ListItemsRepo extends CrudRepo<ListItemRecord, ListItemCreate> {
  /** sort_order asc. */
  list(listId: string): Promise<ListItemRecord[]>
  toggle(id: string, checked: boolean): Promise<ListItemRecord | null>
  clearChecked(listId: string): Promise<number>
  reorder(listId: string, orderedIds: readonly string[]): Promise<void>
}

// --- Meals & recipes ----------------------------------------------------------

type RecipeCreate = Pick<RecipeRecord, 'household_id' | 'title'> &
  Partial<Omit<RecipeRecord, 'household_id' | 'title' | 'created_at' | 'updated_at'>>

export interface RecipesRepo extends CrudRepo<RecipeRecord, RecipeCreate> {
  /** title asc (case-insensitive). */
  list(householdId: string): Promise<RecipeRecord[]>
  /** title asc (case-insensitive). */
  search(householdId: string, query: string): Promise<RecipeRecord[]>
  /**
   * The recipes with these ids, in one query (e.g. the recipes a week of
   * meals links to). Unknown ids are skipped; duplicates are returned once;
   * an empty array resolves [] without touching the database. title asc.
   */
  getMany(ids: readonly string[]): Promise<RecipeRecord[]>
}

type MealCreate = Pick<MealRecord, 'household_id' | 'date' | 'meal_type' | 'title'> &
  Partial<Pick<MealRecord, 'id' | 'recipe_id'>>

/**
 * remove(id) also deletes the meal's linked calendar event, if any
 * (events.meal_id ON DELETE CASCADE, logged as a 'D'), so it emits 'events'
 * as well as 'meals'.
 *
 * update(id, patch): when patch.date changes the meal's date, the linked event
 * (if any) moves in the same transaction by the whole days between the old and
 * the new date: start and end keep their time of day, including a time the
 * user edited, and a null end stays null (wall-clock arithmetic, so a DST
 * change does not matter). Emits 'meals', and 'events' when the event moved.
 * Any other patch leaves the event alone.
 */
export interface MealsRepo extends CrudRepo<MealRecord, MealCreate> {
  /**
   * Meals with date in [startDate, endDate] ('YYYY-MM-DD', inclusive), date
   * asc then breakfast, lunch, dinner, snack.
   */
  listRange(householdId: string, startDate: string, endDate: string): Promise<MealRecord[]>
  /**
   * Upsert the meal into the (household, date, meal_type) slot via
   * INSERT ... ON CONFLICT (household_id, date, meal_type) DO UPDATE. An
   * existing slot keeps its id (input.id is then ignored) and is logged as a
   * 'U'; an empty slot is inserted.
   */
  upsertSlot(input: MealCreate): Promise<MealRecord>
}

// --- Pantry -------------------------------------------------------------------

/**
 * One item per (household, name_key); name_key = pantryNameKey(name) is
 * derived here, never supplied. Merge rule, key version and re-key: see
 * lib/db/pantry-keys.ts.
 */
/** upsert input: the create fields plus how an existing item is changed. */
export type PantryUpsertInput = PantryItemCreate & { mode?: 'add' | 'set' }

export interface PantryRepo {
  get(id: string): Promise<PantryItemRecord | null>
  /** name asc (case-insensitive), then id. */
  list(householdId: string): Promise<PantryItemRecord[]>
  /**
   * Add the item, or change the existing item with the same name_key (one
   * transaction). `mode` says how:
   *   'add' (default, "I bought some"): quantity and unit ADD when both are
   *     plain numbers in compatible units (a bare number counts in the
   *     existing unit: "2 kg" plus "3" is 5 kg) and otherwise the new amount
   *     replaces the old; the EARLIER expiry wins; category and is_staple are
   *     the new ones when given.
   *   'set' ("this is what I have"): every given field replaces the stored
   *     one (quantity 0, a lower amount and a later expiry included); null
   *     clears quantity, unit, category or expiry; an omitted field is kept.
   * The existing display name stays in both modes. A supplied `id` is used
   * only for a new item, and ignored when already taken. Resolves the stored
   * row. Validates and throws on: a blank or over-long name (200), a name with
   * no letter or digit, quantity over 40 characters or a number that is not
   * finite and >= 0 (free text such as "a pinch" is fine), unit over 40,
   * category over 60, expires_on that is not a real 'YYYY-MM-DD' date,
   * is_staple that is not a boolean, NUL in any text, a mode other than the
   * two. Stamps kv 'pantry.keyVersion' on the first write (and re-keys first
   * if it differs).
   */
  upsert(input: PantryUpsertInput): Promise<PantryItemRecord>
  /**
   * Edit one item with the 'set' semantics above: each given field replaces
   * (quantity 0 and lower amounts included), null clears quantity, unit,
   * category or expires_on, omitted fields are kept. A quantity given without
   * a unit keeps the unit; clearing the quantity clears the unit unless one is
   * given. A `name` renames it and recomputes name_key; when the new key is
   * another item's the two are folded into one (the oldest keeps its id and
   * name; fields the patch leaves out are merged, amounts adding when
   * compatible) and then every value the patch states is applied on top, so it
   * wins: a stated quantity (0 included), a null category or expiry, a stated
   * expiry or staple flag are what is stored. The survivor is returned. Same validation as upsert. Null for an unknown id.
   */
  update(id: string, patch: PantryItemPatch): Promise<PantryItemRecord | null>
  /** Delete one item; false for an unknown id. */
  remove(id: string): Promise<boolean>
  /**
   * Items that expire on or before `today` + `days` (expired ones included,
   * they need attention first), expires_on asc then name. `today` is the
   * household's current date 'YYYY-MM-DD' (the repo never converts time
   * zones); `days` is a whole number 0..3650.
   */
  expiringSoon(householdId: string, days: number, today: string): Promise<PantryItemRecord[]>
}

// --- Rewards ------------------------------------------------------------------

type RewardCreate = Pick<RewardRecord, 'household_id' | 'title' | 'star_cost'> &
  Partial<Pick<RewardRecord, 'id' | 'description' | 'image_url' | 'is_active'>>

/**
 * remove(id) contract, in ONE transaction (d.tx):
 *   1. UPDATE reward_redemptions SET status = 'rejected' WHERE reward_id = id
 *      AND status = 'pending' -- a pending request reserves stars, and with
 *      the reward gone nobody could approve or reject it any more, so the
 *      held stars are released back to the member;
 *   2. DELETE the reward. Its other redemptions are kept (reward_id becomes
 *      NULL), so stars already spent on approved ones stay spent.
 * Emits 'rewards' and, when step 1 changed rows, 'reward_redemptions'.
 * Resolves true when the reward was deleted (false, with nothing changed,
 * for an unknown id).
 */
export interface RewardsRepo extends CrudRepo<RewardRecord, RewardCreate> {
  /** star_cost asc. */
  list(householdId: string, opts?: { activeOnly?: boolean }): Promise<RewardRecord[]>
  /**
   * Request a redemption. In one transaction: check the member's balance
   * covers star_cost (pending + approved count as spent), then insert a
   * 'pending' redemption whose stars_spent snapshots the current star_cost. Resolves `{ ok: false, reason }` instead of
   * throwing when the balance is short or the reward is inactive.
   */
  redeem(
    rewardId: string,
    memberId: string
  ): Promise<{ ok: true; redemption: RewardRedemptionRecord } | { ok: false; reason: 'insufficient_stars' | 'inactive' | 'not_found' }>
}

/** Every listFor* method returns created_at desc. */
export interface RedemptionsRepo {
  get(id: string): Promise<RewardRedemptionRecord | null>
  /**
   * Scoped through members.household_id, not rewards: redemptions of a
   * deleted reward (reward_id NULL) are included.
   */
  listForHousehold(householdId: string, opts?: { status?: RewardRedemptionRecord['status'] }): Promise<RewardRedemptionRecord[]>
  listForMember(memberId: string): Promise<RewardRedemptionRecord[]>
  approve(id: string, approvedBy: string): Promise<RewardRedemptionRecord | null>
  /** Rejecting returns the reserved stars to the member's balance. */
  reject(id: string, approvedBy: string): Promise<RewardRedemptionRecord | null>
  remove(id: string): Promise<boolean>
}

// --- Photos (schema v5) ----------------------------------------------------------

export type AlbumCreate = Pick<AlbumRecord, 'household_id' | 'title'> &
  Partial<Pick<AlbumRecord, 'id' | 'is_screensaver' | 'sort_order'>>
export type AlbumPatch = Partial<Pick<AlbumRecord, 'title' | 'is_screensaver'>>

/** An album as the album list shows it. */
export type AlbumSummary = AlbumRecord & {
  /** Items in the album. */
  mediaCount: number
  /**
   * The album's cover: cover_media_id when it names an item of this album,
   * else the first photo (then the first item) in album order; null when the
   * album is empty.
   */
  cover: MediaRecord | null
}

/** A taken-at time as the picker reports it; stored as ISO-8601 UTC (lib/media toTakenAt). */
export type TakenAtInput = string | number | Date | null

export type MediaCreate = Pick<MediaRecord, 'household_id' | 'file_name'> &
  Partial<Pick<MediaRecord, 'id' | 'album_id' | 'type' | 'width' | 'height' | 'duration_seconds' | 'caption' | 'sort_order'>> & {
    taken_at?: TakenAtInput
  }
export type MediaPatch = Partial<Pick<MediaRecord, 'width' | 'height' | 'duration_seconds' | 'caption'>> & {
  taken_at?: TakenAtInput
}

/**
 * 'album': hand order (sort_order, then created_at, id).
 * 'newest' / 'oldest': by taken_at, falling back to created_at for items
 * without a date, then id.
 */
export type MediaOrder = 'album' | 'newest' | 'oldest'

/**
 * Albums. Deleting an album keeps its items (album_id becomes NULL, as on the
 * web) unless `deleteMedia` is set: then its items are deleted in the same
 * transaction and their files are released after the commit
 * (RepoHooks.releaseMediaFile).
 */
export interface AlbumsRepo {
  get(id: string): Promise<AlbumRecord | null>
  /** sort_order, then created_at, id; with item counts and covers, in a fixed number of queries. */
  list(householdId: string): Promise<AlbumSummary[]>
  /** A new album lands last (sort_order = highest + 1) unless sort_order is given. */
  create(input: AlbumCreate): Promise<AlbumRecord>
  /** Rename or mark for the screensaver. Null for an unknown id. */
  update(id: string, patch: AlbumPatch): Promise<AlbumRecord | null>
  /** Albums in `orderedIds` first, in that order, then the rest as they were. Unknown ids are ignored. */
  reorder(householdId: string, orderedIds: readonly string[]): Promise<void>
  /**
   * Choose the cover (null: back to "first item"). Throws when the item is
   * not in this album. Null for an unknown album.
   */
  setCover(albumId: string, mediaId: string | null): Promise<AlbumRecord | null>
  remove(id: string, opts?: { deleteMedia?: boolean }): Promise<boolean>
}

/**
 * Photos and videos. A row holds a bare file name (lib/media
 * isSafeMediaFileName, checked on create; the file is the caller's to copy
 * first with lib/media-files storeMediaFile). Deleting rows releases their
 * files after the commit (RepoHooks.releaseMediaFile); a rolled-back delete
 * releases nothing.
 */
export interface MediaRepo {
  get(id: string): Promise<MediaRecord | null>
  /**
   * The household's items. albumId: a string for one album, null for items in
   * no album, omitted for all. order defaults to 'album' for one album and
   * 'newest' otherwise.
   */
  list(householdId: string, opts?: { albumId?: string | null; order?: MediaOrder }): Promise<MediaRecord[]>
  /** Items in the household's screensaver albums (is_screensaver = 1); order defaults to 'newest'. */
  listScreensaver(householdId: string, opts?: { order?: MediaOrder }): Promise<MediaRecord[]>
  /**
   * Throws for an unsafe file name or one whose extension does not match the
   * type, an album of another household, or a household already holding
   * MAX_MEDIA_ITEMS (lib/media). A new item lands last in its album (or among
   * the items in no album) unless sort_order is given.
   */
  create(input: MediaCreate): Promise<MediaRecord>
  /** Caption, date, size. The file and album do not change here (moveToAlbum). Null for an unknown id. */
  update(id: string, patch: MediaPatch): Promise<MediaRecord | null>
  /**
   * Move items to an album (null: no album), appended in the given order. An
   * album cover that is moved away is cleared. Throws, changing nothing, when
   * the album is unknown or an item belongs to another household. Resolves
   * how many items moved (items already there and unknown ids are skipped).
   */
  moveToAlbum(ids: readonly string[], albumId: string | null): Promise<number>
  /** Hand order inside one album (null: the items in no album); as AlbumsRepo.reorder. */
  reorder(householdId: string, albumId: string | null, orderedIds: readonly string[]): Promise<void>
  remove(id: string): Promise<boolean>
  /** Resolves how many rows were deleted. */
  removeMany(ids: readonly string[]): Promise<number>
}

// --- Device-local --------------------------------------------------------------

export interface NotificationPrefsRepo {
  /** The device's prefs; defaults when never saved. */
  get(): Promise<NotificationPrefsRecord>
  update(patch: Patch<NotificationPrefsRecord>): Promise<NotificationPrefsRecord>
}

/**
 * Side effects a repository cannot do itself (it only has the database).
 * Every hook is optional, runs after the write is committed (after the
 * outermost repos.tx, when inside one), and must not throw.
 */
export interface RepoHooks {
  /**
   * A reward stopped using `value` as its image_url (reward removed, or its
   * picture changed). The app deletes the local file a 'file:' value names.
   */
  releaseRewardImage?: (value: string) => void
  /**
   * A media row was deleted (one item, several, or an album with its items).
   * The app deletes <documents>/photos/<fileName> (lib/media-files).
   */
  releaseMediaFile?: (fileName: string) => void
}

/** The individual repositories. */
export interface RepoSet {
  households: HouseholdsRepo
  members: MembersRepo
  events: EventsRepo
  tasks: TasksRepo
  taskCompletions: TaskCompletionsRepo
  balances: BalancesRepo
  lists: ListsRepo
  listItems: ListItemsRepo
  recipes: RecipesRepo
  meals: MealsRepo
  pantry: PantryRepo
  rewards: RewardsRepo
  redemptions: RedemptionsRepo
  albums: AlbumsRepo
  media: MediaRepo
  notificationPrefs: NotificationPrefsRepo
}

/**
 * Everything a screen or hook can reach. Deliberately has no raw driver: the
 * only way to group writes atomically is `tx`, whose callback receives repos
 * bound to the transaction.
 */
export interface Repos extends RepoSet {
  /**
   * Run `fn` in one transaction (a SAVEPOINT when already inside one). Use
   * only the `r` passed to `fn` inside it: calling the outer repos from there
   * deadlocks (reported by the dev-build watchdog after 2s).
   */
  tx<T>(fn: (r: Repos) => Promise<T>): Promise<T>
}
