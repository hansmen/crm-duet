// Creates .env from .env.example if .env does not exist yet. Never overwrites an existing .env.
// Cross-platform replacement for `cp -n .env.example .env` / `if not exist .env copy ...`.
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const target = join(root, '.env');
const source = join(root, '.env.example');

if (existsSync(target)) {
  console.log('.env already exists, leaving it unchanged');
} else {
  copyFileSync(source, target);
  console.log('Created .env from .env.example');
}
