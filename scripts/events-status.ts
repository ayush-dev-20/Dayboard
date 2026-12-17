export {};

try {
  process.loadEnvFile(".env.local");
} catch {
  // No .env.local: rely on the real environment.
}
// Loaded after the env file, so the app's settings validate against it.
const { eventStatus } = await import("@/modules/events/status");

// `pnpm events:status`: the state of the domain event log and its consumers (V3 feature 07 §7). Counts and ages only.
const report = await eventStatus();
console.log(`events in the log: ${report.events}`);
console.log(`not yet dispatched: ${report.undispatched} (oldest ${report.dispatchLagSeconds}s)`);
if (report.consumers.length === 0) console.log("no deliveries yet");
for (const c of report.consumers) {
  console.log(
    `${c.consumer}: pending ${c.pending}, running ${c.running}, failed ${c.failed}, done ${c.done}, ` +
      `skipped ${c.skipped}, dead ${c.dead}, oldest waiting ${c.oldestWaitingSeconds}s`,
  );
}
process.exit(0);
