import { buildApp } from './app.js';
import { config } from './config.js';
import { JupiterClient } from './jupiter/client.js';
import { createPgDb } from './lib/db.js';
import { migrate } from './migrate.js';
import { startPriceFeed } from './services/pricefeed.js';
import { RpcSimulator } from './services/txguard.js';

if (process.env.NODE_ENV === 'production' && config.sessionSecret.startsWith('dev-only')) {
  throw new Error('Set SESSION_SECRET in production.');
}

startPriceFeed();

const db = createPgDb(config.databaseUrl);
await migrate(db);
const app = buildApp({
  db,
  jup: new JupiterClient(),
  // Simulation is how we catch a malicious or broken upstream transaction. Only turn it off for local dev.
  sim: process.env.TX_SIMULATION === 'off' ? null : new RpcSimulator(),
});
await app.listen({ port: config.port, host: '0.0.0.0' });
