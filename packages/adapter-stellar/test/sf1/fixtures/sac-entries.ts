import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The SAC spec pinned by #103 (24 entries), as base64 ScSpecEntry XDR. */
export const base64Entries: string[] = JSON.parse(
  readFileSync(join(__dirname, 'spec.SAC-970befc.base64.json'), 'utf8')
).entries;
