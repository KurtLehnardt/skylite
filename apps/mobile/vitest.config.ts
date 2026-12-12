import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// Tests live under lib/, hooks/, components/, modules/ and theme/ (never app/: expo-router treats every file there as a route).
export default defineConfig({
  resolve: {
    // Repos import lib/utils (generateId), which imports the RN polyfill.
    alias: {
      'react-native-get-random-values': resolve(import.meta.dirname, 'lib/db/testing/rn-random-values-stub.ts'),
    },
  },
  test: {
    environment: 'node',
    include: [
      'lib/**/*.test.{ts,tsx}',
      'hooks/**/*.test.{ts,tsx}',
      'components/**/*.test.{ts,tsx}',
      'theme/**/*.test.{ts,tsx}',
      'modules/**/*.test.{ts,tsx}',
    ],
  },
})
