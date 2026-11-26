/**
 * Worker process entrypoint.
 *
 * Runs BullMQ processors as separate processes from the API so long jobs do
 * not compete with request handling. Processors are registered in Phase 8.
 */
console.warn('[worker] started — no processors registered yet');

let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.warn(`[worker] ${signal} received, shutting down`);
  process.exit(0);
}

process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  shutdown('SIGINT');
});
