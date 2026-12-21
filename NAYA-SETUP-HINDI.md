# Report, 9:30 Leave, Meter KM aur Expense: setup

Ye kaam admin ko ek baar karna hai. Isi order me karein: pehle Google Sheet, phir GitHub.

## 1. Google Sheet (Trip Tracker wali)
1. Pehle apne abhi wale Apps Script ki ek copy kahin save kar lein.
2. Extensions > Apps Script kholein. `google-apps-script/Code.gs` ka poora code purane ki jagah paste karein.
3. Wahin **+ > HTML** se nayi file banayein, naam **Report** rakhein, aur `google-apps-script/Report.html` ka poora code paste karein.
4. Upar function me **setup** chunkar **Run** karein aur permission Allow karein (Drive ki permission bill photo ke liye hai).
   Is Google account ke paas "EXPENSES DETAILS" wali sheet ka edit access hona chahiye.
5. **Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy**. URL wahi rehta hai.
   "New deployment" na karein, usse URL badal jata hai.

## 2. DA bharein (zaroori)
**Rates** sheet me `DA HQ`, `DA EX-HQ`, `DA OS` bharein. Jis status me DA nahi milta wahan `0` likhein.
Khali chhodne par us status ka expense save nahi hoga. Per km rate purane Expense Report page wale hi bhare hain.

## 3. App update
1. Zip ki saari files GitHub repo me upload karke Commit karein (`.github` folder bhi).
2. Actions me hara tick aane par sabke phone me "Update available" aa jayega.
3. Pehle ek phone par check karein, phir sabko update karne dein.

## 4. Manager ko report dikhana
Web app ka URL browser me kholein aur app wale email + PIN se login karein.
- **Employees** sheet me kisi ke `Report Access` me `ALL` likhein: use sabki report dikhegi.
- Ya employee ki row me `Manager Email` likhein: us manager ko sirf apni team dikhegi.
- Baaki logon ko sirf apni report dikhti hai.
- Manager ko pehle app se email + PIN banana hoga.

Bill photos Drive ke folder **Trip Tracker Bills** me jaati hain aur private rehti hain.
Jo approve karta hai use ye folder share karein.

## Employee ko kya karna hai
1. Subah 9:30 se pehle START TRIP. Gaadi ke meter ki reading likhein, photo lein (Bus/auto wale "Reading nahi hai" dabayein).
2. Sham ko END TRIP par end reading aur photo. Trip apne aap khatam hui ho to app kholte hi end reading poochhi jayegi.
3. phir **Report & Expense** > aaj ki date.
4. Pehli baar Emp Code daalein. Naam, designation aur HQ khud aa jate hain.
5. Travel mode chunein (agli baar yaad rehta hai), bill ho to jodein, **Save expense**.

## KM kaise ginta hai
- **Meter reading di ho**: expense me meter ka km lagta hai (end - start). Report me GPS km bhi saath dikhta hai.
  Dono me 20% (aur 3 km) se zyada farak ho to report me ⚠ aata hai, manager meter ki photo dekh sakta hai.
- **Meter reading nahi di**: GPS km lagta hai. Jahan beech me GPS band raha, wahan server Google se
  sadak ki doori lekar jod deta hai (seedhi line nahi).
- Din ki kisi ek trip me reading na ho to us din GPS km lagta hai.
- Hamesha GPS se dena ho to `Code.gs` aur dono `Report.html` me `KM_SOURCE = 'GPS'` karein.
- Sheet ke "Route Map" link par Google khud ka rasta banata hai, isliye uska km aapke asli raste se alag hota hai.
  Asli rasta app me "See route on map" par dikhta hai.

## Rules
| Baat | Rule |
|---|---|
| HQ | Din ka total km 20 ya kam |
| EX-HQ | Din ka total km 20 se zyada |
| OS | Din ki aakhri trip HQ se 20 km se zyada door khatam hui (seedhi doori) |
| HQ ki jagah | Jahan se sabse zyada trips start hoti hain. Employees sheet me `HQ Lat` / `HQ Lng` se badal sakte hain |
| Leave | 9:30 tak trip start nahi hui |
| Late | 9:30 ke baad trip start ki, to Leave hat kar Late ho jata hai |
| Chhutti | Sunday aur **Holidays** sheet ki dates par Leave nahi lagta |
| Expense lock | Final Submit ya Approved ke baad app se nahi badalta. Rejected ho to theek karke dobara save hota hai |

Employee status khud badal sakta hai, par report me likha aata hai "Changed by hand".

Time ya Sunday badalna ho: `Attendance.kt` ke upar. 20 km badalna ho: `Code.gs`, `Report.html` aur
`app/src/main/assets/report.html`, teeno me `HQ_LIMIT_KM` / `OS_AWAY_KM`.

Phone me **Battery > Unrestricted** aur **Autostart** ON rakhein, warna 9:30 ka notification der se aa sakta hai.
Tab bhi app khulte hi Leave lag jata hai.

## Purane Expense Report page ki 2 galtiyan (us page ke Code me theek karein)
**1. Approve / Reject gayab ho jata hai.** Final Submit ke baad approve karein to page dobara kholne par phir "Final Submit" dikhta hai.
`getReportData` me:
```js
var finalApproval = (submitStatus === 'Final Submit') ? 'Final Submit' : approvalStatus;
```
ki jagah:
```js
var finalApproval = approvalStatus || submitStatus;
```
**2. Edit karne par text kat jata hai.** Number se shuru hone wala text, jaise remark "2 din ka parking", sirf `2` reh jata hai.
`updateEntry` me:
```js
var num = parseFloat(val);
```
ki jagah:
```js
var num = /^\s*-?\d+(\.\d+)?\s*$/.test(String(val)) ? parseFloat(val) : NaN;
```
