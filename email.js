// email.js — sends the confirmation email.
//
// We use Brevo (free: 300 emails/day) through its web API.
// Why not normal email (SMTP)? Many free hosts block SMTP, but a web API always works.
//
// No BREVO_API_KEY set? Then we're in "demo mode": the link is printed in the
// terminal AND shown on screen, so the app still works without any email setup.

async function sendConfirmationEmail({ to, name, event, link }) {
  const apiKey = process.env.BREVO_API_KEY;
  const from = process.env.EMAIL_FROM; // must be an address you verified in Brevo

  if (!apiKey || !from) {
    console.log(`\n📧 [DEMO MODE] Confirmation link for ${to}:\n   ${link}\n`);
    return { sent: false };
  }

  const when = new Date(event.starts_at).toLocaleString('en-US', {
    dateStyle: 'full', timeStyle: 'short',
  });

  const html = `
    <div style="font-family:sans-serif;max-width:480px">
      <h2>Hi ${escapeHtml(name)}!</h2>
      <p>You asked to sign up for <b>${escapeHtml(event.title)}</b>
         (${escapeHtml(event.club_name)}) on ${when}.</p>
      <p>Click the button to confirm your seat. The link expires in 24 hours.</p>
      <p><a href="${link}" style="background:#4f46e5;color:#fff;padding:12px 20px;
         border-radius:8px;text-decoration:none;display:inline-block">Confirm my seat</a></p>
      <p style="color:#666;font-size:13px">Didn't sign up? Just ignore this email.</p>
    </div>`;

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({
      sender: { name: 'Club Events', email: from },
      to: [{ email: to, name }],
      subject: `Confirm your seat: ${event.title}`,
      htmlContent: html,
    }),
  });

  if (!res.ok) {
    console.error('Email failed:', res.status, await res.text());
    console.log(`   Link for ${to}: ${link}`);
    return { sent: false };
  }
  return { sent: true };
}

// Stops people from putting HTML/scripts into their name.
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { sendConfirmationEmail };
