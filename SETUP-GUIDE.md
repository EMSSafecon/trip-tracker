# Report, 9:30 Leave, Meter KM and Expense: setup

The admin does this once. Do it in this order: Google Sheet first, then GitHub.

## 1. Google Sheet (the Trip Tracker sheet)
1. Save a copy of your current Apps Script code somewhere first.
2. Open **Extensions > Apps Script**. Replace the old code with all of `google-apps-script/Code.gs`.
3. Create a file with **+ > HTML**, name it **Report**, and paste all of `google-apps-script/Report.html`.
   If the Report file already exists, replace its code.
4. At the top, choose the function **setup**, click **Run** and **Allow** the permissions
   (Drive permission is for bill and meter photos).
   This Google account needs edit access to the "EXPENSES DETAILS" sheet.
5. **Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy**. The URL stays the same.
   Do not choose "New deployment", it changes the URL.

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
"Submit for approval" sends the day's expense straight to the approver (it is written as "Final Submit",
like in the old page, so the old approval page still works too).

| Who submits | Goes to |
|---|---|
| TVSO, VSO, TDE, Sr. VSO | ASM. No ASM: DRSM. No DRSM: RSM. None: Admin |
| TDM, ASM, Sr. ASM | RSM. No RSM: DRSM. None: Admin |

- **Admin** = anyone with `ALL` in `Report Access` of the **Employees** sheet (HR). Admin can approve everything.
- The approver opens **Report & Expense** in the app (or the web link) and taps the **Approvals** tab:
  Approve, Reject (a reason is required) or Approve all.
- The employee sees Approved / Rejected on the calendar and the reason. A rejected day can be corrected and submitted again.
- An expense can be changed until it is approved. After approval it is locked.
- Every submit, approve and reject is written to the **ApprovalLog** sheet.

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

Bill and meter photos go to the Drive folder **Trip Tracker Bills** and stay private.
Share that folder with whoever approves expenses.

## What the employee does
1. Tap START TRIP before 9:30 AM. Enter the vehicle meter reading and take a photo
   (bus / auto users tap "No reading").
2. In the evening tap END TRIP and enter the end reading and photo. If the trip ended automatically,
   the app asks for the end reading when it is opened.
3. Open **Report & Expense** > today's date.
4. The first time, enter the Emp Code. Name, designation, HQ, ASM and RSM come from the Master.
5. Just tap: travel mode (remembered for next time), Meeting, Night travel, Working with
   (Alone / ASM / RSM). Add bills with a photo if any. Tap **Submit for approval**. All amounts come from the policy.
6. The **calendar** shows every date: HQ / EX-HQ / OS / Leave, km, and the expense amount
   (green = approved, amber = waiting, red = rejected, grey km = expense not filled).

## How km are counted
- **With meter readings**: the expense uses meter km (end minus start). The report also shows GPS km.
  If they differ by more than 20% (and 3 km), the report shows ⚠ and the manager can check the meter photos.
- **Without meter readings**: GPS km are used. Where GPS was off for a while, the server adds the road
  distance from Google (not a straight line).
- If any trip of the day has no reading, GPS km are used for that day.
- To always pay by GPS, set `KM_SOURCE = 'GPS'` in `Code.gs` and in both `Report.html` files.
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
| Leave | No trip started by 9:30 AM |
| Late | Trip started after 9:30 AM: Leave changes to Late |
| Holidays | No Leave on Sundays and on dates in the **Holidays** sheet |
| Expense lock | After Final Submit or Approved it can't be changed in the app. If Rejected, it can be corrected and saved again |

An employee can change the working status by hand, but the report then says "Changed by hand".

To change the time or the weekly off: top of `Attendance.kt`. To change 20 km: `HQ_LIMIT_KM` / `OS_AWAY_KM`
in `Code.gs`, `Report.html` and `app/src/main/assets/report.html`.

Keep **Battery > Unrestricted** and **Autostart** ON on the phone, otherwise the 9:30 notification can come late.
Leave is still marked as soon as the app is opened.

## Two bugs in the old Expense Report page (fix them in that page's code)
**1. Approve / Reject disappears.** After approving a Final Submitted entry, it shows "Final Submit" again when the page is reopened.
In `getReportData` replace:
```js
var finalApproval = (submitStatus === 'Final Submit') ? 'Final Submit' : approvalStatus;
```
with:
```js
var finalApproval = approvalStatus || submitStatus;
```
**2. Text gets cut when editing.** Text that starts with a number, like the remark "2 days parking", becomes just `2`.
In `updateEntry` replace:
```js
var num = parseFloat(val);
```
with:
```js
var num = /^\s*-?\d+(\.\d+)?\s*$/.test(String(val)) ? parseFloat(val) : NaN;
```
