import app from './app';
import { config, validateConfig } from './config/unifiedConfig';
import { connectWithRetry, disconnectWithTimeout } from './database/prisma';
import { services } from './services/serviceContainer';

// Validate configuration
validateConfig();

const PORT = config.server.port;

async function startServer(): Promise<void> {
  // Bind the port before touching the database, and never let a failed
  // connection stop the process.
  //
  // This used to `await connectWithRetry()` first and exit(1) on failure. When
  // the database was unreachable, app.listen was therefore never called, so
  // Render's router had no upstream and held incoming connections open: the
  // service returned *zero bytes* rather than an error. That silence is what
  // made the 2026-10-26 outage take over a month to notice.
  //
  // Listening regardless means /api/health always answers and reports
  // "database":"disconnected", which the uptime workflow alerts on. The pg
  // pool opens connections on demand, so the app recovers by itself once the
  // database comes back -- no restart needed.
  const server = app.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`Server running on port ${PORT}`);
    // eslint-disable-next-line no-console
    console.log(`Environment: ${config.server.nodeEnv}`);
    // eslint-disable-next-line no-console
    console.log(`Health check: http://localhost:${PORT}/api/health`);
  });

  // Establish the connection in the background so a slow or unreachable
  // database delays nothing. Failure is reported, not fatal.
  // connectWithRetry already reports the final failure to Sentry, so this only
  // needs to keep the rejection from going unhandled and leave a line in the
  // Render logs.
  void connectWithRetry().catch((error: unknown) => {
    console.error(
      'Database unreachable at startup - serving in degraded mode; /api/health will report it:',
      error instanceof Error ? error.message : error
    );
  });

  // Graceful shutdown with timeout
  const shutdown = async (signal: string) => {
    // eslint-disable-next-line no-console
    console.log(`${signal} received, shutting down gracefully`);

    // Stop accepting new connections
    server.close(() => {
      // eslint-disable-next-line no-console
      console.log('HTTP server closed');
    });

    // Dispose services (engine pool, etc.)
    // eslint-disable-next-line no-console
    console.log('Disposing services...');
    await services.dispose();
    // eslint-disable-next-line no-console
    console.log('Services disposed');

    // Disconnect from database with timeout
    await disconnectWithTimeout(5000);

    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});
