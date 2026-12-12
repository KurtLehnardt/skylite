import { describe, expect, it } from 'vitest'
import { completedByLabel, FORMER_MEMBER } from './completion-actor'

const MEMBERS = [
  { id: 'mom', name: 'Mom', deleted_at: null },
  { id: 'bo', name: 'Bo' },
  { id: 'ex', name: 'Dad', deleted_at: '2026-11-01T00:00:00.000Z' },
  { id: 'blank', name: '   ', deleted_at: null },
]

describe('completedByLabel', () => {
  it('names the acting member by display name when a parent marked it done for a child', () => {
    expect(completedByLabel({ member_id: 'bo', completed_by: 'mom' }, MEMBERS)).toBe('Marked done by Mom')
  })

  it('adds nothing for a self-completion: the row already names the member', () => {
    expect(completedByLabel({ member_id: 'bo', completed_by: 'bo' }, MEMBERS)).toBeNull()
  })

  it('adds nothing for a completion recorded before v7 (NULL) or a row without the field', () => {
    expect(completedByLabel({ member_id: 'bo', completed_by: null }, MEMBERS)).toBeNull()
    expect(completedByLabel({ member_id: 'bo' }, MEMBERS)).toBeNull()
  })

  it('says "a former member" for a removed (soft-deleted) actor, never their old name', () => {
    expect(FORMER_MEMBER).toBe('a former member')
    expect(completedByLabel({ member_id: 'bo', completed_by: 'ex' }, MEMBERS)).toBe('Marked done by a former member')
  })

  it('says "a former member" for an actor not in the list', () => {
    expect(completedByLabel({ member_id: 'bo', completed_by: 'gone' }, MEMBERS)).toBe('Marked done by a former member')
    expect(completedByLabel({ member_id: 'bo', completed_by: 'mom' }, [])).toBe('Marked done by a former member')
  })

  it('falls back to "Someone" for a blank name', () => {
    expect(completedByLabel({ member_id: 'bo', completed_by: 'blank' }, MEMBERS)).toBe('Marked done by Someone')
  })

  it('a removed earner credited by a parent still names the parent', () => {
    expect(completedByLabel({ member_id: 'ex', completed_by: 'mom' }, MEMBERS)).toBe('Marked done by Mom')
  })
})
