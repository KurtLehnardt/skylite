/**
 * Every time the app shows must go through the shared helpers in lib/dates.ts
 * (formatTime, formatHour, formatHHmm, formatTimeRange, formatDateTime,
 * timeOptions5Min), reached through hooks/useTimeFormat.ts, so the 12-hour /
 * 24-hour / Automatic setting applies everywhere and screens re-render when it
 * changes. A screen that builds "3:30 PM" itself, or asks Intl or
 * toLocaleTimeString for a time, would ignore the setting.
 *
 * This scans every source file under apps/mobile (tests, node_modules, ios,
 * android and dist excluded; comments stripped) for the usual ways of
 * formatting a time by hand. The scanner is a pure function over a map of path
 * to text, so the mutation tests below prove it fails on each pattern.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '..')
const SKIPPED_DIRS = new Set(['node_modules', 'ios', 'android', 'dist', '.expo'])
const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs)$/
const TEST_FILE = /\.test\.(ts|tsx)$/

/**
 * The only files allowed to format a time. lib/dates.ts IS the helper.
 * lib/wallclock.ts reads hour and minute fields out of Intl to convert
 * between zones; it never produces text for people.
 */
const ALLOWED = new Set(['lib/dates.ts', 'lib/wallclock.ts'])

type Files = Record<string, string>

const RULES: { name: string; pattern: RegExp }[] = [
  { name: "hour: 'numeric' | '2-digit' (Intl hour field)", pattern: /\bhour\s*:\s*['"`](?:numeric|2-digit)['"`]/ },
  { name: 'hour12 / hourCycle option', pattern: /\b(?:hour12|hourCycle)\b/ },
  { name: 'timeStyle option', pattern: /\btimeStyle\b/ },
  { name: "'h:mm' / 'hh:mm' / 'HH:mm' format string", pattern: /[(,=:]\s*['"`](?:h{1,2}|H{1,2}):mm(?::ss)?(?:\s*a)?['"`]/ },
  { name: 'toLocaleTimeString', pattern: /\btoLocaleTimeString\b/ },
  { name: 'toLocaleString() with no arguments (date and time)', pattern: /\.toLocaleString\(\s*\)/ },
  { name: 'AM / PM text', pattern: /\b(?:AM|PM)\b/ },
  { name: 'hand-made 12-hour conversion of getHours()', pattern: /getHours\(\)[^\n;]*(?:%\s*12|[<>]=?\s*12)/ },
  { name: 'hand-made 12-hour conversion (h % 12 / h > 12)', pattern: /\b(?:h|hour|hours)\s*(?:%\s*12\b|[<>]=?\s*12\b)/ },
]

/** Source with // and block comments blanked out (strings are left alone; none of our patterns need them). */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
}

/** Violations as "path: rule" lines. Pure: takes a map of relative path to source text. */
export function findHandMadeTimeFormatting(files: Files): string[] {
  const out: string[] = []
  for (const [path, text] of Object.entries(files)) {
    if (ALLOWED.has(path) || TEST_FILE.test(path)) continue
    const code = stripComments(text)
    for (const rule of RULES) if (rule.pattern.test(code)) out.push(`${path}: ${rule.name}`)
  }
  return out
}

function loadTree(): Files {
  const out: Files = {}
  for (const name of readdirSync(ROOT, { recursive: true })) {
    const rel = String(name).split('\\').join('/')
    if (rel.split('/').some((part) => SKIPPED_DIRS.has(part))) continue
    if (!SOURCE_FILE.test(rel)) continue
    const abs = join(ROOT, rel)
    if (!statSync(abs).isFile()) continue
    out[rel] = readFileSync(abs, 'utf8')
  }
  return out
}

describe('time formatting goes through lib/dates.ts', () => {
  it('no screen, component, hook or lib file formats a time by hand', () => {
    expect(findHandMadeTimeFormatting(loadTree())).toEqual([])
  })

  it('the scan covers the app folders', () => {
    const paths = Object.keys(loadTree())
    for (const p of ['app/event/[id].tsx', 'components/calendar/DayView.tsx', 'lib/dates.ts', 'hooks/useTimeFormat.ts']) {
      expect(paths).toContain(p)
    }
  })

  it('the screens that show times use the setting', () => {
    const tree = loadTree()
    const consumers = [
      'components/calendar/DayView.tsx',
      'components/calendar/WeekView.tsx',
      'components/calendar/ScheduleView.tsx',
      'app/event/[id].tsx',
      'app/task/[id].tsx',
      'components/events/EventForm.tsx',
      'components/ui/TimeSelect.tsx',
      'app/settings/appearance.tsx',
      'app/settings/notifications.tsx',
      'app/settings/screensaver.tsx',
      'components/display/ScreensaverProvider.tsx',
    ]
    for (const p of consumers) expect(tree[p], p).toMatch(/useTimeFormat/)
  })
})

describe('the scanner (mutation tests)', () => {
  const scan = (src: string, path = 'components/Foo.tsx') => findHandMadeTimeFormatting({ [path]: src })

  it('passes code that uses the helper', () => {
    expect(scan("const { formatTime } = useTimeFormat()\nconst t = formatTime(new Date())")).toEqual([])
    expect(scan('const t = n.toLocaleString("en-US")')).toEqual([])
  })

  it.each([
    ["const o = { hour: 'numeric', minute: '2-digit' }", 'hour:'],
    ["new Intl.DateTimeFormat(undefined, { hour: '2-digit' })", 'hour:'],
    ['const o = { hour12: true }', 'hour12'],
    ["const o = { hourCycle: 'h23' }", 'hourCycle'],
    ["d.toLocaleTimeString([], { minute: '2-digit' })", 'toLocaleTimeString'],
    ['const s = d.toLocaleString()', 'toLocaleString()'],
    ["fmt(d, 'h:mm a')", "format string"],
    ["fmt(d, 'HH:mm')", "format string"],
    ["const f = { format: 'hh:mm' }", "format string"],
    ["const s = h < 12 ? 'AM' : 'PM'", 'AM'],
    ['const s = `${h} PM`', 'AM'],
    ['const x = d.getHours() % 12', 'getHours'],
    ['const x = d.getHours() > 12 ? 1 : 2', 'getHours'],
    ['const x = h > 12 ? h - 12 : h', '12-hour'],
    ["const o = { timeStyle: 'short' }", 'timeStyle'],
  ])('flags %s', (src, rule) => {
    const hits = scan(src)
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.join('\n')).toContain(rule)
  })

  it('flags it in a brand-new folder too', () => {
    expect(scan("const o = { hour: 'numeric' }", 'features/new/Clock.tsx')).toHaveLength(1)
  })

  it('ignores comments, tests and the allowed files', () => {
    expect(scan("// shows 3 PM, hour: 'numeric'\n/* h:mm a */ const a = 1")).toEqual([])
    expect(scan("const o = { hour: 'numeric' }", 'lib/Foo.test.ts')).toEqual([])
    expect(scan("const o = { hour: 'numeric' }", 'lib/dates.ts')).toEqual([])
    expect(scan("const o = { hour: 'numeric' }", 'lib/wallclock.ts')).toEqual([])
  })

  it("allows 'HH:mm' in messages and stored-value descriptions (not a format call)", () => {
    expect(scan("throw new Error(`must be 'HH:mm'; got ${v}`)")).toEqual([])
  })
})
