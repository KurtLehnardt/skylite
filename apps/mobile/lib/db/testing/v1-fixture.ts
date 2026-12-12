/**
 * The shipped schemas (v1, v2, v3, v4, v5, v6) exactly as they reached
 * devices, for upgrade tests that must not depend on the current code's
 * earlier steps, plus the v7 golden schema.
 *
 * vN-schema.json is sqlite_master of a fresh database built by the migrations
 * up to vN at the commit named in its `source` (rows in rowid order, each with
 * the SHA-256 of its SQL). Do not regenerate v1 or v2 from current code: they
 * are the golden references the golden tests compare against; v3 has shipped and
 * is frozen the same way, and so is v4 (multi-member events and tasks).
 * v5-schema.json pins the v5 schema (photo albums and media), now frozen too.
 * v6-schema.json pins the v6 schema (recipes.source_url), now frozen too.
 * v7-schema.json pins the v7 schema (task_completions.completed_by); once v7
 * ships it is frozen as well.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Driver } from '../driver'

export interface SchemaObject {
  type: string
  name: string
  tbl_name: string
  sql: string | null
  sha256: string | null
}

export interface SchemaFixture {
  source: string
  userVersion: number
  objects: SchemaObject[]
}

const loadFixture = (file: string): SchemaFixture => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'))

export const V1_SCHEMA: SchemaFixture = loadFixture('./v1-schema.json')
/** The v2 schema as shipped (main at the commit in its source, before v3 existed). */
export const V2_SCHEMA: SchemaFixture = loadFixture('./v2-schema.json')
/** The v3 schema (list types) as shipped (main at 37b3663, before v4 existed). */
export const V3_SCHEMA: SchemaFixture = loadFixture('./v3-schema.json')
/** The v4 schema (event_members, task_members) as shipped (main at 28b53cb, before v5 existed). */
export const V4_SCHEMA: SchemaFixture = loadFixture('./v4-schema.json')
/** The v5 schema (albums, media) as shipped (main at 9f485a4, before v6 existed). */
export const V5_SCHEMA: SchemaFixture = loadFixture('./v5-schema.json')
/** The v6 schema (recipes.source_url) as shipped (main at 6529ca4, before v7 existed). */
export const V6_SCHEMA: SchemaFixture = loadFixture('./v6-schema.json')
/** The v7 schema (task_completions.completed_by). */
export const V7_SCHEMA: SchemaFixture = loadFixture('./v7-schema.json')

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** sqlite_master of `d` as fixture rows, in rowid order. */
export async function schemaObjects(d: Driver): Promise<SchemaObject[]> {
  const rows = await d.all<Omit<SchemaObject, 'sha256'>>('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY rowid')
  return rows.map((r) => ({ ...r, sha256: r.sql === null ? null : sha256(r.sql) }))
}

/**
 * Turn an empty database into the shipped v1 schema by replaying the
 * fixture's SQL (internal sqlite_* objects are recreated by SQLite itself),
 * seed kv device_id as v1 does, and set user_version 1.
 */
export async function buildShippedV1(d: Driver): Promise<void> {
  await buildFromFixture(d, V1_SCHEMA)
}

/** The same as buildShippedV1, for the shipped v2 schema (user_version 2). */
export async function buildShippedV2(d: Driver): Promise<void> {
  await buildFromFixture(d, V2_SCHEMA)
}

/** The same as buildShippedV1, for the shipped v3 schema (user_version 3). */
export async function buildShippedV3(d: Driver): Promise<void> {
  await buildFromFixture(d, V3_SCHEMA)
}

/** The same as buildShippedV1, for the shipped v4 schema (user_version 4). */
export async function buildShippedV4(d: Driver): Promise<void> {
  await buildFromFixture(d, V4_SCHEMA)
}

/** The same as buildShippedV1, for the shipped v5 schema (user_version 5). */
export async function buildShippedV5(d: Driver): Promise<void> {
  await buildFromFixture(d, V5_SCHEMA)
}

/** The same as buildShippedV1, for the shipped v6 schema (user_version 6). */
export async function buildShippedV6(d: Driver): Promise<void> {
  await buildFromFixture(d, V6_SCHEMA)
}

async function buildFromFixture(d: Driver, fixture: SchemaFixture): Promise<void> {
  await d.tx(async (t) => {
    for (const o of fixture.objects) {
      if (o.sql !== null && !o.name.startsWith('sqlite_')) await t.exec(o.sql)
    }
    await t.run(`INSERT INTO kv (key, value) VALUES ('device_id', '6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab')`)
    await t.exec(`PRAGMA user_version = ${Math.trunc(fixture.userVersion)}`)
  })
}
