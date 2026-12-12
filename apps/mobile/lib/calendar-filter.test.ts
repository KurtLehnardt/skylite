import { describe, expect, it } from 'vitest'
import {
  effectiveSelection,
  eventMatchesFilter,
  filterEvents,
  filterSummary,
  memberChipLabel,
  parseFilter,
  serializeFilter,
  toggleFilterMember,
} from './calendar-filter'

const ACTIVE = ['ann', 'bo', 'cy']

const solo = { id: 'solo', member_id: 'ann', memberIds: ['ann'] }
const shared = { id: 'shared', member_id: 'ann', memberIds: ['ann', 'bo'] }
const bo = { id: 'bo', member_id: 'bo', memberIds: ['bo'] }
const nobody = { id: 'nobody', member_id: null, memberIds: [] }
const legacy = { id: 'legacy', member_id: 'cy' }
const removedOnly = { id: 'removed', member_id: 'zed', memberIds: ['zed'] }
const removedAndCy = { id: 'removedAndCy', member_id: 'zed', memberIds: ['zed', 'cy'] }

const ids = (events: readonly { id: string }[]) => events.map((e) => e.id)

describe('toggleFilterMember', () => {
  it('adds and removes without mutating', () => {
    const start = ['ann']
    expect(toggleFilterMember(start, 'bo')).toEqual(['ann', 'bo'])
    expect(toggleFilterMember(['ann', 'bo'], 'ann')).toEqual(['bo'])
    expect(start).toEqual(['ann'])
  })
})

describe('effectiveSelection', () => {
  it('drops ids that are not active members and keeps member order', () => {
    expect(effectiveSelection(['cy', 'zed', 'ann'], ACTIVE)).toEqual(['ann', 'cy'])
    expect(effectiveSelection(['zed'], ACTIVE)).toEqual([])
  })
})

describe('filterEvents', () => {
  const all = [solo, shared, bo, nobody, legacy, removedOnly, removedAndCy]

  it('shows everything when no chip is selected', () => {
    expect(filterEvents(all, [], ACTIVE)).toBe(all)
  })

  it('shows an event when any of its members is selected, and unassigned events', () => {
    expect(ids(filterEvents(all, ['bo'], ACTIVE))).toEqual(['shared', 'bo', 'nobody', 'removed'])
  })

  it('shows a multi-member event for each of its members', () => {
    expect(ids(filterEvents([shared], ['ann'], ACTIVE))).toEqual(['shared'])
    expect(ids(filterEvents([shared], ['bo'], ACTIVE))).toEqual(['shared'])
    expect(ids(filterEvents([shared], ['cy'], ACTIVE))).toEqual([])
  })

  it('combines several selected members', () => {
    expect(ids(filterEvents(all, ['ann', 'cy'], ACTIVE))).toEqual([
      'solo', 'shared', 'nobody', 'legacy', 'removed', 'removedAndCy',
    ])
  })

  it('always shows an event with no member, and one that has none left after removals', () => {
    expect(eventMatchesFilter(nobody, ['ann'], ACTIVE)).toBe(true)
    expect(eventMatchesFilter(removedOnly, ['ann'], ACTIVE)).toBe(true)
  })

  it('ignores a soft-deleted member when matching a shared event', () => {
    expect(eventMatchesFilter(removedAndCy, ['ann'], ACTIVE)).toBe(false)
    expect(eventMatchesFilter(removedAndCy, ['cy'], ACTIVE)).toBe(true)
  })

  it('falls back to member_id when memberIds is absent', () => {
    expect(eventMatchesFilter(legacy, ['cy'], ACTIVE)).toBe(true)
    expect(eventMatchesFilter(legacy, ['ann'], ACTIVE)).toBe(false)
  })

  it('shows everything when the whole selection was removed', () => {
    expect(filterEvents(all, ['zed'], ACTIVE)).toBe(all)
  })

  it('shows nothing assigned when the household has no active member and a stale id is stored', () => {
    expect(filterEvents([solo], ['ann'], [])).toEqual([solo])
  })
})

describe('stored value', () => {
  it('round-trips and removes duplicates', () => {
    expect(parseFilter(serializeFilter(['ann', 'bo', 'ann']))).toEqual(['ann', 'bo'])
  })

  it('reads a missing, corrupt or wrongly shaped value as no selection', () => {
    expect(parseFilter(null)).toEqual([])
    expect(parseFilter('')).toEqual([])
    expect(parseFilter('{broken')).toEqual([])
    expect(parseFilter('{"a":1}')).toEqual([])
    expect(parseFilter('["ann",3,"",null,"bo"]')).toEqual(['ann', 'bo'])
  })
})

describe('labels', () => {
  it('names the viewer and summarises the selection', () => {
    expect(memberChipLabel('Ann', true)).toBe('Ann (you)')
    expect(memberChipLabel('Ann', false)).toBe('Ann')
    expect(filterSummary([])).toBe('Showing all members')
    expect(filterSummary(['Ann'])).toBe('Showing events for Ann')
    expect(filterSummary(['Ann', 'Bo', 'Cy'])).toBe('Showing events for Ann, Bo and Cy')
  })
})
