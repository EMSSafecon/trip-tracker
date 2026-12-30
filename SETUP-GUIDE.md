# Day Status, Report, Expense and Approval: setup

> Push notifications (approvals, like WhatsApp): see **NOTIFICATIONS-SETUP.md**.

The admin does this once. Do it in this order: Google Sheet first, then GitHub.

## 1. Google Sheet (the Trip Tracker sheet)
1. Save a copy of your current Apps Script code somewhere first.
2. Open **Extensions > Apps Script**. Replace the old code with all of `google-apps-script/Code.gs`.
3. Create a file with **+ > HTML**, name it **Report**, and paste all of `google-apps-script/Report.html`.
   If the Report file already exists, replace its code.
4. At the top, choose the function **setup**, click **Run** and **Allow** the permissions
   (Drive is for bill and RC photos, Sheets for the Google Sheet export). Run it again after every update:
   new features can need a new permission, and without it saving stops working.
5. **Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy**. The URL stays the same.
   Do not choose "New deployment", it changes the URL.

## How the data is kept (small and simple)
**One row per employee per day** in the **Days** sheet, with only the columns that matter:

`Date · Emp Code · Emp Name · Designation · HQ · Day Status · Working Status · Travel Mode · KM · Rate (per km) ·
Travel Fare · DA · Meeting Allowance · Night Travel · Bills · Grand Total · Working With · Expense Status · Approver ·
Remark · Email · Details`

- KM is a whole number (rounded off). It shows the trip km as soon as the trips arrive; after submitting it is the km of the expense.
- Travel Fare = KM × Rate (per km) from the Policy sheet, on every working day (HQ, EX-HQ and OS).
  To go back to "no TA on HQ days", set `TA_ON_HQ = false` at the top of the CALC block in Code.gs (and Report.html).
- Travel Fare includes the bus / train / auto fare when the travel mode is Public Transport.
- Bills = total of the bills. Each bill's amount, remark and photo, the places, route map, start time, and who
  approved and when are kept in the last column **Details** (do not edit it). They show in the report and in the export.
- A second trip, a change, a resubmit or an approval updates the same row; nothing is added.
- **First run after this update:** the old 36-column Days sheet is converted by itself. A copy of the old one is kept
  (hidden) as **Days (old layout backup)**. Check the new Days sheet, then you can delete the backup.
- The old sheets **Trips, Stops, Attendance, Expenses, ApprovalLog** (from earlier versions) are no longer used.
  The app sends its trips of the last 60 days again once, so days that went to those old sheets also appear in Days.

## Approver checks and edits (ASM / RSM / Admin)
In **Approvals** every expense shows everything: day status, HQ / EX-HQ / OS, travel mode, km × rate, each amount,
bills with **View bill**, places, route, and earlier changes.
- **✏️ Check & edit**: change the **km**, working status (DA), meeting, night travel, and each bill's amount / remark
  (or remove a bill). New km = new travel fare (km × the rate of the claim), at once. A bus / train fare stays as claimed.
  The total updates while you type. **Save changes** keeps it waiting; **✓ Save & approve** does both.
- Every change is written down (who, when, what, old total) and shown to the employee, the admin and in the export;
  the employee gets a notification.
- VSO expenses go to the ASM **and** the RSM, ASM expenses go to the RSM (each can edit what waits for them).
- If the employee submits the day again before it is approved, the km come from the trips again.

## Working together: only one claim per day
- Under **Working with**, a VSO picks Alone, his ASM or RSM. An ASM / RSM can also add any **team member**
  (e.g. the VSO he travelled with).
- If two people worked together on a day, **only one of them can claim that day**. Whoever submits first claims it;
  the other one sees *"This day is already claimed by NAME (ASM/VSO)"* and cannot submit.
  If the first claim is rejected, the day is free again.

## Photos
Bill and RC photos open large: pinch with two fingers (or mouse wheel) to zoom, drag to move, double tap to zoom
in / back, or use − 100% +.

## Day Status
Every working day the employee chooses a status. The list is in the **Day Status** sheet and can be changed there:

| Status | Needs trip | Expense | Counts as |
|---|---|---|---|
| Working, Transit, Day Meeting, HQ Meeting, Stockist Meeting, Work But Zero Calls | Yes | Full (km, fare, DA by HQ / EX-HQ / OS, allowances) | Present |
| In House Meeting | No | DA HQ only (plus bills) | Present |
| WFH | No | None | Present |
| Off Duty, Holiday | No | None | Off |
| Leave, Compensatory Leave | No | None | Leave |

- **Expense** can be `Full`, `DA HQ` or `None`. **Counts as** can be `Present`, `Leave` or `Off`.
- **9:00 AM**: a notification goes to people who have not started work: no status chosen, or a status that needs a trip but no trip started. Not on Sunday or a holiday.
- **Nothing is marked automatically.** If no status is chosen and no trip is started, nothing is saved in the sheet for that day (no Leave either).
- START TRIP asks for the status first if it was not chosen (Working is pre-selected).
- A trip on a day without a status counts as Working.
- A past day's status can be set or corrected in **Report & Expense** (Day status box), until its expense is approved.

## 2. Policy and Master
The **Policy** sheet is created by setup and already holds the whole Annexure-I policy:
DA (HQ / EX-HQ / Outstation), Meeting Allowance, Night Travel, rate per km and km limits
for TVSO, VSO, TDE, Sr. VSO, TDM, ASM and Sr. ASM. When the policy changes, change the numbers in this sheet.
(The **Rates** sheet from the earlier version is no longer used and can be deleted.)

Paste your employee master into the **Master** sheet, one row per employee:
`Emp Code | Emp Name | Designation | HQ | ASM Code | ASM Name | RSM Code | RSM Name | Email (optional) | DRSM Code | DRSM Name`
- Write the designation as in the Policy sheet (for example `Sr. VSO`, `ASM`). Spaces and dots don't matter.
- If you fill in the email, only that email can log in with that Emp Code (stops people using a wrong code).
- ASMs, DRSMs and RSMs see their team's report and approvals automatically once they log in with their own Emp Code.
- Leave a code blank when the person has no ASM / DRSM / RSM.
- Changes to Master and Policy show in the app within 2 minutes (they are kept for 2 minutes to make the app faster).

## Approvals
"Submit for approval" puts the expense in that day's row with status **Submitted** (waiting).
The approver's decision (**Approved** / **Rejected**), name, time and reason go in the same row.

| Who submits | Goes to |
|---|---|
| TVSO, VSO, TDE, Sr. VSO | ASM **and** RSM together. No ASM: DRSM and RSM. None: Admin |
| TDM, ASM, Sr. ASM | RSM. No RSM: DRSM. None: Admin |

- **One decision is enough.** When the ASM or the RSM approves (or rejects), it leaves both waiting lists. Both see it under
  **Approved / rejected** in the Approvals tab with the name, for example "Approved by Amit (ASM)". The employee sees the name too,
  and the **Approver** column of the sheet then shows who decided.
- That list shows the decisions for the month on screen and the 10 days before it (the last 100).
- **Admin** = anyone with `ALL` in `Report Access` of the **Employees** sheet (HR). Admin can approve everything.
- The approver opens **Report & Expense** in the app (or the web link) and taps the **Approvals** tab:
  Approve, Reject (a reason is required) or Approve all.
- RSM / DRSM also see, read only, everything in their team that is waiting with others, and the whole team's calendar.
- The employee sees Approved / Rejected on the calendar and the reason. A rejected day can be corrected and submitted again.
- An expense can be changed until it is approved. After approval it is locked.

## Car permission
- Car is **not eligible** until approved. When an employee chooses a car, the app asks for a car request.
- The first request needs a photo of the vehicle **RC** . It is attached only once;
  later requests need no photo. To let someone attach a new RC, clear their **RC Photo** cell in the **Employees** sheet.
- The request goes to the same approvers as expenses (above), and HR / Admin can approve it too.
- One approval = **8 car working days in that month**. When the 8 days are used, the employee requests again.
- Requests are in the **CarRequests** sheet. To change 8 days, change `CAR_DAYS_PER_APPROVAL` in `Code.gs`.

## 3. App update
1. Upload all files from the zip to the GitHub repo and Commit (including the `.github` folder).
2. When Actions shows a green tick, every phone shows "Update available".
3. Check on one phone first, then let everyone update.

## 4. Admin / ASM / RSM on a computer (Team expenses)
Open the **web app URL** (the same URL as the SHEET_API_URL secret) in Chrome on the computer and log in
with email + PIN. **First time on a computer, or forgot the PIN?** Tap *First time here, or forgot PIN?*:
a code comes by email, then set a 4-digit PIN. Bookmark the page; it works like software.

Who sees whom:
- `ALL` in **Report Access** (Employees sheet) = admin / HR: sees every employee.
- ASM, DRSM, RSM see the employees that have their Emp Code in the Master sheet. A `Manager Email` also works.
- Everyone else sees only their own report.

The admin screen works like software: a menu on the left on a computer, tabs at the top on a phone.
Admin (Report Access ALL) sees **Expenses, Approvals, Vehicle RC** (no "My calendar", since the admin does not travel).
ASM / RSM also see their own calendar.

**📊 Expenses**
- Month totals: employees, claimed, approved, approval pending, km, expenses not filed.
- One row per employee: days, leave, km, travel fare, DA, meeting, night, bills, total, approved, pending, not filed.
- Search, filter by designation, HQ, or show only "Approval pending" / "Expenses not filed" / "Approved expenses".
- Click a column title to sort (e.g. highest total first). 50 employees at a time, "Show more" for the rest.
  The header and the total row stay in place while scrolling.
- Click a name: every day with day status, HQ / EX-HQ / OS, travel mode, km, **rate per km**, each amount, total,
  approval status, places and route map. **View** opens each bill photo; **View RC** opens the vehicle RC.
- **📊 Export to Google Sheet** makes a Google Sheet in Drive folder **Trip Tracker Reports** (tabs *Summary* and
  *Daily details*); **Download as Excel** gives an .xlsx. Exporting again updates the same sheet.

**🚗 Vehicle RC**
- One row per employee: RC, and the latest car request of the month with its status and who decided it.
- Bills are shown in **Expenses** (click a name).
- Click any picture to open it large; ‹ › moves to the next one, Esc closes.
- The pictures open here even though the Drive files stay private: the server shows them only to people who may
  see that employee (admin, or that employee's ASM / DRSM / RSM).

On a phone the lists become cards that are easy to tap.

Bill and RC photos go to the Drive folder **Trip Tracker Bills** and stay private.
Share that folder with whoever approves expenses.

## What the employee does
1. In the morning tap the status at the top of the home screen and choose today's status.
2. Working day: tap START TRIP (it asks for the status if not chosen yet). In the evening tap END TRIP.
3. Open **Report & Expense** > the date. The first time, enter the Emp Code.
   Name, designation, HQ, ASM and RSM come from the Master.
4. Just tap: travel mode (remembered for next time), Meeting, Night travel, Working with
   (Alone / ASM / RSM). Add bills with a photo if any. Tap **Submit for approval**. All amounts come from the policy.
5. The **calendar** shows every date: HQ / EX-HQ / OS / Leave / WFH ..., km, and the expense amount
   (green = approved, amber = waiting, red = rejected, grey km = expense not filled).

## How km are counted
- GPS km from the trip. Where GPS was off for a while, the server adds the road distance from Google
  (not a straight line). There is no meter reading.
- The sheet's "Route Map" link lets Google choose its own route, so its km differ from the real route.
  The real route is shown in the app under "See route on map".

## Policy rules the app applies
| Item | Rule |
|---|---|
| DA | From the Policy sheet, by designation and HQ / EX-HQ / OS |
| TA (per km / bus fare) | KM (rounded) × Rate from the Policy sheet, on every working day: HQ, EX-HQ and OS |
| Meeting / Night travel | Employee only taps "yes", the amount comes from the policy. Night is pre-selected when the trip ran into the night |
| Extra km | Added once to the total of the day (all trips of the day together), and the fare is on that total: 25 to below 50 km = +2, 50 to below 70 = +5, 70 to 100 = +7, more than 100 = +15. Days from before this rule are not changed. Table: `extraKm` in `Code.gs`, `Report.html` (both copies), `TripStore.kt` and `ios/trip.js` |
| Km limit | VSO group: 150 km per day, 2400 km per month. Beyond that the report shows ⚠ "approval needed" (km are not cut) |
| Working with | ASM / RSM name and code from the Master go to columns K and L of the expense sheet |

## Other rules
| Item | Rule |
|---|---|
| HQ | Day total up to 20 km |
| EX-HQ | Day total more than 20 km |
| OS | The day's last trip ended more than 20 km (straight line) from HQ |
| HQ location | Where most trips start. Can be set with `HQ Lat` / `HQ Lng` in the Employees sheet |
| Leave | Status Leave / Compensatory Leave chosen by the employee. Never marked automatically |
| Late | Working day, trip started after 9:30 AM |
| Holidays | No reminder and no Late on Sundays and on dates in the **Holidays** sheet |
| Expense lock | Can be changed until approved. After approval it is locked. If Rejected, it can be corrected and submitted again |

An employee can change the working status by hand, but the report then says "Changed by hand".

To change 9:00 / 9:30 or the weekly off: top of `Attendance.kt`. To change 20 km: `HQ_LIMIT_KM` / `OS_AWAY_KM`
in `Code.gs`, `Report.html` and `app/src/main/assets/report.html`.

Keep **Battery > Unrestricted** and **Autostart** ON on the phone, otherwise the 9:00 notification can come late.
