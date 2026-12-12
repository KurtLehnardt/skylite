# OpenSlate Privacy Policy

Effective date: 2026-12-12

OpenSlate is an open-source family organizer: calendar, tasks and rewards, lists, meals and recipes. This repository holds two separate products:

- **The iPhone and iPad app** (`apps/mobile`). Part 1 below covers it.
- **The web app** (`apps/web`, built on Supabase and Vercel). Part 2 below covers it. It is a different product with different data handling.

This policy was written by reading the source code, not from a template. If the code and this policy ever disagree, that is a bug: please [open an issue](https://github.com/KurtLehnardt/OpenSlate/issues).

Contents:

- [Part 1: the iPhone and iPad app](#part-1-the-iphone-and-ipad-app)
- [Part 2: the web app](#part-2-the-web-app)
- [Changes to this policy](#changes-to-this-policy)
- [Contact](#contact)
- [Change history](#change-history)
- [For maintainers: update this policy when these ship](#for-maintainers-update-this-policy-when-these-ship)

---

## Part 1: the iPhone and iPad app

### The short version

- Everything you enter stays on your device, in a local database, unless you share a backup or send an issue report. There is no account and no sign-in.
- The developer runs no server for this app, and the app sends nothing to the developer. The developer sees only what someone chooses to post in a GitHub issue and, if you turned on Share With App Developers in iOS, the crash reports and usage statistics Apple provides.
- No analytics, no advertising, no tracking, no crash reporting, no remote push notifications.
- Reminders are scheduled on the device itself.
- The app contacts the internet only when you ask it to (a link you tap, a web page address you enter to import a recipe, or a reward picture address saved by an earlier version of the app or a restored backup). Photos, videos and reward pictures you choose from your device stay on the device. They leave it only inside a backup file that you make with "Include photos" turned on and then choose to share. When you import a recipe from a photo, the text is read on the device and the photo is not uploaded or kept. The full list is in [What the app sends over the network](#what-the-app-sends-over-the-network).
- You can erase everything at any time.

### What the app stores on your device

You type all of this in yourself. None of it is collected from anywhere else.

- **Household:** household name, time zone, and optional sleep hours.
- **Family members:** each member's name, role (admin, member or child) and color. Names can be real names, including children's names.
- **Calendar events:** title, notes, start and end time, a free-text location, reminder time, repeat rule.
- **Tasks and rewards:** task titles, notes, categories, repeat rules, star values, who completed what and when (and who marked it done, when one member marks a chore done for another), reward titles, notes, star costs, an optional reward picture (a built-in icon, or a picture you chose from your device, kept in the app's own storage on the device), and redemptions.
- **Lists:** list names and list items.
- **Meals and recipes:** meal plan entries, recipe titles, descriptions, ingredients, instructions, tags and an optional source link (the web page a recipe came from). A recipe you import from a web page keeps that page's address as its source link, which you can edit or clear before you save and at any time after. You can also type a source link yourself; only `https://` and `http://` addresses are accepted. The source link is stored on the device like the rest of the recipe and is included in backups. Recipes imported by an earlier version kept the address on a last line of the description (`Source: ...`); the app copies that address into the source link and leaves the description as it was.
- **Pantry:** item names, quantities, units, categories and expiry dates.
- **Recipe photos (import from a photo):** a picture you choose or take to import a recipe is read on the device only (see [Permissions the app uses](#permissions-the-app-uses)). The app makes a temporary copy that the system picker or camera hands it, reads the text in it, and deletes the copy as soon as the reading is done, whether or not it worked. The picture is never saved in the app, in a recipe or in a backup, and is never uploaded. Recipes have no picture field, so the only thing kept is the recipe text you check and save.
- **Photos and albums:** album names, which albums the screensaver shows, and for each photo or video its album, size, length, the date it was taken, an optional caption and its order. The photo and video files are copied into the app's own storage on the device and stay there. They are never uploaded anywhere. They leave the device only inside a backup file with photos that you make and choose to share (see [Backups](#backups)). The screensaver can play the videos in the albums it shows. They play on the device with the system video player, start muted, and make sound only if you tap the speaker button on the screensaver. Playing a video makes no network request and records nothing.
- **Device settings:** which member is using this device, whether setup is finished, your color theme, when you last made a backup, whether backups include photos, your notification choices (reminder lead time, daily task summary time, quiet hours), and a random device identifier that is created when the database is created. The identifier is never sent anywhere.
- **Change bookkeeping:** a local log of which rows changed (table, row id, insert/update/delete, time) with no content. It exists for a future sync feature and is erased with everything else.

The database is a SQLite file named `openslate.db` in the app's private storage, which other apps cannot read. The app does not add its own encryption to this file; it relies on iOS's protection of app storage and on your device passcode.

### Security PIN, Face ID and the Keychain

- The optional Security PIN is never stored as typed. The app stores a salted hash of it (PBKDF2-SHA256, 1,200 iterations, random 16-byte salt) in the **iOS Keychain**, not in the database. The Keychain and the wrong-PIN lockout protect it.
- The Keychain also holds the count of wrong PIN attempts, the current lockout timer, and the time of the last "Forgot PIN?" reset (shown to admins as a notice).
- These Keychain items are set to "when unlocked, this device only". iOS does not copy them to iCloud Keychain or move them to another device.
- "Forgot PIN?" asks iOS to confirm it is you, with Face ID, Touch ID or your device passcode. iOS does the check. The app only learns "yes" or "no". It never sees or stores your face, fingerprint or device passcode. Face ID is used for nothing else.
- The app writes no other Keychain items.

### Notifications

- Reminders (event reminders and a daily task summary) are **local notifications** scheduled on your device. They do not use Apple's push service, and no server is involved.
- The app asks iOS for notification permission only when you turn a notification option on (during setup or in Settings). You can change this in iOS Settings at any time.
- A notification shows text from your own data: an event title and time (and its location, if you entered one), or the first few task titles for the day. Anyone who can see your lock screen can see that text unless you hide previews in iOS Settings.
- The app never asks iOS for a push token and has no server that could send remote push notifications.

### Permissions the app uses

| Permission | Why | When |
|---|---|---|
| Notifications | Local reminders and the daily task summary | Only when you turn a notification option on |
| Face ID | Confirm it is you for "Forgot PIN?" | Only when you tap "Forgot PIN?" |
| Photo picker (not a permission) | Choose photos and short videos to add to an album on the Photos screen, or choose a photo of a recipe to read its text | Only when you tap "Add photos", or "Choose a photo" on the recipe photo import screen. The app opens the iOS photo picker and receives only the photos and videos you choose |
| Camera | Take a photo of a printed recipe or a recipe card to read its text | Only when you tap "Take a photo" on the recipe photo import screen. iOS asks the first time. You can change this in iOS Settings |

The app does not use your location, microphone, contacts, device calendar, health data, or advertising identifier, and it does not ask for those permissions. The app opens the camera only when you tap "Take a photo" while importing a recipe from a photo. That picture is read on the device to find its text and is then deleted: it is not saved to your photo library, not stored in the app and not uploaded. Choosing a backup file to restore, or a picture for a reward, uses the iOS file picker, which gives the app only the file you pick.

The app opens the iOS system photo picker only when you tap "Add photos" on the Photos screen. The picker is a screen run by iOS, so the app does not ask for access to your whole photo library and does not see it. The app receives only the photos and videos you choose (a video can be at most 120 seconds long and 200 MB), copies those into its own storage on the device, and the copies stay on the device. They are never uploaded. They leave the device only if you put them in a backup file with "Include photos" and share that file yourself. When you import a recipe from a photo, the same picker is used. The app copies the one picture you choose into a temporary folder, reads the text in it with Apple's text recognition (Vision) **on the device, with no network request**, and deletes the copy straight away. Large pictures are shrunk while they are opened, so they do not fill the device's memory. Nothing from the picture except the recognised text is kept, and that text is only put in the recipe form for you to check. It is saved only if you tap Save Recipe, and then it is stored like any recipe you typed. It works in airplane mode.

### What the app sends over the network

Today the app makes network requests only in these cases. All are started by you.

1. **Report an issue** (Settings, About). You fill in a short form. If you tap the button to open GitHub, the app opens `github.com/KurtLehnardt/OpenSlate/issues/new` in an in-app browser with your text already filled in. The text is part of the page address, so GitHub receives it when the page loads, even before you press Submit. The issue is created, and made public in this open-source repository, only when you press Submit on GitHub. The form also includes a diagnostics block that you can read and edit before you open GitHub: app version and build, iOS version, "iPhone" or "iPad", database schema number, theme name, and feature switches (all "off" today). It contains none of your household data. You can use the Share button instead, which hands the same text to the iOS share sheet and sends nothing by itself. GitHub's own privacy statement applies to anything you send to GitHub.
2. **Privacy Policy link** (Settings, About). Opens this document on GitHub in your browser.
3. **Reward picture address (older rewards only).** The reward form no longer accepts a web address. A reward made by an earlier version, or restored from a backup, can still hold one. The app then downloads that picture from that address to show a thumbnail, and the server that hosts the picture can see your device's IP address and that request. Pictures you choose from your device and the built-in icons make no network request.

4. **Import a recipe from a web page** (Recipes, Import, From a web page). You type or paste a web address and tap Continue. The app then downloads that one page **directly from the website, from your device**. Nothing goes through the developer or any server of ours.
   - What the site can see: the request for the page, your device's IP address, and a User-Agent that reads `OpenSlate/<app version> (recipe import; +https://github.com/KurtLehnardt/OpenSlate)`. The app sends no cookies, no login, and none of your household data. The website's own privacy policy applies to its logs.
   - Only secure (`https`) addresses are fetched. The app refuses, on the device, addresses with a user name or password, a port other than 443, a number instead of a name (IP addresses, in any spelling), `localhost`, and names ending in `.local`, `.localhost`, `.internal` and similar. If the site redirects you, up to five times, every new address has to pass the same rules. These checks look at the address as written. They do **not** look up where a name points: a public-looking name that has been set up to point at an address inside your home network is not blocked.
   - The app waits at most 15 seconds, reads at most 2 MB, and accepts only web pages (HTML). You can tap Cancel while it works.
   - The page is read on your device and the app keeps no copy of it. The recipe is stored only if you tap Save Recipe after checking it, and then it is stored like any recipe you typed, with the page address as its source link. The app does not download pictures from the page. iOS may keep a copy of the downloaded page in the app's normal web cache on the device (private to the app, cleared by iOS when it needs space and when you delete the app); the app does not read it again. On Android, which this policy does not otherwise cover, the HTTP library (OkHttp) may likewise keep a copy in its disk cache in the app's private storage.
   - Links to Pinterest are never fetched. Pinterest's terms do not allow apps to read its pages, so the app recognises a pin link (pinterest.com, regional Pinterest sites, pin.it) from the text you typed, sends no request to Pinterest, and tells you to open the pin, tap through to the original recipe website and share or copy that link instead.
5. **A recipe's source link** (Recipes, a recipe). If a recipe has a source link and you tap it, the app opens that page in an in-app browser (or, if that fails, your default browser), like a link in any other app. The website sees a normal visit from your device. The app opens nothing until you tap, and only `https://` and `http://` addresses. An `http://` page is not encrypted in transit, like any `http://` page in a browser.

That is the complete list. Importing a recipe from a photo is not on it: the text is read on the device and nothing is sent. In particular, the app:

- has no account system and no sign-in, and sends your household data nowhere;
- reads the text in a recipe photo on the device and sends the photo, and the text it finds, nowhere;
- includes no analytics, advertising, attribution or crash-reporting library, and sends no usage or error data (errors are written only to the device's own debug log);
- does not use over-the-air update services (no `expo-updates`): the code you install is the code that runs;
- does not register for remote push notifications.

The iOS app's source used to contain older code from an earlier cloud-based design (a Supabase client, sign-in, remote push registration, realtime updates and an offline queue). That code, and the libraries it used, have been removed from the app, and the Sign in with Apple entitlement is no longer requested. The iOS push entitlement that the notifications library adds to the build is still present but unused: the app never asks iOS for a push token.

### Backups

- "Back up now" (Settings, Backup & Restore) writes one JSON file with your household data (everything in the list above except the PIN, the lockout state, notification settings, theme, and the random device identifier) and opens the iOS share sheet. **You** choose where it goes: Files, iCloud Drive, AirDrop, Mail, another app, or nowhere.
- **Include photos** (Settings, Backup & Restore) is off unless you turn it on. When it is off, photos, videos and reward pictures you chose from your device are not in the backup file: it holds the albums, captions, dates and file names, but not the pictures. After a restore on another device, or on this one after Erase all data, those photos show a placeholder and those rewards show a default icon.
- When **Include photos** is on, the backup is one larger file (a `.tar` archive) that holds the same household data plus a copy of every photo, video and reward picture your data refers to. The app shows how much larger the file will be and asks before it makes it. Photos and videos leave the device only inside this file, and only where you choose to share it. Nothing is uploaded by the app.
- **The backup file is not encrypted.** It contains names (including children's names), events, tasks and other family information in plain text, and with Include photos it also contains your private family pictures and videos. Anyone who gets the file can read it and see them. Store and share it carefully.
- OpenSlate keeps a temporary copy in the app's cache folder while the share sheet is open and deletes it afterwards. A copy left behind by a crash is deleted at the next launch, and Erase all data also sweeps it.
- "Restore from backup" reads a backup file you pick (with or without photos) and replaces the data on the device. A restore also clears the PIN, so you set it again. A backup with photos is first unpacked into a temporary folder in the app's cache. Only pictures that the restored data refers to are kept, and they are moved into the app's storage only after the data has been restored; the temporary folder is then deleted. It is also deleted if the restore fails. If the app is closed during a restore, the folder is deleted at the next launch, after any pictures the restored data refers to are moved into place. Photo and video files on the device that the restored backup does not refer to are not deleted. They are moved to a separate folder in the app's storage and kept for 30 days, in case you restore a newer backup that refers to them, and are then deleted.
- Your iPhone's own system backups (iCloud Backup or a computer backup) may include the app's data, depending on your iOS settings. That is controlled by Apple and by you, not by OpenSlate.
- Backup sharing is only offered on iPhone and iPad.

### Erasing your data, and how long data is kept

- OpenSlate keeps your data until you delete it or delete the app. There is no time limit and no automatic upload.
- **Erase all data** (Settings, Backup & Restore) deletes every row of every table, the device settings, the local change log, the cached backup copies, every reward picture you chose from your device, every photo and video in the app (including those kept after a restore), all scheduled notifications, and every PIN item in the Keychain (PIN hash, wrong-attempt count, lockout timer, reset notice). The app then returns to setup. In the database only the random device identifier is kept, and it never leaves the device. Notifications already delivered stay in Notification Center until you clear them, and iOS may keep cached copies of reward pictures that came from a web address until you delete the app.
- **Deleting the app** removes the database. iOS can keep Keychain items after an app is deleted, so run **Erase all data** before you delete the app. The app handles this: the first time it starts with a new database, it deletes any OpenSlate PIN items left in the Keychain from an earlier install, and checks that they are gone, before it lets you set a PIN. If the Keychain is locked at that moment, the app retries on the next launch.
- Backup files you made are yours. Delete them wherever you saved them.
- Nothing is stored anywhere else, so there is nothing for the developer to delete on your behalf.

### Children

- The app has no accounts. Nobody, including children, signs up, signs in, or gives personal information to the developer through the app.
- The app lets a household enter family members' names, including children's, and track chores and stars. That information stays on the device that the parent or guardian sets up. The developer cannot see it.
- The app shows no advertising, has no tracking, and includes no third-party software that collects data. The developer does not collect, receive, sell or share children's personal information from the app, so the app has no parental consent step. The app itself uses the names on the device to work. The adult who sets up the app is in control of what is entered and can erase it at any time.
- Report an issue is not behind the PIN, so any profile can send typed text to github.com. If a child's information was posted in an issue, tell us and we will delete it.

### What the developer receives, and third parties

- The app sends nothing to the developer. There is no developer server, no database and no log. The developer sees only what someone chooses to post in a GitHub issue and, if you turned on Share With App Developers in iOS, the crash reports and usage statistics Apple provides.
- The app has no third-party services of its own. The only outside parties are the ones you choose to use yourself: GitHub when you open or submit an issue, the website of a web page address you enter to import a recipe, the website of a recipe source link you tap, Apple if you share analytics with developers, the web host of a reward picture address saved by an earlier version, and whatever service you pick when you share a backup file.
- Apple provides the operating system, the App Store, iCloud and notifications on your device. Apple's privacy terms apply to those.
- We do not sell or share your information, because we do not have it.

### Features that are planned and are not in this version

These do **not** exist in the current app and nothing in this policy covers them. Each will send some data to an outside party only when you turn it on. This policy will be updated, and the in-app and store disclosures will be updated with it, **before** any of them ships.

- An AI provider, using your own key, for meal plans and recipes (open issues labeled [`ai`](https://github.com/KurtLehnardt/OpenSlate/issues?q=is%3Aissue+is%3Aopen+label%3Aai)).
- Grocery and delivery providers you connect, such as Kroger, and the shopping cart feature (labels [`kroger`](https://github.com/KurtLehnardt/OpenSlate/issues?q=is%3Aissue+is%3Aopen+label%3Akroger) and [`cart`](https://github.com/KurtLehnardt/OpenSlate/issues?q=is%3Aissue+is%3Aopen+label%3Acart)).
- Calendar sync with Apple Calendar, Google and other calendars ([#97](https://github.com/KurtLehnardt/OpenSlate/issues/97)). This would add a calendar permission.
- Optional sync to a Supabase project that you run yourself.
- Anything that uses the camera for another purpose, or reads the photo library for another purpose such as profile pictures, would add to the permissions above.

---

## Part 2: the web app

This part covers the web app in `apps/web`. It is open-source software that you or someone else deploys. It is not the iPhone and iPad app, and Part 1 does not apply to it.

### Who is responsible

- **The operator is the data controller.** Whoever deploys the web app (the person or organization that owns its Supabase project and Vercel project) decides what is collected and how long it is kept. If you use someone else's copy, that operator's own policy and contact details apply first. This document only describes what the software does.
- **The hosted instance run by the maintainer.** The maintainer (Kurt Lehnardt, [KurtLehnardt](https://github.com/KurtLehnardt) on GitHub) runs a hosted instance of the web app (Vercel and Supabase) for testing and for invited testers. If you use it, the maintainer is the operator for that instance, and this Part 2 applies to it. Public GitHub issues are currently the only contact channel. If you have a privacy request about the hosted instance, open an issue without personal details and ask for a private channel. Do not enter real family information into a test instance.
- **Self-hosting.** If you deploy your own copy, you are the operator. You should adapt this text for your users.

### What the web app stores

Everything below is stored in the operator's Supabase project (a Postgres database, plus Supabase Storage for files).

- **Accounts:** sign-up and sign-in use Supabase Auth with an email address and password.
- **Household data:** household name, time zone, location (a ZIP code or city name, used for weather), sleep hours, settings; members (name, email, role, color, avatar address); events; tasks and completions; lists and items; rewards and redemptions; recipes and meals. A recipe imported from a web page link keeps that page's address as its source link, shown on the recipe.
- **Parental lock PIN:** stored as a salted hash in the household record.
- **Photos and videos, albums:** uploaded files go to a private Supabase Storage bucket named `media`.
- **Imports:** files you upload for import, and the text of forwarded emails including the sender and subject, kept in a private Supabase Storage bucket named `imports`.
- **Invitations:** the invitee's email address, the role offered and a single-use link.
- **Wall displays:** a device pairing token for each paired display.
- **Notifications:** your notification preferences, a log of notifications sent, and web push subscriptions (the browser's push endpoint and keys).
- **Connections to other services (only if the operator turns them on):** calendar sync tokens (Google, Outlook), Google Drive and Google Photos tokens, and Kroger and Walmart connection records. The access and refresh tokens are encrypted with AES-256-GCM using a key held only on the server (`ENCRYPTION_KEY`) before they are saved.
- **Billing (only if Stripe is turned on):** the subscription plan, the Stripe customer reference, and processed Stripe webhook records.
- **Usage counters and log:** how many AI, import and grocery calls a household has made, to enforce plan limits, and a log per member of each metered call with the model name and token counts.
- **Email import:** a forwarding address per household, and the content of emails forwarded to it.

There is no analytics database. Members of the same household see the household's data.

### Outside services the web app can contact

The web app contacts a service only when the operator has configured it (by setting its environment variables) or when you use the matching feature. Hosting and the database are always required.

| Service | When | What is sent |
|---|---|---|
| Supabase | Always | Everything above: it is the database, the login system and the file store. |
| Vercel (or the operator's own host) | Always, if deployed there | Your browser requests, as with any website host. The host keeps its own logs. |
| AI provider: Anthropic by default, or any "OpenAI-compatible" server the operator sets with `AI_BASE_URL` (for example a local model) | When you use an AI feature and the operator set a key | The text you give it (recipe prompt, cuisine, dietary restrictions), the household's meal preferences (dietary restrictions, cuisine preferences, family size, budget) with the titles and tags of existing recipes for a meal plan, and the text, image, PDF or email content you import. Where a provider is a model the operator hosts, the data goes there instead. |
| OpenWeatherMap | When the operator set `OPENWEATHERMAP_API_KEY` | The household's ZIP code or city name. Without the key the app shows made-up sample weather and sends nothing. |
| Google (Calendar, Drive, Photos) | When someone connects Google | OAuth sign-in with Google, and requests to read or write the chosen calendar, to read a chosen document or its images, or to read photos you pick. |
| Microsoft (Outlook calendar) | When someone connects Outlook | OAuth sign-in and calendar requests. |
| Kroger | When someone connects Kroger | OAuth sign-in, product searches, store lookups, and adding grocery items to the Kroger cart. |
| Walmart, Instacart, Amazon Fresh | When someone uses grocery export | Links to the retailer's cart or storefront. |
| QR code service `api.qrserver.com` | When you tap "Show QR Code" in grocery export | Your browser requests a QR image from this third party. The request includes the retailer checkout link. |
| Stripe | When the operator turned on paid plans and someone starts checkout | The signed-in account's email address, the household and user ids, and the chosen plan. |
| Inbound email service | When someone forwards an email to the household's import address (`import-...@import.skylite.app`) | The whole forwarded email goes to whoever runs that mail domain and sends it on to the web app (the route reads SendGrid Inbound Parse format). On a self-hosted copy, that is whoever runs the domain you set up. |
| Calendar feed (ICS) servers | When someone adds an ICS calendar address | The operator's server downloads the address you entered. |
| The website of a recipe link you paste | When you use Paste a Link in the new recipe dialog | The operator's server (not your browser) downloads that one page, and any page it redirects to, from the website you chose. The site sees a request from the server's IP address with the User-Agent `OpenSlate/1.0 (recipe import; +https://github.com/KurtLehnardt/OpenSlate)`; no cookies, no login and none of your household data are sent. The server waits at most 15 seconds, reads at most 2 MB, accepts only web pages (HTML) and only `https://` addresses on the standard port, and refuses addresses that point at a private or internal network. The page is read on the server and not kept; the recipe is saved only if you press Create Recipe after checking it, with the page address as its source link. Pictures on the page are not downloaded. Pinterest links are never fetched: you are asked to open the pin and paste the original recipe site's link instead. Each account can import a limited number of links per minute and per hour. |
| Browser push services (Apple, Google, Mozilla) | When someone turns on web push | Encrypted notification payloads, through the subscription endpoint the browser gave. |

The page fonts are requested through Next.js, which downloads them at build time and serves them from the app's own address.

### Cookies and browser storage

- **Cookies:** the Supabase login session cookies; `skylite-selected-household` (which household you picked, kept for one year); `skylite-device-token` (set when a wall display is paired, kept for one year, not readable by page scripts); `skylite-parental-unlock` (set when the parental PIN is entered, expires after 5 minutes, not readable by page scripts).
- **Local and session storage:** your theme, the selected household, wall display pairing flags and token, whether you dismissed the install prompt, and a short-lived weather cache.
- **IndexedDB and the service worker:** an offline queue and offline copies of data, and a page cache that the service worker clears after 7 days.
- There are no advertising or analytics cookies, no analytics scripts, and no tracking pixels in the web app.

### Keeping and deleting data

- Data stays in the operator's Supabase project until the operator or the household deletes it. The web app has no "delete my account" screen. To remove an account or household, ask the operator, who can delete it in Supabase.
- Backups, logs and copies kept by Supabase, Vercel and the other services above follow those services' own rules.

### Children

The web app holds household member names, including children's, and chore and reward records. Most children appear only as a name an adult typed in. An admin can also invite someone with the Child role, who then signs up with their own email address and password. The operator must get any parental consent the law requires before inviting a child, and is responsible for lawful handling of that data. The software contains no advertising and no analytics.

---

## Changes to this policy

When the app or web app changes in a way that affects data, this file changes in the same pull request, and a row is added to the change history. The effective date at the top is the date of the latest change. The version in the `main` branch of the repository is the current one.

## Contact

OpenSlate has no email address. Ask privacy questions, or report a problem with this policy, by opening an issue: <https://github.com/KurtLehnardt/OpenSlate/issues>. Do not put private family data in a public issue.

## Change history

| Date | Change |
|---|---|
| 2026-12-07 | First version, written from the source code. |
| 2026-12-09 | Recipe import from a web page: the app fetches the page whose address you enter, directly from your device. |
| 2026-12-11 | Recipes have an optional source link (stored on the device and in backups) that opens in a browser when you tap it; imported recipes keep the page address there instead of in the description. |
| 2026-12-11 | Backups can optionally include photos, videos and reward pictures ("Include photos", off by default). Photos leave the device only inside a backup file you choose to share. |
| 2026-12-12 | Web app: recipe import from a pasted link. The operator's server fetches the page whose address you paste, and the recipe keeps that address as its source link. |
| 2026-12-12 | Recipe import from a photo (iPhone and iPad app): you can choose a photo or take one, and the app reads its text on the device with Apple's text recognition. The photo is deleted after it is read and is never uploaded. The camera is used, only for this, when you tap Take a photo. |
| 2026-12-12 | The photo picker also offers short videos, and the screensaver plays videos from its albums on the device, muted unless you turn the sound on. Videos stay on the device, are in a backup only with Include photos, and are never uploaded. |

---

## For maintainers: update this policy when these ship

This policy is only true while the code matches it. Revisit it, in the same pull request, whenever a feature uses the network or adds a permission. Do not ship a feature below until the matching items are done.

- [ ] AI provider with the user's own key ([`ai` issues](https://github.com/KurtLehnardt/OpenSlate/issues?q=is%3Aissue+is%3Aopen+label%3Aai)): name the provider, say exactly what is sent, say it is off until the user turns it on, say where the key is stored, update the App Store privacy answers.
- [x] Recipe import from a web page ([#150](https://github.com/KurtLehnardt/OpenSlate/issues/150)): done in Part 1, "What the app sends over the network", item 4.
- [x] Recipe import from a photo ([#153](https://github.com/KurtLehnardt/OpenSlate/issues/153)): done in Part 1, "What the app stores on your device" (Recipe photos) and "Permissions the app uses". The text is read on the device and nothing is sent. Pinterest links are never fetched (#151), so nothing about Pinterest needs declaring.
- [ ] Kroger and other grocery or delivery providers ([`kroger` issues](https://github.com/KurtLehnardt/OpenSlate/issues?q=is%3Aissue+is%3Aopen+label%3Akroger)): name each provider, what is sent (list items, store or ZIP), and where credentials are stored.
- [ ] Cart feature ([`cart` issues](https://github.com/KurtLehnardt/OpenSlate/issues?q=is%3Aissue+is%3Aopen+label%3Acart)): same as above, plus the disclosure shown before the first send.
- [ ] Calendar sync ([#97](https://github.com/KurtLehnardt/OpenSlate/issues/97)): add the calendar permission and its reason, say what is read and written, and which accounts.
- [ ] Optional sync to the user's own Supabase project: say what is uploaded, that it goes to the user's project and not to the developer, and how to turn it off and delete it.
- [ ] Camera for any purpose other than the recipe photo import, or the photo library for any purpose other than adding photos to albums and reading a recipe photo (for example profile pictures): add the permission, its reason, and where the files are stored.
- [ ] Any analytics, crash reporting, advertising or remote push: this policy's "no analytics" and "no remote push" statements become false. Update it first.
- [ ] Any new place the app stores data off the device, or any new Keychain item.
- [ ] Update `apps/mobile/store/data-safety.md` and the App Store privacy answers to match.
- [ ] Add a row to the change history and set the effective date.
- [ ] Keep `docs/privacy-policy.md` identical to this file (`cp PRIVACY.md docs/privacy-policy.md`).
