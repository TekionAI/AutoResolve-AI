/**
 * Sends a signed sample Tekion ARC webhook to the backend (task #32), so the
 * demo can show "ARC opens a repair order -> AutoResolve reacts".
 *
 * The sample is an urgent XUV700 brake job at the demo store that needs more
 * brake parts than Pune Central has, so the agent prepares a sourcing plan
 * straight away. Run `npm run seed` first so the demo store and parts exist.
 *
 * Usage (from the backend folder):
 *   npm run arc:demo                                  # http://localhost:5000
 *   npm run arc:demo -- --url=https://your-backend.onrender.com
 *   npm run arc:demo -- --ro=ARC-2026-0042            # choose the RO number
 *
 * Signs with ARC_WEBHOOK_SECRET (backend/.env or environment); it must match
 * the backend's. Without one it uses the Docker/CI default.
 */
require("dotenv").config();

const { signBody } = require("../services/arcWebhookService");

const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=") ||
  fallback;

const run = async () => {
  const baseUrl = arg("url", "http://localhost:5000").replace(/\/$/, "");
  const secret =
    process.env.ARC_WEBHOOK_SECRET || "ci-arc-webhook-secret-not-for-production";
  const stamp = Date.now().toString(36).toUpperCase();
  const roNumber = arg("ro", `ARC-${stamp}`);

  const payload = {
    eventId: `evt_${stamp}`,
    eventType: "repair_order.created",
    occurredAt: new Date().toISOString(),
    dealer: { dealerCode: arg("dealer", "DEMO-PNQ-C") },
    repairOrder: {
      roNumber,
      priority: "URGENT",
      customer: { firstName: "Karan", lastName: "Malhotra", phone: "9822000201" },
      vehicle: {
        make: "Mahindra",
        model: "XUV700",
        registrationNumber: `MH12AR${stamp.slice(-4)}`,
        odometer: 48250,
      },
      jobs: [{ operationName: "Brake Service", estimatedMinutes: 120 }],
      parts: [
        { partNumber: "DEMO-BRK-PAD", quantity: 4 },
        { partNumber: "DEMO-BRK-DSC", quantity: 2 },
      ],
    },
  };

  const body = JSON.stringify(payload);
  const url = `${baseUrl}/api/webhooks/arc/repair-order`;

  console.log(`Sending ${payload.eventType} for ${roNumber} to ${url} ...`);

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-ARC-Signature": signBody(body, secret),
    },
    body,
  });
  const result = await response.json().catch(() => ({}));

  console.log(`HTTP ${response.status}: ${result.message || JSON.stringify(result)}`);
  if (!response.ok) process.exitCode = 1;
};

run().catch((error) => {
  console.error(`Could not reach the backend: ${error.message}`);
  process.exitCode = 1;
});
