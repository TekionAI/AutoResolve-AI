// Sends email through Brevo's HTTP API (not SMTP).
// Render's free tier blocks outbound SMTP ports, so nodemailer would
// fail once deployed; HTTPS works everywhere. Needs Node 18+ (built-in fetch).
//
// .env:
//   BREVO_API_KEY=xkeysib-...        (Brevo → SMTP & API → API Keys)
//   EMAIL_FROM=you@gmail.com         (must be a verified sender in Brevo)
//   EMAIL_FROM_NAME=AutoResolve AI
//   FRONTEND_URL=http://localhost:5173
//
// With no BREVO_API_KEY set, nothing is sent: the email (and its link)
// is printed in the backend terminal instead, so local testing still works.

const BREVO_URL = "https://api.brevo.com/v3/smtp/email";

const escapeHtml = (value) =>
  String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const sendEmail = async ({ to, name, subject, html, text }) => {
  if (!process.env.BREVO_API_KEY) {
    console.log("\n[email] BREVO_API_KEY not set, email not sent.");
    console.log(`[email] To: ${to}`);
    console.log(`[email] Subject: ${subject}`);
    console.log(`[email] ${text}\n`);
    return { sent: false, skipped: true };
  }

  const response = await fetch(BREVO_URL, {
    method: "POST",
    headers: {
      "api-key": process.env.BREVO_API_KEY,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      sender: {
        name: process.env.EMAIL_FROM_NAME || "AutoResolve AI",
        email: process.env.EMAIL_FROM,
      },
      to: [{ email: to, name: name || to }],
      subject,
      htmlContent: html,
      textContent: text,
    }),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Brevo send failed (${response.status}): ${detail}`);
  }

  const result = await response.json().catch(() => ({}));
  console.log(`[email] Brevo accepted email to ${to} (messageId ${result.messageId || "?"})`);

  return { sent: true, messageId: result.messageId };
};

const sendVerificationEmail = async ({ email, name, token }) => {
  const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:5173")
    .replace(/\/$/, "");
  const link = `${frontendUrl}/verify-email?token=${token}`;
  const safeName = escapeHtml(name);

  const html = `
  <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#111827">
    <h2 style="margin:0 0 4px">AutoResolve<span style="color:#00A99D">AI</span></h2>
    <p style="margin:0 0 24px;color:#6b7280;font-size:12px;letter-spacing:2px">SERVICE INTELLIGENCE</p>
    <p>Hi ${safeName},</p>
    <p>Please confirm this is your email address to finish creating your account.</p>
    <p style="margin:28px 0">
      <a href="${link}" style="background:#00A99D;color:#071A19;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:bold">Verify email</a>
    </p>
    <p style="color:#6b7280;font-size:13px">This link expires in 24 hours. After you verify, your service manager will approve your account.</p>
    <p style="color:#6b7280;font-size:13px">If the button doesn't work, open this link:<br><a href="${link}" style="color:#00A99D;word-break:break-all">${link}</a></p>
    <p style="color:#9ca3af;font-size:12px;margin-top:28px">Didn't sign up? You can ignore this email.</p>
  </div>`;

  const text =
    `Hi ${name},\n\nVerify your email for AutoResolve AI: ${link}\n\n` +
    `This link expires in 24 hours. Didn't sign up? Ignore this email.`;

  return sendEmail({
    to: email,
    name,
    subject: "Verify your email – AutoResolve AI",
    html,
    text,
  });
};

module.exports = { sendEmail, sendVerificationEmail };