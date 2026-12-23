# Push notifications (like WhatsApp): setup

After this, notifications arrive instantly, even when the app is closed:

| When | Who gets it | Tapping it opens |
|---|---|---|
| An expense is submitted | Its approver (ASM / DRSM / RSM, or HR if nobody) | Approvals |
| A car request is sent | Its approver | Approvals |
| An expense or car request is approved / rejected | The employee (with the reason) | Calendar |
| 9:00 AM, status not chosen or trip not started | The employee (with the Leave warning) | App (list of statuses) |
| 9:30 AM, no status and no trip | The employee (marked Leave) | App |

Push uses Google Firebase (free). It is done once, by the admin, on a computer. About 15 minutes.

## Part A: Firebase project
1. Open https://console.firebase.google.com with the same Google account as the sheet.
2. **Create a project** (or **Add project**). Name: `Trip Tracker`. Google Analytics: turn **off**. **Create project**.
3. On the project page click the **Android** icon (Add app).
   - Android package name: `com.triptracker.app` (exactly like this)
   - Click **Register app**, then **Download google-services.json**. Skip the other steps (Next, Next, Continue).

## Part B: Give the app its Firebase file (GitHub)
4. Open the downloaded `google-services.json` in Notepad. Select all (Ctrl+A), copy (Ctrl+C).
5. GitHub repo > **Settings** > **Secrets and variables** > **Actions** > **New repository secret**.
   - Name: `GOOGLE_SERVICES_JSON`
   - Secret: paste. Click **Add secret**.

## Part C: Give the server its Firebase key (Apps Script)
6. Firebase console > gear icon > **Project settings** > **Service accounts** tab >
   **Generate new private key** > **Generate key**. A `.json` file downloads.
   Keep this file private. Do not put it on GitHub or send it on WhatsApp.
7. Open that file in Notepad, select all, copy.
8. Apps Script > **Project Settings** (gear on the left) > **Script Properties** > **Add script property**.
   - Property: `FCM_SERVICE_ACCOUNT`
   - Value: paste the whole file. Click **Save script properties**.
9. Paste the new `Code.gs` and `Report.html`. Run **setup** and click **Allow**
   (it now also asks to "connect to an external service", that is Firebase).
10. **Deploy > Manage deployments > Edit > Version: New version > Deploy**.

## Part D: New app version
11. Upload the files from the zip to GitHub and Commit.
12. In **Actions**, open the new run. The step "Firebase config for push notifications" must say
    **Push notifications: ON**. Wait for the green tick.
13. On the phone: open the app > **Update**. Open the app once, and allow notifications if asked.

## Part E: Test
14. In the app tap your email at the top > **Test notification**.
    A notification "Notifications are working ✓" should arrive in a few seconds.
    - "Push is not in this app build": the `GOOGLE_SERVICES_JSON` secret is missing (Part B), or the app is not updated.
    - "Push is not set up on the server": `FCM_SERVICE_ACCOUNT` is missing (Part C), or the new version was not deployed.
    - Sent but nothing arrives: see Part F. If it still fails, in Firebase **Project settings > Cloud Messaging**,
      check that **Firebase Cloud Messaging API (V1)** is **Enabled**.
15. Every approver (ASM, RSM, HR) must update the app and open it once, so the server knows their phone.

## Part F: Phone settings (needed for Realme, Oppo, Vivo, Xiaomi, Samsung)
These phones stop background apps. Without this, the 9:00 / 9:30 notifications can be late or never come.
On each phone: **Settings > Apps > Wellcon Expense** and set:
- **Notifications**: On (all categories on)
- **Battery**: Unrestricted / Don't optimize / Allow background activity
- **Auto launch / Autostart**: On
- In the recent apps screen, lock the app (lock icon) so it is not cleared.

If notifications are off, the app shows a yellow bar at the top: tap it to turn them on.

## Not arriving? Find the exact reason

**1. On the phone (anyone):** tap the account icon ▸ **Test notification**. A box shows a check for every step:

| Line | What to do if it shows ✗ |
|---|---|
| App was built without Firebase | Part B: add GOOGLE_SERVICES_JSON on GitHub, build again, install the new app |
| Notifications are OFF for this app | Phone Settings ▸ Apps ▸ Wellcon Expense ▸ Notifications ▸ On |
| Server: FCM_SERVICE_ACCOUNT is missing | Part C, then Deploy ▸ Manage deployments ▸ Edit ▸ **New version** |
| Firebase rejected the key | Paste the whole key file again in Part C (from `{` to `}`) |
| Your approver has not opened the app with this Emp Code | The ASM must log in to the app once and enter **their own Emp Code** (the same code as in the ASM Code column of the Master). Or put the ASM's email in Master column I (Email) on the ASM's own row |
| Your approver's phone has no notification token | The ASM must install the **new** app and open it once (then tap Test notification on their phone) |

**2. In Apps Script (admin):** open the script, choose **checkNotifications** in the function list at the top, press **Run**, then look at the **Execution log**. It lists every ASM / DRSM / RSM with ✓ or ✗ and the reason, and the last 30 notifications with what happened to each (sent, or why not).

## Good to know
- If a person uses two phones, both get the notification. Logging out stops notifications on that phone.
- The home screen button shows the number waiting, for example "📊 Approvals • 3".
- If push is not set up, everything else works the same, just without these notifications.
