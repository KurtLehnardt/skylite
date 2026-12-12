/**
 * JS side of the OpenSlate text recognition module (iOS only, Apple Vision).
 *
 * The interface is one function on purpose, so a test can replace it with a
 * plain object. `getTextRecognition()` is null when the native module is not in
 * the app: Expo Go, Android, the web, and unit tests.
 */
import { requireOptionalNativeModule } from 'expo'

export interface NativePoint {
  x: number
  y: number
}

/** One recognised line. Box and corner values are fractions of the image (0 to 1), origin top left. */
export interface NativeTextBlock {
  text: string
  x: number
  y: number
  width: number
  height: number
  confidence: number
  /** The corners along the text direction: a tilted line has tilted corners. */
  corners: {
    topLeft: NativePoint
    topRight: NativePoint
    bottomLeft: NativePoint
    bottomRight: NativePoint
  }
}

export interface NativeRecognition {
  /** Pixel size of the (downscaled) image that was read. */
  width: number
  height: number
  blocks: NativeTextBlock[]
}

export interface TextRecognitionModule {
  /**
   * Reads the text in the image file at `uri` (a file:// URI) on the device.
   * The image is decoded no larger than `maxDimension` pixels on its longest side.
   */
  recognizeAsync(uri: string, maxDimension: number): Promise<NativeRecognition>
}

let cached: TextRecognitionModule | null | undefined

/** The native module, or null when this build does not contain it. Never throws. */
export function getTextRecognition(): TextRecognitionModule | null {
  if (cached !== undefined) return cached
  try {
    cached = requireOptionalNativeModule<TextRecognitionModule>('OpenSlateTextRecognition')
  } catch {
    cached = null
  }
  return cached
}
