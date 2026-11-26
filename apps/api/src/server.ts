import { createApp } from './app.js';

const port = Number(process.env['PORT'] ?? 4000);

const app = createApp({ trustProxy: true });

const server = app.listen(port, () => {
  console.warn(`[api] listening on http://127.0.0.1:${port}`);
});

/** Drain in-flight requests before exiting so deploys do not drop traffic. */
function shutdown(signal: string): void {
  console.warn(`[api] ${signal} received, shutting down`);
  server.close((error) => {
    if (error) {
      console.error('[api] shutdown failed', error);
      process.exit(1);
    }
    process.exit(0);
  });
}

process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  shutdown('SIGINT');
});
