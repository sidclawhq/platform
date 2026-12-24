import 'dotenv/config';
import { loadConfig } from './config.js';
import { buildApp, findFatalConfigError } from './app.js';
import { JobRunner } from './jobs/runner.js';
import { JOBS } from './jobs/schedule.js';

// Entry point for long-running hosting (Docker, Railway). Vercel uses vercel.ts.
const config = loadConfig();

const fatal = findFatalConfigError(config);
if (fatal) {
  console.error(`FATAL: ${fatal}`);
  process.exit(1);
}

const app = await buildApp(config);

try {
  await app.listen({ port: config.port, host: config.host });
  app.log.info(`API server running on http://${config.host}:${config.port}`);
  app.log.info(`Swagger docs at http://${config.host}:${config.port}/docs`);

  // Start background jobs (not in test mode)
  if (config.environment !== 'test') {
    const jobRunner = new JobRunner();
    for (const job of JOBS) jobRunner.register(job);
    jobRunner.start();

    // Graceful shutdown — drain requests and stop jobs before exit
    const gracefulShutdown = async (signal: string) => {
      app.log.info(`Received ${signal}, shutting down gracefully...`);
      await jobRunner.stop();
      await app.close();
      process.exit(0);
    };
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  }
} catch (err) {
  app.log.error('API startup failed');
  process.exit(1);
}
