import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { INITDB_FLAGS } from '../test/embedded-db.js';

// Local development only. The password below protects nothing but this machine's throwaway database.
const databaseDir = resolve('.pgdata');
const isNew = !existsSync(databaseDir);
const server = new EmbeddedPostgres({
  databaseDir,
  port: 5434,
  user: 'postgres',
  password: 'postgres',
  persistent: true,
  // UTF-8 like the real servers; only a new .pgdata is created with it (delete .pgdata to start again).
  initdbFlags: INITDB_FLAGS,
  onLog: () => undefined,
});

if (isNew) {
  await server.initialise();
}
await server.start();
if (isNew) {
  await server.createDatabase('misk');
}
console.log('Development database ready on port 5434. Press Ctrl+C to stop.');

async function shutdown() {
  await server.stop();
  process.exit(0);
}
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
