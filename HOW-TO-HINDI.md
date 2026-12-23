# Wellcon Expense — Android App (Google Timeline jaisa)

Background me location capture karti hai — screen band ho ya app minimize ho, phir bhi.
Start/End time, poora rasta map par, total km, **kahan kahan ruke aur kitni der** — sab milta hai.

> **Setup for Day Status, Report, Expense and Approval: see `SETUP-GUIDE.md` (English).**

## Naya kya hai (is version me)
1. **Timer bug theek** — END dabane ke baad timer ruk jata hai.
2. **Ek jagah ruke to km nahi badhega** — GPS ki hilne-dulne wali galti filter hoti hai.
3. **Ruke hue jagah ka time** — 500 meter ke andar 10 minute ya zyada rahe to wo "Stop" ban jata hai.
   Trip ke dauran upar peeli line me dikhta hai "Aap yahan 25 min se ruke hain".
   Purani trip par tap karein → map par har Stop ka marker + list: kab pahunche, kab nikle,
   kitni der ruke, aur jagah ka naam.
4. **Auto END** — jahan se trip start ki thi, wahan (100 m ke andar) wapas aate hi trip apne aap
   khatam ho jati hai. (START ke kam se kam 1 ghante baad.)
5. **Auto UPDATE** — ab code badlo aur GitHub par daalo, sabke phone me app khud "Naya update aaya
   hai" bolegi. Uninstall/dobara install nahi karna padega, purani trips bhi safe rahengi.
6. Phone ne app band kar di to adhoori trip wapas chalu ho jati hai.

> Settings badalni ho (500 m, 10 min wagairah) to `TripStore.kt` ke upar wale numbers badlein.

---

## Setup (sirf EK BAAR karna hai)

### Step 1 — Repo PUBLIC rakhein
Auto-update ke liye phone ko GitHub se naya APK lena hota hai, isliye repo **Public** hona chahiye.
(Repo > Settings > General > neeche "Change visibility" > Public.)
Aapki signing key public NAHI hogi — wo Secrets me chhupi rehti hai.

### Step 2 — Do Secrets daalein
`SIGNING-SECRETS.txt` file kholein (ye alag se di gayi hai, repo me upload NA karein).
GitHub repo > **Settings > Secrets and variables > Actions > New repository secret**:
- Name `KEYSTORE_PASSWORD` → file me likha password
- Name `KEYSTORE_BASE64` → file me likhi lambi line (poori)

`SIGNING-SECRETS.txt` aur `triptracker-release.jks` ka backup Google Drive me rakh lein.
**Ye key kho gayi to auto-update kaam nahi karega.**

### Step 3 — Code upload karein
Is folder (`TripTracker`) ke andar ki saari files upload karein (`.github`, `app`, `build.gradle`,
`settings.gradle`, `gradle.properties` …) > **Commit changes**.
**Actions** tab me "Build APK" chalega (~5 min). Hara tick aane ke baad repo ke right side
**Releases** me `TripTracker.apk` milega.

### Step 4 — AAKHRI BAAR reinstall (sirf is ek baar)
Purani app ek alag (har baar badalne wali) key se bani thi, isliye:
1. Phone se purani Trip Tracker **uninstall** karein.
2. Releases se `TripTracker.apk` download karke install karein.
3. App me update ke time "Allow from this source" maange to ON kar dein.

Iske baad **kabhi uninstall nahi karna**.

---

## Aage se update kaise karein
1. GitHub par code badlein / nayi files upload karke **Commit** karein.
2. Actions apne aap naya version banakar Release me daal dega (v2, v3, v4 …).
3. Jiske bhi phone me app hai, wo jab app kholega → "Naya update aaya hai → **Update**".
   Download hokar install ho jayega. (Android ke security rule ki wajah se kuch phones
   par ek baar "Update/Install" tap karna pad sakta hai — bina Play Store ke poori tarah
   chupchaap update Android allow nahi karta. Uninstall kabhi nahi karna padega.)
4. Neeche right me "v5 • Update check" par tap karke haath se bhi check kar sakte hain.
5. Trip chal rahi ho tab update nahi poocha jata, taaki tracking na ruke.

---

## App kaise use karein
1. App kholte hi **location** aur **notification** permission → Allow.
2. **"Background location allow karein"** → **"Allow all the time"**.
3. **▶ START TRIP**. Ab phone jeb me rakh sakte hain.
4. Manzil par **■ END TRIP** dabayein — ya start point par wapas aate hi trip khud END ho jayegi.
5. Purani trip par tap → rasta, Start/End, aur har Stop ka marker (marker par tap = time).

### Zaroori setting (warna Android app ko so-ne ke baad band kar deta hai)
**Settings > Apps > Wellcon Expense > Battery > Unrestricted**.
(Xiaomi/Oppo/Vivo/Samsung me "Autostart" bhi on kar dein.)

---

## Technical
- Kotlin, minSdk 24, targetSdk 34, Foreground Service + FusedLocationProvider
- Map: osmdroid (OpenStreetMap)
- Stop detection: 500 m radius, 10 min minimum; stop ke dauran distance freeze + drift rollback
- Update: GitHub Releases API → PackageInstaller session (Android 12+ par USER_ACTION_NOT_REQUIRED)
- versionCode = GitHub run number; release APK ek fixed keystore se sign (Secrets se)
