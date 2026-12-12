# Data disclosures: Apple Privacy Nutrition Labels and Play Data Safety

One set of facts, two forms. The facts come from reading the source of the iPhone and iPad app in `apps/mobile`, and match [`PRIVACY.md`](../../../PRIVACY.md) (Part 1). Each pull request that adds a network request, a permission or a Keychain item must update this file and `PRIVACY.md` together. The checklist is at the bottom of `PRIVACY.md`.

This file replaces an older version that described a cloud-backed design (accounts, Supabase, remote push). That design is not in the app any more.

Forms reference:
[Apple: App privacy details](https://developer.apple.com/app-store/app-privacy-details/) and
[Play: Data safety](https://support.google.com/googleplay/android-developer/answer/10787469).

---

## The governing facts

1. **No accounts and no developer server.** All household data is in a local SQLite database (`openslate.db`) and, for the Security PIN, in the iOS Keychain. The app sends nothing to the developer; the developer sees only what someone posts in a GitHub issue, plus whatever Apple provides to users who opted in.
2. **The only network requests are started by the user:** Report an issue (opens a prefilled GitHub issue page), the Privacy Policy link, importing a recipe from a web page address the user types (the app downloads that page directly from the website, https only), opening a recipe's source link when the user taps it (an in-app browser, `https://` or `http://` only), and loading a reward picture from an address saved by an earlier version (the form no longer takes one). Details in `PRIVACY.md`.
3. **No analytics, advertising, attribution, crash reporting or tracking SDK is in the app.** No such package is declared in `apps/mobile/package.json`. `app.config.ts` documents that the tracking-transparency plugin was removed.
4. **No over-the-air updates:** `expo-updates` is not a dependency and no `updates` or `runtimeVersion` key is configured.
5. **Notifications are local.** Nothing calls `getExpoPushTokenAsync`. The remote push registration code was removed from the repository.
6. **Permissions:** notifications (when the user turns a reminder on) and Face ID (only for "Forgot PIN?"). **Photos:** the Photos screen opens the iOS system photo picker (PHPicker) when the user taps Add photos. The picker runs in iOS, the app is not given access to the photo library and receives only the photos and videos the user chooses (videos up to 120 seconds and 200 MB), which it copies into its own storage on the device. The screensaver plays those videos on the device with the system video player (expo-video), muted unless the user taps the speaker button; playback makes no network request and records nothing. The microphone is not used. **Recipe import from a photo:** the Import menu's "From a photo" screen opens the same system picker ("Choose a photo") or, only when the user taps "Take a photo", the camera (`NSCameraUsageDescription`; iOS asks the user the first time). The picture is read on the device with Apple Vision (`VNRecognizeTextRequest`, local module `apps/mobile/modules/openslate-text-recognition`), with no network request and no third-party recognition service, and the temporary copy is deleted right after. The picture is never saved to the photo library, stored in the app, put in a recipe or backup, or uploaded; only the recognised text the user checks and saves is kept, as part of the recipe. The usage text for the photo library (`NSPhotoLibraryUsageDescription`) covers the picker. No location, microphone, contacts, device calendar or health access. Play Data safety: no photo or video data is collected or shared (it is processed on the device and not sent off it); on iOS, the privacy label stays "Data Not Collected" because the picture never leaves the device.
7. **Backups are user-made, unencrypted files** shared through the iOS share sheet: a JSON file, or, when the user turns on Include photos (off by default), a `.tar` archive that also holds copies of the photos, videos and reward pictures the data refers to. They leave the app only where the user sends them; the app uploads nothing.
8. **Erase all data** deletes every table row, device settings, cached backup copies (including a restore's temporary folder), scheduled notifications and the PIN Keychain items.

Not in this version, so not declared here: an AI provider, grocery or delivery providers, calendar sync, sync to the user's own Supabase project, any use of the camera other than the recipe photo import, or any other use of the photo library than the system picker for adding photos to albums and reading a recipe photo (Pinterest links are recognised from the text and never fetched). See the maintainers' checklist in `PRIVACY.md`.

---

## Apple: App Privacy ("Nutrition Labels")

### Data Used to Track You

**None.**

### Data Linked to You

**None.**

### Data Not Linked to You

**None.**

### Answer in App Store Connect

**"Data Not Collected."** Apple counts data as collected when it is sent off the device in a way that lets the developer or a partner keep it. OpenSlate sends no household data to the developer or to any partner.

Judgement notes, so a reviewer's question has an answer:

- **Report an issue.** The user taps a button, and the system or in-app browser opens a GitHub page whose address contains text the user typed and a short diagnostics block (app version, build, OS version, iPhone or iPad, database schema number, theme). The user can read and edit it first. It is user-initiated, goes to GitHub and not to the developer, and the issue only exists if the user submits it. We do not treat this as the app collecting data.
- **Recipe import from a web page.** The user types a web address and taps Continue. The device requests that page directly from the website with a plain `GET` (no cookies, no credentials, no household data), over https only, with a User-Agent `OpenSlate/<version> (recipe import; +https://github.com/KurtLehnardt/OpenSlate)`. The website sees the request and the device's IP address, like any browser visit. Nothing goes to the developer or to a partner, and the recipe is stored by the app only if the user saves it. The app refuses, on the device, addresses written as IP numbers (any spelling), `localhost` and private-network names such as `.local` and `.internal`, but it checks the address as written and does not look up where a name points, so a public name set up to point at a private address is not blocked. iOS may keep a copy of the fetched page in the app's normal web cache (private to the app); the app keeps no copy of its own. On Android (not covered by this file's verification) the HTTP library, OkHttp, may keep a copy in its disk cache in the app's private storage. This is user-initiated and not collection by the developer, so the answer stays "Data Not Collected".
- **Recipe import from a photo.** No network request. The picture the user chooses or takes is read on the device with Apple Vision, the temporary copy is deleted right after, and only the recognised text the user checks and saves is kept. Nothing is sent to the developer or to a partner, so the answer stays "Data Not Collected". It works in airplane mode.
- **Apple analytics and crash reports.** If a user turns on Share With App Developers in iOS, Apple provides the developer crash reports and usage statistics. That is Apple's mechanism, not code in the app, and the developer cannot see anything else from the device. Report an issue is not behind the PIN, so any profile can send typed text to github.com.
- **Reward picture address (older rewards only).** The device downloads an image from an address saved by an earlier version or a restored backup. The reward form no longer accepts one. Pictures the user picks from the device are copied to the app's documents folder (`reward-images/`), use the iOS file picker, make no network request and are in OpenSlate backup files only when the user turns on Include photos. They live in the app's Documents folder, which iOS includes in iCloud and computer device backups. No data is sent to the developer.
- **Face ID.** iOS does the check; the app only receives success or failure. `NSFaceIDUsageDescription` is set in `app.config.ts`.
- **Required reason APIs and privacy manifest.** This file does not cover them. Check the build's privacy manifest separately before submission.

### Account deletion (Guideline 5.1.1(v))

Not applicable: the app has no account creation. Deleting data is Settings, Backup & Restore, Erase all data.

---

## Google Play: Data safety

OpenSlate is described and verified here for iPhone and iPad. The repository has Android configuration (`android` in `app.config.ts`), but Android behaviour has not been verified for this policy, so do not submit this form for an Android build until it has been checked.

If it is checked and the same code runs, the answers would be:

| Question | Answer |
|---|---|
| Does the app collect or share any of the required user data types? | No |
| Is all data encrypted in transit? | Not applicable: no data is sent to the developer. The Report an issue and policy links are HTTPS, and recipe import fetches https addresses only; a recipe source link the user taps can be `http://` or `https://` and opens in a browser like any link; an older saved reward picture address can be `http://` or `https://` (`lib/reward-image.ts` reads both). |
| Can users request that their data is deleted? | Not applicable: no data is held by the developer. Users erase local data in the app. |
| Families Policy | Do not claim it without separate review. |

---

## Fix before either form is submitted

| # | Item | Impact |
|---|---|---|
| 1 | Confirm the policy URL resolves: `https://github.com/KurtLehnardt/OpenSlate/blob/main/PRIVACY.md` (the repository must be public). | Both stores |
| 2 | Done: the unused cloud-era code (Supabase client, sign-in helpers, push registration, realtime, offline queue, legacy cache) and the `@supabase/supabase-js`, `posthog-react-native`, `expo-apple-authentication` and `@react-native-community/netinfo` dependencies were removed. | Accuracy and review risk |
| 3 | Done: `ios.usesAppleSignIn` and the `expo-apple-authentication` plugin were removed, so the `com.apple.developer.applesignin` entitlement is gone. The `aps-environment` entitlement is still added by the `expo-notifications` plugin (the app uses local notifications only and never asks for a push token). | Review risk |
| 4 | Done: `app.config.ts` no longer puts the Supabase URL, the Supabase anon key or the web app URL into `extra`. | Accuracy |
