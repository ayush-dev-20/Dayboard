export {};

try {
  process.loadEnvFile(".env.local");
} catch {
  // No .env.local: rely on the real environment.
}
// Loaded after the env file, so the app's settings validate against it.
const { retryDelivery } = await import("@/modules/events/status");

// `pnpm events:retry <event id> <consumer>`: puts a dead delivery back in the queue (V3 feature 07 §7).
const [eventId, consumer] = process.argv.slice(2);
if (!eventId || !consumer) {
  console.error("Usage: pnpm events:retry <event id> <consumer>");
  process.exit(1);
}
const queued = await retryDelivery(eventId, consumer);
console.log(queued ? "Queued again." : "No dead delivery for that event and consumer.");
process.exit(queued ? 0 : 2);
