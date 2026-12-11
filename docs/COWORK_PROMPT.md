# Prompt to give to Cowork

Copy the whole text below and give it to Cowork in one go. Wherever a login or payment confirmation is needed, it will ask you.

---

You will set up and publish my personal/family budget app "Aile Bütçem" on Firebase. The code is ready, in the GitHub repo **AhmetYuksel5/Mybudget**, on branch **claude/festive-fermi-mq17yq** (if there's a merged PR, use `main`). Do the steps below in order and in one pass. At the end, give me a report on each step (done / failed + reason). Don't put any password, API key or card details into a file or a message. Wherever a login or payment confirmation is needed, stop and ask me.

## A. Create the Firebase project
1. Go to https://console.firebase.google.com and sign in with my Google account.
2. "Create project" → project name: **aile-butcem** (if it's taken, add a suffix like `aile-butcem-ay`). **Note the project ID**; you'll use it in every later step.
3. Google Analytics: you can turn it off (not needed).

## B. Register the web app
4. Project overview → add a web app with the "</>" icon. Name: **Aile Bütçem Web**. Check "Also set up Firebase Hosting" and pick this project.
5. Copy the `firebaseConfig` values shown on screen (apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId) into a note. These are not secret, but don't put them in the repo yet (step H).

## C. Authentication (login methods)
6. Build → **Authentication** → Get started.
7. Sign-in method tab:
   - Enable **Email/Password** (only the first toggle; leave email link off).
   - Enable **Google**. Pick my email as the "Project support email". Public-facing name: **Aile Bütçem**.
8. Settings → **Authorized domains**: check that `<project-id>.web.app` and `<project-id>.firebaseapp.com` are listed (add them if not). `localhost` should also be there.
9. Templates → set the email template language (password reset, verification) to **Turkish**.

## D. Firestore database
10. Build → **Firestore Database** → Create database.
11. Edition: **Standard**. Location: **eur3 (Europe multi-region)** or **europe-west3 (Frankfurt)**. ⚠ The location can't be changed later.
12. Start mode: pick **Production mode** (the real rules will be loaded from the repo in step G).

## E. Billing and budget alert (important)
13. In the bottom left, upgrade the plan to **Blaze (pay as you go)**. Ask me before linking the payment method. (The free quotas still apply on Blaze; you only pay above them. It's needed for AI receipt scanning and to grow later.)
14. In Google Cloud Console (https://console.cloud.google.com/billing) → the billing account → **Budgets & alerts** → Create budget:
    - Name: `Aile Bütçem aylık`, scope: just this project
    - Amount: **10 USD / month** (or a TRY equivalent)
    - Alert thresholds: 50%, 90%, 100% → send them to my email.

## F. AI (receipt and statement reading)
15. In Firebase Console → Build → **AI Logic** → Get started.
16. Pick the **Gemini Developer API** provider (enable the API if it asks).
17. Optional but recommended: Build → **App Check** → register the web app with **reCAPTCHA Enterprise**. Do NOT turn on "Enforce" yet; just set it up and leave it in monitoring mode (if enforced, the app stops working before the code supports it).

## G. Upload the code and publish
18. On a computer (or terminal) with Node.js 20+:
    ```bash
    git clone https://github.com/AhmetYuksel5/Mybudget.git
    cd Mybudget
    git checkout claude/festive-fermi-mq17yq   # if it's merged into main, skip this line
    npm install
    cp .firebaserc.example .firebaserc
    ```
19. Open `.firebaserc` and replace `FIREBASE_PROJE_ID_BURAYA` with the real project ID.
20. `npx firebase login` → log in with my Google account in the browser.
21. `npm run deploy` → this command uploads the hosting (website) and the Firestore security rules. When you see "Deploy complete!", note the **Hosting URL** (`https://<project-id>.web.app`).
22. In Firebase Console → Firestore → **Rules** tab, check that the rules mention `users/{uid}` and end with "allow read, write: if false" (meaning the rules were loaded from the repo).

## H. Config file (for the mobile app later)
23. Write the values you noted in step 5 into the `public/js/firebase-config.js` file (empty "" fields). Leave `AI_MODEL` as is.
24. `npm run deploy` again.
25. Commit the change: `git add public/js/firebase-config.js && git commit -m "Firebase ayarları eklendi" && git push`.

## I. Testing
26. Open the hosting address in a phone and a computer browser:
    - Can you sign in with **"Google ile devam et"**?
    - Log out → create a separate account with **Kayıt ol** (email + password), then sign in with it.
    - On the second account, check that **the first account's records are NOT visible** (send me a screenshot).
27. On the first account:
    - Settings → enter the dollar rate, set an **Opening balance** (the amount and the 1st of this month) and save.
    - Add an expense with +. Also add an income, check "Her ay tekrarla" and save it as **Maaş** (salary).
    - **Döküm** (ledger) tab: is the running balance on the right being calculated? Is the salary showing up in the coming months?
    - İşlemler tab → **Ekstre yükle**: upload a bank's Excel/CSV statement (if I have one; I'll give you the file); check that it previews correctly and imports.
    - **Fiş tara**: test with a receipt photo (it needs the AI Logic from step F).
28. On an Android phone, open the address in Chrome → menu → **Add to Home screen**. On an iPhone, Safari → Share → **Add to Home Screen**. Check that it opens like an app.

## J. Optional: Play Store package
29. Go to https://www.pwabuilder.com, enter the hosting address → "Package for stores" → **Android** → generate the package with the default settings (package name e.g. `com.ahmetyuksel.butcem`). Download the `.aab` file and the signing key file, and **put the key file somewhere safe that isn't the repo** (if it's lost, the app can't be updated). Ask me before uploading to the Play Console ($25 one-time developer fee).
30. Upload the `assetlinks.json` file that PWABuilder gives you to the repo as `public/.well-known/assetlinks.json`. Since `firebase.json` currently ignores hidden files (`**/.*`), remove that line from the `ignore` list, then run `npm run deploy` again (otherwise the address bar shows up in the app).

## Report
At the end, give me in a short list: the project ID, the hosting address, which steps are done, anything that failed and why, and the amount set for the budget alert.
