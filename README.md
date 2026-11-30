# 🎟️ School Club Event Registration Portal

A website where school clubs post events and students sign up.

**Students** browse events → register → get an email → click the link to confirm their seat.
**Club leaders** log in → create events with seat limits → watch seats fill up → download the list as CSV.

**Tech:** HTML/CSS (EJS templates) · Node.js + Express · PostgreSQL

---

## 🌍 Put it online for free (about 20 minutes)

You need 3 free accounts. Sign up for all of them with the same GitHub account.

### 1. GitHub: store the code
1. Make an account at **github.com**
2. Click **New repository** → name it `club-portal` → Create
3. Click **"uploading an existing file"**
4. Open the unzipped folder, select **everything inside it**, and drag it onto the page.
   `package.json` must be at the top level of the repo (not inside another folder).
   Make sure the `views` and `public` folders went up too.

### 2. Neon: the free database
1. Go to **neon.tech** → sign up → **Create project** (any name)
2. On the dashboard, click **Connect** and copy the **connection string**.
   It looks like `postgresql://user:pass@ep-xxx.neon.tech/neondb?sslmode=require`
3. Keep it somewhere — you need it in step 3. (Treat it like a password!)

### 3. Render: run the website
1. Go to **render.com** → sign up with GitHub
2. **New +** → **Web Service** → pick your `club-portal` repo
3. Settings:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance type:** Free
4. Under **Environment Variables**, add:

   | Key | Value |
   |---|---|
   | `DATABASE_URL` | the Neon string from step 2 |
   | `SESSION_SECRET` | any long random text, e.g. `purple-banana-rocket-7781-cloud` |
   | `TZ` | your time zone, e.g. `America/New_York`, `Europe/London`, `Africa/Addis_Ababa` |
   | `SIGNUP_CODE` | *(optional)* a code club leaders must type to make an account |

5. Click **Deploy**. After a few minutes you get a link like `https://club-portal-xxxx.onrender.com` 🎉

> ⏰ The free plan "sleeps" after 15 minutes of nobody visiting. The first visit after that takes ~1 minute to wake up. Open it a minute before showing anyone!

### 4. (Optional) Real emails with Brevo
Without this, the app runs in **demo mode**: the confirmation link shows up on screen instead of being emailed. That's fine for showing it off!

For real emails:
1. Sign up at **brevo.com** (free: 300 emails/day)
2. **Senders, Domains & Dedicated IPs** → **Senders** → add your email and verify it
3. **SMTP & API** → **API Keys** → generate a key
4. In Render, add two more environment variables:
   - `BREVO_API_KEY` = the key
   - `EMAIL_FROM` = the email you verified

> Tip: confirmation emails from a free account sometimes land in **spam** — check there first.

---

## 🔍 See the backend working

**Watch the server think (Render → your service → Logs):**
every action prints a line, for example:
```
📝 NEW SIGN-UP: Ana Lee for "Build a Robot" (1/30 seats)
✅ CONFIRMED: Ana Lee for "Build a Robot"
🚫 FULL: Ben tried "Build a Robot" but no seats left
⬇️  CSV DOWNLOAD: "Build a Robot" (12 rows)
```

**Look inside the database (Neon → Tables):**
open `registrations`, sign up on the site, refresh, and your new row appears.
Click the confirm link and watch `status` change from `pending` to `confirmed`.

**Ask the database questions (Neon → SQL Editor):**
```sql
SELECT * FROM registrations;
SELECT title, seat_limit FROM events;
SELECT status, COUNT(*) FROM registrations GROUP BY status;
```

**How a sign-up travels:**
```
Student's browser ──form──▶ Server (Render) ──saves──▶ Database (Neon)
                                 │
                                 └──sends link──▶ Email ──click──▶ Server marks "confirmed"
```

## 💻 Run it on your own computer (optional)

1. Install **Node.js** (LTS version) from nodejs.org
2. Get a database: either use your Neon string, or install PostgreSQL locally
3. Copy `.env.example` to a new file called `.env` and fill in `DATABASE_URL`
4. Open a terminal in this folder and run:
   ```bash
   npm install
   npm start
   ```
5. Open **http://localhost:3000**

`npm run dev` restarts the server automatically every time you save a file.

---

## 🗂️ What's in each file

| File | What it does |
|---|---|
| `server.js` | The main file: every page/route, the sign-up logic, and the CSV export |
| `db.js` | Connects to PostgreSQL and creates the 3 tables (clubs, events, registrations) |
| `email.js` | Sends the confirmation email (or prints the link in demo mode) |
| `views/` | The HTML pages. `<%= x %>` puts a value into the page |
| `views/admin/` | The club leader pages |
| `public/style.css` | All the styling. Try changing `#2b6cb0` (the blue) to another color! |

## 🧠 Interesting problems this solves

- **Two people grabbing the last seat at the same time.** The sign-up runs inside a database *transaction* that locks the event (`FOR UPDATE`), so only one of them gets it.
- **People who never confirm.** A pending sign-up holds a seat for 24 hours. After that, the seat is free again.
- **Passwords.** They're never saved directly. `bcrypt` scrambles them so even the database owner can't read them.
- **Fake confirmation links.** Each link has a random 48-character code that's practically impossible to guess.
- **CSV safety.** Names starting with `=` could act like Excel formulas, so the export adds a `'` in front.
- **Clubs can't see each other's data.** Every admin page checks that the event belongs to the logged-in club.

## 💡 Ideas to add next

- A waitlist when an event is full
- Let students cancel their own registration
- Event categories or a search bar
- Dark mode
- A nicer design (make it your own!)
- Event pictures
