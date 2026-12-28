# Wellcon Expense on iPhone

There are two versions with the same screens and the same km rules:

| | A. Link version (`ios` folder) | B. App version (`ios-app` folder) |
|---|---|---|
| Records km with the iPhone locked | **No** | **Yes, like Android** |
| Apple Developer account (99 USD a year) | Not needed | Needed |
| Install | Safari > Add to Home Screen | TestFlight or App Store |
| 9:00 reminder | From the server | From the iPhone itself |
| Approval notifications | Yes | Not yet (the count shows in the app) |

# A. Link version

An iPhone cannot install an APK. As in EMS, the iPhone app is installed from a link and works from the Home Screen.
No Mac, App Store or Apple fee is needed.

## 1. Server (Apps Script)
1. Replace the code of `Code.gs` and `Report.html` with the new files and save.
2. At once: **Deploy > Manage deployments > Edit (pencil) > New version > Deploy**. Do not run any function before this.

## 2. GitHub
1. **Settings > Pages > Source: GitHub Actions**. (On a free GitHub account the repository must be Public.)
2. Upload the `ios` folder, `google-apps-script`, `app` and `.github/workflows/iphone.yml`, then **Commit**.
   If the `.github` folder is not visible on your computer: **Add file > Create new file**, name
   `.github/workflows/iphone.yml`, and paste the content of that file.
3. **Actions > Build iPhone app**: wait for the green tick and open it. The link for the staff is shown there
   (`https://<username>.github.io/<repository>/`). If it is red, check step 1 and press **Re-run all jobs**.

The secret `SHEET_API_URL` is the one already used for the APK.

## 3. 9:00 AM reminder for iPhones (once)
In Apps Script: **Triggers (clock icon) > Add Trigger** > function `remindIphones` > deployment **Head** >
**Time-driven** > **Minutes timer** > **Every 10 minutes** > **Save**.
It sends once a day between 9:00 and 9:30. Android phones keep doing their own reminder.

## 4. On each iPhone
1. Open the link in **Safari**. **Share > Add to Home Screen > Add** (keep **Open as Web App** on if it is shown).
2. Open **Wellcon Expense** from the Home Screen and log in with the same email and PIN.
3. Tap **Tap here to turn on notifications**, then **Allow** (iOS 16.4 or newer).
4. At the first START TRIP allow the location (**While Using**), with **Precise Location** on.

## What is different from Android
- **Location only while the app is open on the screen.** Apple does not allow a Home Screen app to record in the background.
  Keep the app open while travelling (the screen stays on by itself on iOS 18.4 or newer; on older versions set
  Settings > Display & Brightness > Auto-Lock to Never during the trip).
- If the iPhone is locked, open the app **at every place visited**, until the km change. The server then adds the road
  distance between those places. A round trip made with the app closed all the time cannot be counted.
- Wait for the start point after START TRIP before locking the phone.
- Removing the icon from the Home Screen deletes the login and trips that are not uploaded yet.
- Updates: after each Commit the app shows **Update available**.

# B. App version (km also with the iPhone locked)

## Free check first (no Apple account needed)
GitHub > **Actions > Build iPhone App Store app > Run workflow**. A green tick means the app builds.

## Apple account
1. Join the Apple Developer Program at developer.apple.com/programs, best as the company.
2. **developer.apple.com > Account > Identifiers > +**: App ID, Bundle ID (explicit) `com.wellcon.expense`.
   If that name is taken, choose another and put the same one in `ios-app/project.yml` (PRODUCT_BUNDLE_IDENTIFIER).
3. **appstoreconnect.apple.com > Apps > + > New App**: iOS, name Wellcon Expense, the Bundle ID from step 2, any SKU.
4. **App Store Connect > Users and Access > Integrations > App Store Connect API > Team Keys > +**, access **Admin**.
   Download the `.p8` file (possible only once) and note the Key ID and the Issuer ID.

## GitHub secrets (Settings > Secrets and variables > Actions)
| Secret | Value |
|---|---|
| `APPLE_TEAM_ID` | Team ID (developer.apple.com > Account > Membership details) |
| `APPLE_KEY_ID` | Key ID |
| `APPLE_ISSUER_ID` | Issuer ID |
| `APPLE_KEY_P8` | The whole text of the `.p8` file |

Never paste these anywhere else.

## Send and install
1. **Actions > Build iPhone App Store app > Run workflow**. The app then appears in App Store Connect > **TestFlight**.
2. Add the staff as testers there. External testers need a short review by Apple the first time.
3. Staff install Apple's **TestFlight** app and open the invitation.
4. Location: first **Allow While Using App**, then **Change to Always Allow** when asked. Precise Location on.

A TestFlight build works for 90 days, so run the workflow again before that. For permanent use submit it to the App Store
(ask Apple for "unlisted" distribution to keep it off the public search).

## Good to know
- Do not swipe the app away during a trip: like a force stop, that ends the recording until the app is opened again.
- The trip is uploaded when the app is opened and the trip has ended.
- Log out of version A before using B, and do not run a trip in both.
