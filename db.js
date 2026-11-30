// db.js — everything about talking to the PostgreSQL database lives here.
const { Pool } = require('pg');

// DATABASE_URL looks like: postgres://user:password@host:5432/dbname
// On Neon it ends with ?sslmode=require, and the pg library handles that for us.
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 15000, // give a sleeping Neon database time to wake up
});

// Neon closes idle connections when it goes to sleep. Without this line,
// that would crash the whole server. With it, we just log it and carry on.
pool.on('error', (err) => console.log('Database connection closed (this is normal):', err.message));

// Creates the tables the first time the app starts.
// "IF NOT EXISTS" means it's safe to run every time.
async function setupDatabase() {
  await pool.query(`
    -- One row per club. The leader logs in with this email + password.
    CREATE TABLE IF NOT EXISTS clubs (
      id            SERIAL PRIMARY KEY,
      name          TEXT NOT NULL,
      leader_email  TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,          -- we NEVER store the real password
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    -- One row per event. Each event belongs to a club.
    CREATE TABLE IF NOT EXISTS events (
      id          SERIAL PRIMARY KEY,
      club_id     INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
      title       TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      location    TEXT NOT NULL DEFAULT '',
      starts_at   TIMESTAMPTZ NOT NULL,
      seat_limit  INTEGER NOT NULL CHECK (seat_limit > 0),
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    -- One row per student sign-up.
    -- status is 'pending' until the student clicks the link in their email.
    CREATE TABLE IF NOT EXISTS registrations (
      id           SERIAL PRIMARY KEY,
      event_id     INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      student_name TEXT NOT NULL,
      email        TEXT NOT NULL,
      grade        TEXT NOT NULL DEFAULT '',
      status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed')),
      token        TEXT NOT NULL UNIQUE,     -- the secret code in the email link
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      confirmed_at TIMESTAMPTZ,
      UNIQUE (event_id, email)              -- same email can't sign up twice for one event
    );
  `);
}

// How long a student has to click the confirmation link before their seat is released.
const PENDING_HOURS = 24;

// SQL snippet: "is this registration holding a seat right now?"
// Confirmed ones always do. Pending ones only do until they expire.
const HOLDS_SEAT = `(r.status = 'confirmed' OR r.created_at > now() - interval '${PENDING_HOURS} hours')`;

// Get events together with how many seats are taken.
async function getEvents({ clubId = null, upcomingOnly = false } = {}) {
  const { rows } = await pool.query(
    `SELECT e.*, c.name AS club_name,
            COUNT(r.id) FILTER (WHERE r.status = 'confirmed')::int AS confirmed_count,
            COUNT(r.id) FILTER (WHERE r.status = 'pending' AND ${HOLDS_SEAT})::int AS pending_count,
            COUNT(r.id) FILTER (WHERE ${HOLDS_SEAT})::int AS seats_taken
       FROM events e
       JOIN clubs c ON c.id = e.club_id
       LEFT JOIN registrations r ON r.event_id = e.id
      WHERE ($1::int IS NULL OR e.club_id = $1)
        AND ($2::bool = false OR e.starts_at > now())
      GROUP BY e.id, c.name
      ORDER BY e.starts_at`,
    [clubId, upcomingOnly]
  );
  return rows;
}

async function getEvent(id) {
  const rows = await getEvents();
  return rows.find((e) => e.id === Number(id)) || null;
}

module.exports = { pool, setupDatabase, getEvents, getEvent, HOLDS_SEAT, PENDING_HOURS };
