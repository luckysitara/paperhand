import { config } from './config.js';
import { JupiterClient } from './jupiter/client.js';
import { createPgDb } from './lib/db.js';
import { migrate } from './migrate.js';
import { refreshHeldMarkets, rollover, settle, snapshot, syncForecastRounds } from './workers/jobs.js';

const db = createPgDb(config.databaseUrl);
const jup = new JupiterClient();
await migrate(db);

const log = (job: string, msg: string) => console.log(JSON.stringify({ t: new Date().toISOString(), job, msg }));

/** Runs a job on an interval, never overlapping with itself, logging failures without dying. */
function every(name: string, ms: number, fn: () => Promise<unknown>) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await fn();
      if (r) log(name, `ok ${String(r)}`);
    } catch (e) {
      log(name, `error ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      running = false;
    }
  };
  void tick();
  return setInterval(tick, ms);
}

const timers = [
  every('rounds', 10_000, () => syncForecastRounds(db, jup)),
  every('held-markets', 10_000, () => refreshHeldMarkets(db, jup)),
  every('settle', 30_000, () => settle(db)),
  every('snapshot', 5 * 60_000, () => snapshot(db)),
  every('rollover', 60_000, () => rollover(db)),
];

const stop = async () => {
  timers.forEach(clearInterval);
  await db.close();
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
log('worker', 'started');
