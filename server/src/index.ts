import path from 'node:path';
import { createDatabase } from './db/database.js';

try {
  process.loadEnvFile?.();
} catch {
  // .env file is optional
}
import { seedDatabase } from './db/seed.js';
import { createApp } from './app.js';
import { stepSimulationTick } from './domain/simulation.js';
import { runAutopilotTick } from './domain/autopilot.js';
import { runTelemetryRetention, sweepTimedOutDeviceCommands } from './domain/hardware.js';
import type { UnitRow } from './types.js';

const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 3001);
const DB_PATH = process.env.DB_PATH || path.resolve(process.cwd(), 'data', 'compostiq.db');

const db = createDatabase(DB_PATH);
seedDatabase(db);

const app = createApp(db, { serveClient: true });

// Background simulation loop (respects per-unit sim_paused and per-slot real_device override)
const simTimer = setInterval(() => {
  try {
    const units = db.prepare('SELECT id FROM units').all() as Array<Pick<UnitRow, 'id'>>;
    for (const u of units) {
      stepSimulationTick(db, u.id);
    }
  } catch (err) {
    console.error('[sim loop error]', err);
  }
}, 3000);

const autopilotTimer = setInterval(() => {
  try {
    sweepTimedOutDeviceCommands(db);
    runAutopilotTick(db);
  } catch (err) {
    console.error('[autopilot loop error]', err);
  }
}, 15000);

const retentionTimer = setInterval(() => {
  try {
    runTelemetryRetention(db);
  } catch (err) {
    console.error('[telemetry retention error]', err);
  }
}, 3600 * 1000);

const server = app.listen(PORT, HOST, () => {
  console.log(`CompostIQ Virtual Twin server listening on http://${HOST}:${PORT}`);
});

function shutdown() {
  clearInterval(simTimer);
  clearInterval(autopilotTimer);
  clearInterval(retentionTimer);
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
