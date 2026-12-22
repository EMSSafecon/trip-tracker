# Day Status, Report, Expense and Approval: setup

> Push notifications (approvals, like WhatsApp): see **NOTIFICATIONS-SETUP.md**.

The admin does this once. Do it in this order: Google Sheet first, then GitHub.

## 1. Google Sheet (the Trip Tracker sheet)
1. Save a copy of your current Apps Script code somewhere first.
2. Open **Extensions > Apps Script**. Replace the old code with all of `google-apps-script/Code.gs`.
3. Create a file with **+ > HTML**, name it **Report**, and paste all of `google-apps-script/Report.html`.
   If the Report file already exists, replace its code.
4. At the top, choose the function **setup**, click **Run** and **Allow** the permissions
   (Drive permission is for bill and RC photos).
5. **Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy**. The URL stays the same.
   Do not choose "New deployment", it changes the URL.

## How the data is kept (small and simple)
**One row per employee per day** in the **Days** sheet. That one row holds everything about the day:
day status, attendance, trips (count, first start, last end, km, places, route link), the expense,
and the approval (status, approver, who decided, when, reason). A second trip, a change, a resubmit or an
approval updates the same row; nothing is added. 100 employees for a whole year is about 30,000 rows.

- The last column ("Details") holds the app's trip and bill details. Do not edit it.
- The old sheets **Trips, Stops, Attendance, Expenses, ApprovalLog** (from earlier versions) are no longer used.
  They can be deleted after setup.
- The report reads only the rows of the month it shows, so it stays fast as the sheet grows.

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
- **9:00 AM**: a notification goes only to people who have not chosen today's status (not on a trip, not on Sunday or a holiday).
- **9:30 AM**: if no status that needs no trip was chosen and no trip has started, the day is marked Leave.
- START TRIP asks for the status first if it was not chosen (Working is pre-selected).
- A trip on a day without a status counts as Working.
- A past day's status can be set or corrected in **Report & Expense** (Day status box), until its expense is approved.

## 2. Policy and Master
The **Policy** sheet is created by setup and already holds the whole Annexure-I policy:
DA (HQ / EX-HQ / Outstation), Food Allowance, Meeting Allowance, Night Travel, rate per km and km limits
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
| TVSO, VSO, TDE, Sr. VSO | ASM. No ASM: DRSM. No DRSM: RSM. None: Admin |
| TDM, ASM, Sr. ASM | RSM. No RSM: DRSM. None: Admin |

- **Admin** = anyone with `ALL` in `Report Access` of the **Employees** sheet (HR). Admin can approve everything.
- The approver opens **Report & Expense** in the app (or the web link) and taps the **Approvals** tab:
  Approve, Reject (a reason is required) or Approve all.
- RSM / DRSM also see, read only, everything in their team that is waiting with an ASM, and the whole team's calendar.
- The employee sees Approved / Rejected on the calendar and the reason. A rejected day can be corrected and submitted again.
- An expense can be changed until it is approved. After approval it is locked.

## Car permission
- Car is **not eligible** until approved. When an employee chooses a car, the app asks for a car request.
- The first request needs a photo of the vehicle **RC** (kept for later requests, can be changed).
- The request goes to the same approver as expenses (above), and HR / Admin can approve it too.
- One approval = **8 car working days in that month**. When the 8 days are used, the employee requests again.
- Requests are in the **CarRequests** sheet. To change 8 days, change `CAR_DAYS_PER_APPROVAL` in `Code.gs`.

## 3. App update
1. Upload all files from the zip to the GitHub repo and Commit (including the `.github` folder).
2. When Actions shows a green tick, every phone shows "Update available".
3. Check on one phone first, then let everyone update.

## 4. Report for managers
Open the web app URL in a browser and log in with the same email + PIN as in the app.
- Write `ALL` in someone's `Report Access` in the **Employees** sheet: they see everyone's report.
- Or write a `Manager Email` in an employee's row: that manager sees that employee.
- Everyone else sees only their own report.
- A manager must first create an email + PIN in the app.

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
| TA (per km / bus fare) | Not paid for HQ (local) working ("No TA allowed for Local working"). Paid for EX-HQ and OS |
| Meeting / Night travel | Employee only taps "yes", the amount comes from the policy. Night is pre-selected when the trip ran into the night |
| Hotel booked by Travel Desk | Only ASM group (TDM, ASM, Sr. ASM) on OS days: Food Allowance instead of DA |
| Km limit | VSO group: 150 km per day, 2400 km per month. Beyond that the report shows ⚠ "approval needed" (km are not cut) |
| Working with | ASM / RSM name and code from the Master go to columns K and L of the expense sheet |

## Other rules
| Item | Rule |
|---|---|
| HQ | Day total up to 20 km |
| EX-HQ | Day total more than 20 km |
| OS | The day's last trip ended more than 20 km (straight line) from HQ |
| HQ location | Where most trips start. Can be set with `HQ Lat` / `HQ Lng` in the Employees sheet |
| Leave | Status Leave / Compensatory Leave, or no status and no trip by 9:30 AM |
| Late | Working day, trip started after 9:30 AM |
| Holidays | No Leave on Sundays and on dates in the **Holidays** sheet |
| Expense lock | Can be changed until approved. After approval it is locked. If Rejected, it can be corrected and submitted again |

An employee can change the working status by hand, but the report then says "Changed by hand".

To change 9:00 / 9:30 or the weekly off: top of `Attendance.kt`. To change 20 km: `HQ_LIMIT_KM` / `OS_AWAY_KM`
in `Code.gs`, `Report.html` and `app/src/main/assets/report.html`.

Keep **Battery > Unrestricted** and **Autostart** ON on the phone, otherwise the 9:00 and 9:30 notifications can come late.
Leave is still marked as soon as the app is opened.
