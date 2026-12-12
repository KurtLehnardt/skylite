import { beforeEach, describe, expect, it, vi } from 'vitest'

const picker = vi.hoisted(() => ({
  launchImageLibraryAsync: vi.fn(),
  launchCameraAsync: vi.fn(),
  requestCameraPermissionsAsync: vi.fn(),
}))
const cache = vi.hoisted(() => ({ deleteFileQuietly: vi.fn() }))
const linking = vi.hoisted(() => ({ openSettings: vi.fn() }))
const native = vi.hoisted(() => ({ module: null as null | { recognizeAsync: ReturnType<typeof vi.fn> } }))

vi.mock('expo-image-picker', () => picker)
vi.mock('react-native', () => ({ Linking: linking }))
vi.mock('../../lib/backup/cache-files', () => cache)
vi.mock('../../modules/openslate-text-recognition', () => ({ getTextRecognition: () => native.module }))

import { currentImportFeatures, openAppSettings, photoRecognitionAvailable, pickRecipePhotoText } from './importPhoto'

const asset = (uri = 'file:///cache/ImagePicker/p.jpg') => ({ canceled: false, assets: [{ uri }] })
const recognised = { width: 100, height: 100, blocks: [{ text: 'Soup', x: 0.1, y: 0.1, width: 0.5, height: 0.05, confidence: 1 }] }

beforeEach(() => {
  vi.clearAllMocks()
  native.module = { recognizeAsync: vi.fn().mockResolvedValue(recognised) }
  picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: true })
})

describe('pickRecipePhotoText', () => {
  it('reads a library photo on the device and deletes the cache copy', async () => {
    picker.launchImageLibraryAsync.mockResolvedValue(asset())
    expect(await pickRecipePhotoText('library')).toEqual({ kind: 'text', text: 'Soup' })
    expect(native.module!.recognizeAsync).toHaveBeenCalledWith('file:///cache/ImagePicker/p.jpg', expect.any(Number))
    expect(cache.deleteFileQuietly).toHaveBeenCalledWith('file:///cache/ImagePicker/p.jpg')
    expect(picker.requestCameraPermissionsAsync).not.toHaveBeenCalled()
  })

  it('asks for the camera permission, then takes a photo', async () => {
    picker.launchCameraAsync.mockResolvedValue(asset('file:///cache/Camera/c.jpg'))
    expect((await pickRecipePhotoText('camera')).kind).toBe('text')
    expect(picker.requestCameraPermissionsAsync).toHaveBeenCalledTimes(1)
    expect(cache.deleteFileQuietly).toHaveBeenCalledWith('file:///cache/Camera/c.jpg')
  })

  it('does not open the camera when permission is refused', async () => {
    picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: false })
    expect((await pickRecipePhotoText('camera')).kind).toBe('denied')
    expect(picker.launchCameraAsync).not.toHaveBeenCalled()
  })

  it('treats a cancelled picker as cancelled', async () => {
    picker.launchImageLibraryAsync.mockResolvedValue({ canceled: true, assets: null })
    expect(await pickRecipePhotoText('library')).toEqual({ kind: 'cancelled' })
  })

  it('only offers images, one at a time, with no editing', async () => {
    picker.launchImageLibraryAsync.mockResolvedValue({ canceled: true, assets: null })
    await pickRecipePhotoText('library')
    expect(picker.launchImageLibraryAsync).toHaveBeenCalledWith(
      expect.objectContaining({ mediaTypes: ['images'], allowsMultipleSelection: false, allowsEditing: false })
    )
  })

  it('falls back to unavailable without opening any picker when the native module is missing', async () => {
    native.module = null
    expect(photoRecognitionAvailable()).toBe(false)
    expect((await pickRecipePhotoText('library')).kind).toBe('unavailable')
    expect((await pickRecipePhotoText('camera')).kind).toBe('unavailable')
    expect(picker.launchImageLibraryAsync).not.toHaveBeenCalled()
    expect(picker.requestCameraPermissionsAsync).not.toHaveBeenCalled()
  })

  it('reports availability when the module is present', () => {
    expect(photoRecognitionAvailable()).toBe(true)
  })
})

describe('currentImportFeatures', () => {
  it('turns photo import on when the native module is present', () => {
    expect(currentImportFeatures().photo).toBe(true)
  })

  it('turns photo import off when the module is missing (Expo Go, Android, web), so the menu and the Pinterest guidance offer Paste text', () => {
    native.module = null
    const features = currentImportFeatures()
    expect(features.photo).toBe(false)
    expect(features.paste && features.file && features.web).toBe(true)
  })
})

describe('openAppSettings', () => {
  it('opens the app page in iOS Settings', async () => {
    linking.openSettings.mockResolvedValue(undefined)
    expect(await openAppSettings()).toBe(true)
    expect(linking.openSettings).toHaveBeenCalledTimes(1)
  })

  it('reports false instead of throwing when Settings cannot be opened', async () => {
    linking.openSettings.mockRejectedValue(new Error('no'))
    expect(await openAppSettings()).toBe(false)
  })
})
