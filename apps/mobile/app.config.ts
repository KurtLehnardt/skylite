import { ExpoConfig, ConfigContext } from 'expo/config'

/**
 * The EAS project id links this app to its expo.dev project, so `eas build` and
 * `eas submit` know which project they belong to. It does not enable push
 * notifications: the app never asks for a remote push token (reminders are local).
 *
 * Get it from the project page on expo.dev (or `eas project:info`) once an Expo
 * account exists, then put it in `apps/mobile/.env` as:
 *   EXPO_PUBLIC_EAS_PROJECT_ID=<uuid>
 * eas-cli ignores `.env` (it sets EXPO_NO_DOTENV=1), so also export it in the
 * shell before running any `eas` command.
 */
function easProjectId(): string {
  const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID

  if (!projectId) {
    throw new Error(
      'EXPO_PUBLIC_EAS_PROJECT_ID is not set. Create the project at expo.dev ' +
        '(slug skylite) or run `eas init`, then set EXPO_PUBLIC_EAS_PROJECT_ID ' +
        'in apps/mobile/.env AND export it in your shell for eas-cli.'
    )
  }

  if (projectId === 'your-project-id') {
    throw new Error(
      'EXPO_PUBLIC_EAS_PROJECT_ID is still the placeholder value. Replace it ' +
        'with the UUID from `eas project:info`.'
    )
  }

  return projectId
}

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'OpenSlate',
  slug: 'skylite',
  version: '1.0.0',
  orientation: 'default',
  icon: './assets/images/icon.png',
  scheme: 'skylite',
  // 'automatic': the OS appearance reaches the app, so Auto and the Dark theme
  // work (ThemeProvider calls Appearance.setColorScheme to keep native chrome in
  // step with the chosen theme). Changing this is a native config change: it
  // needs a native rebuild (the normal install script does it), not an OTA update.
  userInterfaceStyle: 'automatic',
  ios: {
    supportsTablet: true,
    // Explicit rather than relying on the default: multitasking (Split View,
    // Slide Over) requires UIRequiresFullScreen to be false or absent, and
    // the layouts react to window width. Do not set this to true.
    requireFullScreen: false,
    bundleIdentifier: 'com.openslate.app',
    config: {
      /**
       * Skylite uses only the platform's standard HTTPS/TLS, which is exempt
       * from US export regulation. Declaring it here answers the export
       * compliance question up front instead of blocking every single build in
       * App Store Connect waiting for a manual answer.
       *
       * This must be revisited if the app ever ships its own cryptography.
       */
      usesNonExemptEncryption: false,
    },
    /**
     * `NSUserTrackingUsageDescription` was removed along with the
     * `expo-tracking-transparency` plugin — see the note on `plugins` below.
     *
     * `NSFaceIDUsageDescription` is required before anything calls Face ID
     * (expo-local-authentication): iOS terminates an app that invokes it
     * without this string. The parental PIN reset uses it.
     *
     * `CFBundleAllowMixedLocalizations` lets iOS localise system UI (alerts,
     * pickers, share sheet) to the device language. The removed
     * Apple sign-in plugin used to set it; without it, system UI
     * falls back to English on non-English iPads.
     */
    infoPlist: {
      CFBundleAllowMixedLocalizations: true,
      NSFaceIDUsageDescription: 'OpenSlate uses Face ID to reset your Security PIN.',
    },
  },
  android: {
    adaptiveIcon: {
      foregroundImage: './assets/images/adaptive-icon.png',
      backgroundColor: '#3B82F6',
    },
    package: 'com.openslate.app',
    /**
     * No `permissions` array on purpose.
     *
     * It used to read `['NOTIFICATIONS']`, which is not an Android permission —
     * the constant is `android.permission.POST_NOTIFICATIONS`. Expo writes
     * unrecognised entries into the manifest verbatim, so the build declared a
     * permission that does not exist while the one it needed came from
     * somewhere else entirely: the `expo-notifications` config plugin adds
     * `POST_NOTIFICATIONS` itself.
     *
     * Leaving the key out means the manifest contains exactly the permissions
     * the installed plugins require, which is what Play's permissions
     * disclosure is checked against. Add `blockedPermissions` if a dependency
     * ever drags in something unwanted.
     */
    intentFilters: [
      {
        action: 'VIEW',
        /**
         * `autoVerify` is deliberately absent.
         *
         * It only means anything for `http`/`https` App Links, where Android
         * fetches `/.well-known/assetlinks.json` from the host to verify the
         * claim. On a custom scheme there is no host and nothing to verify, so
         * it was inert — and it had no iOS counterpart (`ios.associatedDomains`
         * is unset), so the two platforms were not even claiming to do the same
         * thing.
         *
         * The app has no https App Links and no household invites: it is
         * local only, and the invite screen (app/(auth)/join/[token].tsx) was
         * removed, so `skylite://join/...` matches no route. The scheme is
         * still used for notification and in-app deep links.
         */
        data: [{ scheme: 'skylite' }],
        category: ['BROWSABLE', 'DEFAULT'],
      },
    ],
  },
  plugins: [
    'expo-router',
    'expo-secure-store',
    /**
     * `expo-tracking-transparency` was removed, together with its
     * `NSUserTrackingUsageDescription` string.
     *
     * Nothing in the app ever called `requestTrackingPermissionsAsync`, and no
     * analytics or advertising SDK is initialised or declared (see lib/logger.ts). Shipping
     * the ATT framework and a tracking usage string for an app that does no
     * tracking is an App Review privacy-questionnaire mismatch: the binary
     * links AppTrackingTransparency while the Privacy Nutrition Label truthfully
     * declares no tracking.
     *
     * Add it back — plugin, dependency, usage string, and an actual
     * `requestTrackingPermissionsAsync()` call before any tracking begins — only
     * if the app ever collects data used to track users across other companies'
     * apps or websites.
     */
    'expo-font',
    'expo-web-browser',
    [
      /**
       * Photos screen (issue #176) and recipe import from a photo (issue #153).
       * Adding this plugin needs a native rebuild.
       *
       * Photos are picked with the system picker, which shows only what the
       * user chooses. For the Photos screen they are copied into the app's own
       * storage; for a recipe import the picture is only read on the device
       * (Apple Vision) and then deleted. The strings below are what iOS shows
       * when it asks for access to the photo library or the camera. The camera
       * opens only when the user taps "Take a photo" on the recipe import
       * screen. The microphone is declared unused (false) so no microphone
       * string or Android permission is added.
       */
      'expo-image-picker',
      {
        photosPermission:
          'OpenSlate reads the photos you choose, either to copy them into its albums on this iPad or to read the text of a recipe. They stay on the iPad and are never uploaded.',
        cameraPermission:
          'OpenSlate uses the camera only when you tap Take a photo to import a recipe from a printed page or card. The picture is read on this iPad, then deleted. It is never uploaded.',
        microphonePermission: false,
      },
    ],
    [
      /**
       * Splash via the config plugin (the legacy top-level `splash` key used the
       * 1024x1024 splash-icon.png at resizeMode 'contain', which scaled with the
       * screen and looked oversized on iPad). A centred
       * white S on the app-icon blue, fixed at 200pt wide, so it is the same
       * on phones and every iPad size. No `dark` variant: it would be identical,
       * and expo-prebuild would need a `dark` splash entry to differ, so one splash
       * serves both modes.
       */
      'expo-splash-screen',
      {
        backgroundColor: '#3B82F6',
        image: './assets/images/adaptive-icon.png',
        imageWidth: 200,
      },
    ],
    [
      'expo-notifications',
      {
        icon: './assets/images/notification-icon.png',
        color: '#3B82F6',
      },
    ],
  ],
  experiments: {
    typedRoutes: true,
  },
  extra: {
    router: {
      origin: false,
    },
    eas: {
      projectId: easProjectId(),
    },
  },
})
