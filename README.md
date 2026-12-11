# My Budget

A personal and family budget app. It's a web app (PWA) that runs on Firebase. It can be installed from the browser to the home screen on Android and iOS, and later packaged for the stores.

## Features

- **Login:** with a Google account or with email + password (sign-up, password reset)
- **Everyone sees only their own data.** Users can't see each other's data (enforced by security rules and tested)
- **Summary:** monthly income, expenses, remaining balance; expenses by category and by person
- **📒 Movement ledger (like an Excel sheet):** day | description | expense ₺ | income ₺ | income $ | expense $ | **running balance**
  - Past (actual) and future (planned) movements in a single table
  - **Recurring income/expenses** (salary, rent, installments) are added automatically every month
  - "Today" line, **tightest day** (the lowest balance and its date) and end-of-period balance
  - Click a planned row → "Save as completed" / "Skip this month" / "Delete recurrence"
- **Multi-currency:** TRY, USD, EUR, GBP; you can enter the rates yourself or "Fetch current rates"
- **Statement upload:** Excel/CSV bank file (read on the phone, the columns are detected automatically) or **PDF/photo statement (read by AI)**. Categories are guessed from the merchant name, and records already entered are flagged as duplicates
- **Receipt scanning:** take a photo of a receipt → the store, date, items and total are read and saved
- **📈 Analysis tab:** spending by category (change vs. the previous period), 12-month trend, top merchants, automatic **subscription detection**
- **Spending recognition from statements:** uses learned rules first → then AI → then keywords. **Whatever you correct once, the app remembers** (`merchantRules`)
- **Item-level receipts:** each item is classified with a product group (dairy, meat, cleaning…), a standard product name and a brand. If a receipt matches a statement line, its items are attached to that line (no double counting)
- **Price tracking and "Daha ucuza aldığın yer var" (where you bought it cheaper):** compares the unit prices of the same product across different receipts/stores
- **🤖 Savings strategy:** sends only a summary of the period to the AI (no raw records) and gets back concrete recommendations with estimated monthly savings
- Monthly budget limit per category (warns when it's exceeded)
- Family members (tag who spent it), CSV export, works offline, dark mode

## Architecture: "Will everyone have their own database?"

Not a separate *database* for each user. Everyone gets their own **private space** inside **a single Firebase project**:

```
users/{uid}/transactions/...   ← this user's income/expenses
users/{uid}/categories/...
users/{uid}/recurring/...      ← recurring payments
```

The `firestore.rules` file guarantees that **a user can read and write only under their own `uid`**. The setup you described is exactly this:
all the reads, writes and AI usage of 1000 users are **charged to your single Google Cloud billing account**.
You pay; later you can charge users if you want (e.g. Stripe + Firebase Extensions).
Creating a separate project/database per user doesn't scale (project limits, managing deployments), so this is the industry-standard approach.

### Cost (rough)

| Service | Free quota (daily) | Note |
|---|---|---|
| Firestore reads | 50,000 | Opening the app ≈ number of records read; the offline cache reduces this |
| Firestore writes | 20,000 | |
| Storage | 1 GB | Tens of thousands of users' text data fits |
| Authentication | 50,000 monthly active users | Google + email are free |
| Hosting | 10 GB/month traffic | |
| AI (Gemini) | Free tier on the Spark plan | Pay per use on Blaze; a receipt costs a fraction of a cent |

Be sure to set a **Budget alert** in Google Cloud (e.g. $10/month).

## Setup

Setup in short:

```bash
npm install
cp .firebaserc.example .firebaserc   # write your project ID in it
npx firebase login
npm run deploy                        # hosting + firestore rules
```

After the deploy, the app runs at `https://<project-id>.web.app`.
On Firebase Hosting the `public/js/firebase-config.js` file can stay empty (the settings are read automatically).

### Local development / tests

```bash
npm run serve   # http://localhost:5000 — uses the Auth + Firestore emulators, no real Firebase needed
npm test        # security rule tests (requires Java)
```

## Turning it into an Android / iOS app

1. **Now:** open the `.web.app` address, then *Android Chrome → Add to home screen* or *iOS Safari → Share → Add to Home Screen*. It works like an app.
2. **Play Store:** at [PWABuilder](https://www.pwabuilder.com), enter the site address → generate an Android (TWA) package → upload it to the Play Console.
3. **App Store / native:** package it with Capacitor. Google login inside the native app needs the `@capacitor-firebase/authentication` plugin and `firebase-config.js` must be filled in.

## Roadmap

- [ ] **Price comparison ("did we get ripped off?"):** compare the receipt items with marketfiyati.org.tr. That site has no public API, and browsers don't let you query it directly (CORS). So a Cloud Function proxy is needed. The receipt items are already being stored, so a comparison screen can be added on top of this data.
- [ ] Shared family account (more than one user writing into the same budget, with an invite)
- [ ] App Check (reCAPTCHA Enterprise): blocks abuse of the API from outside
- [ ] Paid plans
