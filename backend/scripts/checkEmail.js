// Email setup check for Brevo.
// Run from the backend folder:   node scripts/checkEmail.js you@gmail.com
// Prints no secrets: only the first and last few characters of the key.

const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const API = "https://api.brevo.com/v3";
const to = process.argv[2];

const ok = (msg) => console.log(`  ✅ ${msg}`);
const bad = (msg) => console.log(`  ❌ ${msg}`);
const info = (msg) => console.log(`  ℹ️  ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, route, body) {
  const res = await fetch(API + route, {
    method,
    headers: {
      "api-key": process.env.BREVO_API_KEY,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, ok: res.ok, data };
}

(async () => {
  console.log("\n1. Settings in backend/.env");
  const key = process.env.BREVO_API_KEY || "";
  const from = (process.env.EMAIL_FROM || "").trim();

  if (!to || !to.includes("@")) {
    bad("Give the address to send the test to: node scripts/checkEmail.js you@gmail.com");
    return;
  }
  if (!key) { bad("BREVO_API_KEY is missing."); return; }

  info(`Key: ${key.slice(0, 8)}…${key.slice(-6)} (${key.length} characters)`);
  if (key !== key.trim()) bad("The key has a space or line break at the start or end. Remove it.");
  if (/^["']|["']$/.test(key)) bad("The key is wrapped in quotes. Remove the quotes.");
  if (key.startsWith("xsmtpsib-")) {
    bad("This is an SMTP key, not an API key. Use a key from the 'API keys & MCP' tab (starts with xkeysib-).");
    return;
  }
  if (!key.startsWith("xkeysib-")) bad("API keys normally start with xkeysib-. Check you copied the whole key.");
  else ok("Key looks like a Brevo API key.");

  if (!from) bad("EMAIL_FROM is missing.");
  else ok(`Sender in .env: ${from}`);
  info(`Sending test to: ${to}`);

  console.log("\n2. Is the key accepted? (account check)");
  const account = await call("GET", "/account");
  if (account.status === 401) {
    const msg = JSON.stringify(account.data);
    if (/key not found/i.test(msg)) {
      bad("Brevo doesn't know this key. It's mistyped, cut off, deleted, or from another Brevo account. Generate a new one and paste it whole.");
      return;
    }
    if (/ip/i.test(msg)) {
      bad(`Brevo blocked your IP address: ${msg}. Turn off IP blocking, or add your IP under Settings → Security → Authorized IPs.`);
      return;
    }
    info(`Key exists but can't read account details (fine for a restricted key): ${msg}`);
  } else if (account.ok) {
    ok(`Key works. Account: ${account.data.email || "?"} (${account.data.companyName || "no company name"})`);
  } else {
    info(`Account check answered ${account.status}: ${JSON.stringify(account.data)}`);
  }

  console.log("\n3. Is the sender verified?");
  const senders = await call("GET", "/senders");
  if (senders.ok && Array.isArray(senders.data.senders)) {
    const list = senders.data.senders;
    list.forEach((s) => info(`Sender: ${s.email} – ${s.active ? "active" : "NOT active"}`));
    const match = list.find((s) => s.email.toLowerCase() === from.toLowerCase());
    if (!match) bad(`${from} is not a sender in this Brevo account. Add it under Settings → Senders, domains, IPs, or change EMAIL_FROM to one listed above.`);
    else if (!match.active) bad(`${from} is added but not verified. Open Brevo's confirmation email and verify it.`);
    else ok(`${from} is a verified sender.`);
  } else {
    info(`Can't list senders with this key (status ${senders.status}). Check it by hand in Settings → Senders, domains, IPs.`);
  }

  console.log("\n4. Send a test email");
  const send = await call("POST", "/smtp/email", {
    sender: { name: process.env.EMAIL_FROM_NAME || "AutoResolve AI", email: from },
    to: [{ email: to }],
    subject: "AutoResolve AI – Brevo test",
    htmlContent: "<p>If you can read this, email sending works.</p>",
    textContent: "If you can read this, email sending works.",
  });
  if (!send.ok) {
    bad(`Brevo refused the email (${send.status}): ${JSON.stringify(send.data)}`);
    if (send.status === 401) info("If it says 'permission' or 'scope': edit the key and add the transactional email sending scope.");
    if (/activat|not been validated|suspend/i.test(JSON.stringify(send.data)))
      info("Your Brevo account isn't cleared for sending yet: finish phone verification / account activation in Brevo.");
    return;
  }
  ok(`Brevo accepted it. messageId: ${send.data.messageId}`);

  console.log("\n5. What happened to it? (waiting 15 seconds)");
  await sleep(15000);
  const events = await call(
    "GET",
    `/smtp/statistics/events?email=${encodeURIComponent(to)}&limit=10&sort=desc`
  );
  if (!events.ok) {
    info(`Can't read delivery logs with this key (status ${events.status}). Check Brevo → Transactional → Logs for ${to}.`);
    return;
  }
  const mine = (events.data.events || []).filter((e) => e.messageId === send.data.messageId);
  if (mine.length === 0) {
    info("No events yet. Wait a minute, then check Brevo → Transactional → Logs.");
  }
  mine.forEach((e) =>
    info(`${e.date}: ${e.event}${e.reason ? ` – ${e.reason}` : ""}`)
  );
  const names = mine.map((e) => e.event);
  if (names.includes("delivered")) ok("Delivered to Gmail. Look in Spam and Promotions, and search Gmail for 'AutoResolve'.");
  if (names.some((n) => /bounce|blocked|invalid|error/i.test(n)))
    bad("Gmail or Brevo rejected it; the reason is above. A @gmail.com sender sent through Brevo is often rejected by Gmail. Use a sender on a domain you own, or test with a non-Gmail inbox.");
  if (names.includes("deferred")) info("Deferred: Gmail is delaying it. It may still arrive in a few minutes.");
})().catch((error) => {
  bad(`Script error: ${error.message}`);
  if (/fetch is not defined/i.test(error.message)) info("Your Node is older than 18. Run node -v and update Node.");
});