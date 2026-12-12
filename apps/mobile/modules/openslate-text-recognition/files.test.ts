import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The native files must be in git. A bare `ios/` rule in apps/mobile/.gitignore once
 * hid modules/openslate-text-recognition/ios/, so a clean checkout built an app
 * without the module and autolinking found nothing.
 */
const MODULE_DIR = join(import.meta.dirname)
const REQUIRED = [
  'expo-module.config.json',
  'index.ts',
  'ios/OpenSlateTextRecognition.podspec',
  'ios/OpenSlateTextRecognitionModule.swift',
]

function trackedFiles(): string[] | null {
  try {
    const out = execFileSync('git', ['ls-files', '--', '.'], { cwd: MODULE_DIR, encoding: 'utf8' })
    return out.split('\n').filter(Boolean)
  } catch {
    return null // not a git checkout (an exported tarball)
  }
}

describe('openslate-text-recognition native files', () => {
  it.each(REQUIRED)('%s is on disk', (file) => {
    expect(existsSync(join(MODULE_DIR, file)), file).toBe(true)
  })

  it('every required file is tracked by git (not hidden by a .gitignore rule)', () => {
    const tracked = trackedFiles()
    if (tracked === null) return
    for (const file of REQUIRED) expect(tracked, `${file} is not in git`).toContain(file)
  })

  it('the module config names the Swift module class that exists', () => {
    const config = JSON.parse(readFileSync(join(MODULE_DIR, 'expo-module.config.json'), 'utf8')) as {
      apple: { modules: string[] }
    }
    const swift = readFileSync(join(MODULE_DIR, 'ios/OpenSlateTextRecognitionModule.swift'), 'utf8')
    expect(swift).toContain('class OpenSlateTextRecognitionModule: Module')
    expect(config.apple.modules).toEqual(['OpenSlateTextRecognitionModule'])
  })
})
