import { beforeEach, describe, expect, it, vi } from 'vitest'

const expo = vi.hoisted(() => ({ requireOptionalNativeModule: vi.fn() }))
vi.mock('expo', () => expo)

describe('getTextRecognition', () => {
  beforeEach(() => {
    vi.resetModules()
    expo.requireOptionalNativeModule.mockReset()
  })

  it('is null when the build has no native module (Expo Go, Android, web)', async () => {
    expo.requireOptionalNativeModule.mockReturnValue(null)
    const { getTextRecognition } = await import('./index')
    expect(getTextRecognition()).toBeNull()
    expect(expo.requireOptionalNativeModule).toHaveBeenCalledWith('OpenSlateTextRecognition')
  })

  it('is null, not a crash, when looking the module up throws', async () => {
    expo.requireOptionalNativeModule.mockImplementation(() => {
      throw new Error('no native runtime')
    })
    const { getTextRecognition } = await import('./index')
    expect(getTextRecognition()).toBeNull()
  })

  it('returns the native module when present, looked up once', async () => {
    const mod = { recognizeAsync: vi.fn() }
    expo.requireOptionalNativeModule.mockReturnValue(mod)
    const { getTextRecognition } = await import('./index')
    expect(getTextRecognition()).toBe(mod)
    expect(getTextRecognition()).toBe(mod)
    expect(expo.requireOptionalNativeModule).toHaveBeenCalledTimes(1)
  })
})
