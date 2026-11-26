import { createApp } from './app.js';
import { bootstrapEnv } from './config/index.js';
import { createLogger } from './lib/logger.js';

/**
 * Process entrypoint.
 *
 * Responsibilities that belong to the *process*, not the app: load and validate
 * configuration, build the dependency graphs, listen, and shut down cleanly.
 * Everything the app itself needs is injected, so `createApp` stays testable
 * without touching real infrastructure.
 */
function main(): void {
  const env = bootstrapEnv();
  const logger = createLogger({ level: env.LOG_LEVEL });

  const app = createApp({
    env: {
      nodeEnv: env.NODE_ENV,
      corsOrigins: env.CORS_ORIGINS,
      logLevel: env.LOG_LEVEL,
    },
    trustProxy: true,
    publicBaseUrl: env.API_PUBLIC_URL,
    // Docs are useful in development and in a demo deployment, but should be a
    // deliberate choice in production rather than on by default.
    enableDocs: env.NODE_ENV !== 'production' || env.DEMO_MODE,
    // Dependency probes are registered as each client lands.
    readinessChecks: {},
  });

  const server = app.listen(env.API_PORT, () => {
    logger.info({ port: env.API_PORT, nodeEnv: env.NODE_ENV }, 'api listening');
  });

  /**
   * Drains in-flight requests before exiting, so a deploy or restart does not
   * cut a response in half. A second signal exits immediately, which is what a
   * stuck shutdown needs.
   */
  let shuttingDown = false;

  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      logger.warn({ signal }, 'second signal received, exiting immediately');
      process.exit(1);
    }
    shuttingDown = true;
    logger.info({ signal }, 'shutdown started');

    // Stop accepting new connections; wait for existing ones.
    server.close((closeError) => {
      if (closeError) {
        logger.error({ err: closeError }, 'shutdown failed');
        process.exit(1);
      }
      logger.info('shutdown complete');
      process.exit(0);
    });

    // Do not wait forever on a hung keep-alive connection.
    setTimeout(() => {
      logger.warn('shutdown timed out, forcing exit');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });

  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'unhandled promise rejection');
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'uncaught exception, exiting');
    process.exit(1);
  });
}

main();
