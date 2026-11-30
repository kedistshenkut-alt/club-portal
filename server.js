// server.js — the main file. Run it with:  npm start
// It sets up the web server and all the pages ("routes").

require('dotenv').config({ quiet: true }); // loads settings from the .env file (if there is one)

const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { pool, setupDatabase, getEvents, getEvent, HOLDS_SEAT, PENDING_HOURS } = require('./db');
const { sendConfirmationEmail } = require('./email');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('view engine', 'ejs');           // our HTML pages are .ejs files in /views
app.set('trust proxy', 1);               // needed on Render so https links work
app.use(express.static('public'));       // serves style.css
app.use(express.urlencoded({ extended: false })); // reads form data into req.body

// Sessions remember who is logged in. We store them in the database
// so logins survive when the server restarts.
app.use(session({
  store: new PgSession({ pool, createTableIfMissing: true }),
  secret: process.env.SESSION_SECRET || 'change-me-in-production',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 7 * 24 * 60 * 60 * 1000, sameSite: 'lax' }, // 7 days
}));

// Things every page can use.
app.use((req, res, next) => {
  res.locals.club = req.session.club || null;     // the logged-in club leader
  res.locals.flash = req.session.flash || null;   // one-time message ("Event created!")
  delete req.session.flash;
  res.locals.fmtDate = (d) => new Date(d).toLocaleString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  next();
});

// Shows a simple message page (used for errors, confirmations, etc.)
function showResult(res, { status = 200, icon, title, message, link, linkText, demoLink }) {
  res.status(status).render('result', { icon, title, message, link, linkText, demoLink });
}

// The website address, used to build the link inside the email.
function baseUrl(req) {
  return process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || `${req.protocol}://${req.get('host')}`;
}

// Simple email check: something@something.something
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Wraps async routes so a crash shows an error page instead of freezing.
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

/* ================================================================
   STUDENT PAGES
   ================================================================ */

// Home page: list of upcoming events.
app.get('/', wrap(async (req, res) => {
  const events = await getEvents({ upcomingOnly: true });
  res.render('index', { events });
}));

// One event + the sign-up form.
app.get('/events/:id', wrap(async (req, res) => {
  const event = await getEvent(req.params.id);
  if (!event) return showResult(res, { status: 404, icon: '🔍', title: 'Event not found',
    message: 'This event may have been removed.', link: '/', linkText: 'See all events' });
  res.render('event', { event, errors: [], form: {} });
}));

// Student submits the sign-up form.
app.post('/events/:id/register', wrap(async (req, res) => {
  const event = await getEvent(req.params.id);
  if (!event) return res.redirect('/');

  // 1) Clean up and check what they typed.
  const form = {
    student_name: (req.body.student_name || '').trim(),
    email: (req.body.email || '').trim().toLowerCase(),
    grade: (req.body.grade || '').trim(),
  };
  const errors = [];
  if (form.student_name.length < 2) errors.push('Please enter your full name.');
  if (form.student_name.length > 100) errors.push('Name is too long.');
  if (!EMAIL_RE.test(form.email)) errors.push('Please enter a valid email address.');
  if (new Date(event.starts_at) < new Date()) errors.push('This event has already happened.');
  if (errors.length) return res.status(400).render('event', { event, errors, form });

  // 2) Save it inside a "transaction". Locking the event row means two students
  //    clicking at the exact same moment can't both grab the last seat.
  const db = await pool.connect();
  let token, outcome;
  try {
    await db.query('BEGIN');
    await db.query('SELECT id FROM events WHERE id = $1 FOR UPDATE', [event.id]);

    // Did this email already sign up?
    const { rows: [existing] } = await db.query(
      `SELECT r.*, ${HOLDS_SEAT} AS still_valid FROM registrations r
        WHERE r.event_id = $1 AND r.email = $2`, [event.id, form.email]);

    if (existing && existing.status === 'confirmed') {
      outcome = 'already';
    } else if (existing && existing.still_valid) {
      outcome = 'resend';               // pending and not expired: just send the link again
      token = existing.token;
    } else {
      if (existing) {                   // old expired attempt: remove it and start fresh
        await db.query('DELETE FROM registrations WHERE id = $1', [existing.id]);
      }
      const { rows: [{ taken }] } = await db.query(
        `SELECT COUNT(*)::int AS taken FROM registrations r WHERE r.event_id = $1 AND ${HOLDS_SEAT}`,
        [event.id]);

      if (taken >= event.seat_limit) {
        outcome = 'full';
      } else {
        token = crypto.randomBytes(24).toString('hex'); // long random secret
        await db.query(
          `INSERT INTO registrations (event_id, student_name, email, grade, token)
           VALUES ($1, $2, $3, $4, $5)`,
          [event.id, form.student_name, form.email, form.grade, token]);
        outcome = 'new';
        console.log(`📝 NEW SIGN-UP: ${form.student_name} for "${event.title}" (${taken + 1}/${event.seat_limit} seats)`);
      }
    }
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }

  // 3) Show the right screen.
  if (outcome === 'full') console.log(`🚫 FULL: ${form.student_name} tried "${event.title}" but no seats left`);

  if (outcome === 'already') return showResult(res, { icon: '✅', title: "You're already in!",
    message: `${form.email} is already confirmed for ${event.title}.`, link: '/', linkText: 'Back to events' });

  if (outcome === 'full') return showResult(res, { status: 409, icon: '😕', title: 'Sorry, this event is full',
    message: `All ${event.seat_limit} seats for ${event.title} are taken.`, link: '/', linkText: 'See other events' });

  const link = `${baseUrl(req)}/confirm/${token}`;
  const { sent } = await sendConfirmationEmail({ to: form.email, name: form.student_name, event, link });

  showResult(res, {
    icon: '📬',
    title: 'Check your email!',
    message: `We sent a confirmation link to ${form.email}. Click it within ${PENDING_HOURS} hours to lock in your seat.` +
      (outcome === 'resend' ? ' (You had already started signing up, so we sent the link again.)' : ''),
    link: '/', linkText: 'Back to events',
    demoLink: sent ? null : link,   // demo mode: show the link right on the page
  });
}));

// The link from the email lands here.
app.get('/confirm/:token', wrap(async (req, res) => {
  const { rows: [reg] } = await pool.query(
    `SELECT r.*, e.title, e.id AS event_id, ${HOLDS_SEAT} AS still_valid
       FROM registrations r JOIN events e ON e.id = r.event_id
      WHERE r.token = $1`, [req.params.token]);

  if (!reg) return showResult(res, { status: 404, icon: '❌', title: 'Invalid link',
    message: "This confirmation link doesn't exist. Check you copied the whole link from the email.",
    link: '/', linkText: 'Back to events' });

  if (reg.status === 'confirmed') return showResult(res, { icon: '✅', title: 'Already confirmed',
    message: `Your seat for ${reg.title} was already confirmed. See you there!`, link: '/', linkText: 'Back to events' });

  if (!reg.still_valid) {
    await pool.query('DELETE FROM registrations WHERE id = $1', [reg.id]); // free the seat
    return showResult(res, { status: 410, icon: '⏰', title: 'This link has expired',
      message: `Links only last ${PENDING_HOURS} hours, so your seat was released. You can sign up again if seats are left.`,
      link: `/events/${reg.event_id}`, linkText: 'Sign up again' });
  }

  await pool.query(`UPDATE registrations SET status = 'confirmed', confirmed_at = now() WHERE id = $1`, [reg.id]);
  console.log(`✅ CONFIRMED: ${reg.student_name} for "${reg.title}"`);
  showResult(res, { icon: '🎉', title: "You're confirmed!",
    message: `${reg.student_name}, your seat for ${reg.title} is locked in.`, link: '/', linkText: 'See more events' });
}));

/* ================================================================
   CLUB LEADER (ADMIN) PAGES
   ================================================================ */

// Put this in front of any page that needs a logged-in leader.
function requireLogin(req, res, next) {
  if (!req.session.club) return res.redirect('/admin/login');
  next();
}

app.get('/admin/login', (req, res) => res.render('admin/login', { error: null, email: '' }));

app.post('/admin/login', wrap(async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const { rows: [club] } = await pool.query('SELECT * FROM clubs WHERE leader_email = $1', [email]);
  // bcrypt.compare checks the typed password against the saved scrambled version.
  if (!club || !(await bcrypt.compare(req.body.password || '', club.password_hash))) {
    return res.status(401).render('admin/login', { error: 'Wrong email or password.', email });
  }
  req.session.club = { id: club.id, name: club.name, email: club.leader_email };
  console.log(`🔑 LOGIN: ${club.name}`);
  res.redirect('/admin');
}));

app.post('/admin/logout', (req, res) => req.session.destroy(() => res.redirect('/')));

// Register a new club. If SIGNUP_CODE is set, you need it (so random people can't make clubs).
app.get('/admin/signup', (req, res) =>
  res.render('admin/signup', { errors: [], form: {}, needsCode: !!process.env.SIGNUP_CODE }));

app.post('/admin/signup', wrap(async (req, res) => {
  const form = {
    name: (req.body.name || '').trim(),
    email: (req.body.email || '').trim().toLowerCase(),
  };
  const password = req.body.password || '';
  const errors = [];
  if (form.name.length < 2) errors.push('Club name is too short.');
  if (!EMAIL_RE.test(form.email)) errors.push('Please enter a valid email.');
  if (password.length < 8) errors.push('Password must be at least 8 characters.');
  if (password !== req.body.password2) errors.push("Passwords don't match.");
  if (process.env.SIGNUP_CODE && req.body.code !== process.env.SIGNUP_CODE) errors.push('Wrong school signup code.');

  if (!errors.length) {
    const { rowCount } = await pool.query('SELECT 1 FROM clubs WHERE leader_email = $1', [form.email]);
    if (rowCount) errors.push('An account with that email already exists.');
  }
  if (errors.length) return res.status(400).render('admin/signup', { errors, form, needsCode: !!process.env.SIGNUP_CODE });

  const hash = await bcrypt.hash(password, 10);
  const { rows: [club] } = await pool.query(
    'INSERT INTO clubs (name, leader_email, password_hash) VALUES ($1, $2, $3) RETURNING *',
    [form.name, form.email, hash]);
  req.session.club = { id: club.id, name: club.name, email: club.leader_email };
  req.session.flash = `Welcome, ${club.name}! Create your first event below.`;
  res.redirect('/admin');
}));

// Dashboard: all this club's events with seat counts.
app.get('/admin', requireLogin, wrap(async (req, res) => {
  const events = await getEvents({ clubId: req.session.club.id });
  const totals = {
    events: events.length,
    confirmed: events.reduce((s, e) => s + e.confirmed_count, 0),
    pending: events.reduce((s, e) => s + e.pending_count, 0),
    full: events.filter((e) => e.seats_taken >= e.seat_limit).length,
  };
  res.render('admin/dashboard', { events, totals });
}));

// Loads an event and makes sure it belongs to the logged-in club.
async function getOwnEvent(req) {
  const event = await getEvent(req.params.id);
  return event && event.club_id === req.session.club.id ? event : null;
}

function readEventForm(body) {
  const form = {
    title: (body.title || '').trim(),
    description: (body.description || '').trim(),
    location: (body.location || '').trim(),
    starts_at: body.starts_at || '',
    seat_limit: body.seat_limit || '',
  };
  const errors = [];
  if (form.title.length < 3) errors.push('Title must be at least 3 characters.');
  if (isNaN(new Date(form.starts_at))) errors.push('Please pick a date and time.');
  const seats = Number(form.seat_limit);
  if (!Number.isInteger(seats) || seats < 1 || seats > 10000) errors.push('Seat limit must be a whole number from 1 to 10000.');
  return { form, errors };
}

// "2026-12-05T15:00" format that the date picker understands.
function toInputDate(d) {
  const x = new Date(d);
  x.setMinutes(x.getMinutes() - x.getTimezoneOffset());
  return x.toISOString().slice(0, 16);
}

app.get('/admin/events/new', requireLogin, (req, res) =>
  res.render('admin/event-form', { form: { seat_limit: 30 }, errors: [], editing: null }));

app.post('/admin/events', requireLogin, wrap(async (req, res) => {
  const { form, errors } = readEventForm(req.body);
  if (errors.length) return res.status(400).render('admin/event-form', { form, errors, editing: null });
  const { rows: [ev] } = await pool.query(
    `INSERT INTO events (club_id, title, description, location, starts_at, seat_limit)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [req.session.club.id, form.title, form.description, form.location, new Date(form.starts_at), Number(form.seat_limit)]);
  console.log(`📅 NEW EVENT: "${form.title}" with ${form.seat_limit} seats`);
  req.session.flash = 'Event created! Share the link with students.';
  res.redirect(`/admin/events/${ev.id}`);
}));

app.get('/admin/events/:id/edit', requireLogin, wrap(async (req, res) => {
  const event = await getOwnEvent(req);
  if (!event) return res.redirect('/admin');
  res.render('admin/event-form', { form: { ...event, starts_at: toInputDate(event.starts_at) }, errors: [], editing: event });
}));

app.post('/admin/events/:id/edit', requireLogin, wrap(async (req, res) => {
  const event = await getOwnEvent(req);
  if (!event) return res.redirect('/admin');
  const { form, errors } = readEventForm(req.body);
  if (!errors.length && Number(form.seat_limit) < event.confirmed_count) {
    errors.push(`${event.confirmed_count} students are already confirmed, so the seat limit can't go below that.`);
  }
  if (errors.length) return res.status(400).render('admin/event-form', { form, errors, editing: event });
  await pool.query(
    `UPDATE events SET title=$1, description=$2, location=$3, starts_at=$4, seat_limit=$5 WHERE id=$6`,
    [form.title, form.description, form.location, new Date(form.starts_at), Number(form.seat_limit), event.id]);
  req.session.flash = 'Event updated.';
  res.redirect(`/admin/events/${event.id}`);
}));

app.post('/admin/events/:id/delete', requireLogin, wrap(async (req, res) => {
  const event = await getOwnEvent(req);
  if (event) await pool.query('DELETE FROM events WHERE id = $1', [event.id]);
  req.session.flash = 'Event deleted.';
  res.redirect('/admin');
}));

// One event's registration list.
app.get('/admin/events/:id', requireLogin, wrap(async (req, res) => {
  const event = await getOwnEvent(req);
  if (!event) return res.redirect('/admin');
  const { rows: registrations } = await pool.query(
    `SELECT r.*, ${HOLDS_SEAT} AS still_valid FROM registrations r
      WHERE r.event_id = $1 ORDER BY r.status, r.created_at`, [event.id]);
  res.render('admin/event', { event, registrations, publicLink: `${baseUrl(req)}/events/${event.id}` });
}));

// Remove one student from an event (frees their seat).
app.post('/admin/registrations/:id/delete', requireLogin, wrap(async (req, res) => {
  const { rows: [r] } = await pool.query(
    `DELETE FROM registrations r USING events e
      WHERE r.id = $1 AND e.id = r.event_id AND e.club_id = $2 RETURNING r.event_id`,
    [req.params.id, req.session.club.id]);
  req.session.flash = 'Registration removed.';
  res.redirect(r ? `/admin/events/${r.event_id}` : '/admin');
}));

// Download the registration list as a CSV file (opens in Excel / Google Sheets).
app.get('/admin/events/:id/export.csv', requireLogin, wrap(async (req, res) => {
  const event = await getOwnEvent(req);
  if (!event) return res.redirect('/admin');
  const onlyConfirmed = req.query.status === 'confirmed';
  const { rows } = await pool.query(
    `SELECT student_name, email, grade, status, created_at, confirmed_at FROM registrations
      WHERE event_id = $1 AND ($2::bool = false OR status = 'confirmed')
      ORDER BY status, created_at`, [event.id, onlyConfirmed]);

  // CSV rule: wrap every value in quotes, and double any quotes inside it.
  // Also: a value starting with = + - @ could run as a formula in Excel, so we add a ' in front.
  const cell = (v) => {
    let s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const lines = [
    ['Name', 'Email', 'Grade', 'Status', 'Registered At', 'Confirmed At'].map(cell).join(','),
    ...rows.map((r) => [r.student_name, r.email, r.grade, r.status, r.created_at, r.confirmed_at].map(cell).join(',')),
  ];
  const filename = event.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '-registrations.csv';
  console.log(`⬇️  CSV DOWNLOAD: "${event.title}" (${rows.length} rows)`);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send('﻿' + lines.join('\r\n')); // ﻿ helps Excel read accents/emoji correctly
}));

/* ================================================================
   ERRORS + START
   ================================================================ */

app.use((req, res) => showResult(res, { status: 404, icon: '🤷', title: 'Page not found',
  message: "That page doesn't exist.", link: '/', linkText: 'Go home' }));

app.use((err, req, res, next) => {
  console.error(err);
  showResult(res, { status: 500, icon: '💥', title: 'Something went wrong',
    message: 'Please try again in a moment.', link: '/', linkText: 'Go home' });
});

// Start up: connect to the database (try a few times in case it's waking up), then start the server.
async function start() {
  if (!process.env.DATABASE_URL) {
    console.error('❌ DATABASE_URL is missing. Add it in Render (Environment tab) or in your .env file.');
    process.exit(1);
  }
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      await setupDatabase();
      console.log('✅ Connected to the database');
      break;
    } catch (err) {
      console.error(`⚠️  Database attempt ${attempt} failed: ${err.message}`);
      if (attempt === 5) {
        console.error('❌ Could not connect. Double-check DATABASE_URL (copy it again from Neon).');
        process.exit(1);
      }
      await new Promise((r) => setTimeout(r, 3000)); // wait 3 seconds, then try again
    }
  }
  app.listen(PORT, () => console.log(`✅ Club portal running at http://localhost:${PORT}`));
}
start();
