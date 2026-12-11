import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Instantané des fichiers d'auth : { files, session (JSON), hash, hasCreds }. Ne lève pas si le dossier manque.
export function authSnapshot(dir) {
  if (!existsSync(dir)) return { files: {}, session: '{}', hash: '', hasCreds: false };
  const files = Object.fromEntries(readdirSync(dir).sort().map((n) => [n, readFileSync(join(dir, n), 'utf8')]));
  const session = JSON.stringify(files);
  return { files, session, hash: createHash('sha256').update(session).digest('hex'), hasCreds: 'creds.json' in files };
}
