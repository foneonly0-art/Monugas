import path from 'node:path';
import { DEFAULT_DB_PATH } from '../server/db/database.ts';
import { runPhase3ConfigurationMigration } from '../server/db/phase3SeedAndMigration.ts';

function parseArg(prefix: string): string | undefined {
  const match = process.argv.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
}

const rawMode = (parseArg('--mode=') || 'dry-run') as 'dry-run' | 'apply' | 'rollback';
if (!['dry-run', 'apply', 'rollback'].includes(rawMode)) {
  console.error(`Unsupported mode "${rawMode}". Use --mode=dry-run | --mode=apply | --mode=rollback.`);
  process.exit(1);
}

const dbPath = path.resolve(parseArg('--db=') || process.env.BQQU_DB_PATH || DEFAULT_DB_PATH);
const result = runPhase3ConfigurationMigration(dbPath, rawMode);
console.log(JSON.stringify({ dbPath, ...result }, null, 2));
