#!/usr/bin/env node
/**
 * Runs a command with a repository-root env file loaded into the environment,
 * so the Prisma CLI and the seed, verify and admin scripts can see the Neon
 * credentials.
 *
 * Usage:
 *   node scripts/with-env.mjs prisma migrate deploy
 *   node scripts/with-env.mjs --env .env.test prisma migrate deploy
 *   node scripts/with-env.mjs --revoke tsx prisma/grant-super-admin.ts
 *
 * Flags must come before the command. They are consumed here, not passed on:
 *   --env <file>  load this env file (relative to the repository root) instead
 *                 of the .env.local default. The test scripts use it to point
 *                 at the isolated Neon test branch, so a test run can never
 *                 pick up development credentials by accident.
 *   --revoke      sets SERANDESK_ADMIN_REVOKE=1, so one admin script can both
 *                 grant and revoke.
 *
 * Deliberately has no dependencies. An earlier version used `dotenv-cli`, but
 * the `dotenv` package also installs a binary called `dotenv` with different
 * flags, so whichever package won the node_modules/.bin slot decided whether
 * the scripts worked. Node's own env-file loader removes that ambiguity.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// apps/api/scripts/with-env.mjs -> repository root is three levels up.
// Resolved from this file, not the working directory, so it holds wherever it runs.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

let envOverride;
const command = [];
const incoming = process.argv.slice(2);

for (let i = 0; i < incoming.length; i += 1) {
  const arg = incoming[i];

  // Once the command has started, everything else belongs to it: a flag after
  // the command name is the command's own.
  if (command.length === 0 && arg === '--revoke') {
    process.env.SERANDESK_ADMIN_REVOKE = '1';
  } else if (command.length === 0 && arg === '--env') {
    envOverride = incoming[i + 1];
    i += 1;
  } else {
    command.push(arg);
  }
}

if (command.length === 0) {
  console.error(
    'with-env: no command given. Example: node scripts/with-env.mjs prisma migrate deploy',
  );
  process.exit(2);
}

if (envOverride === undefined && incoming.includes('--env')) {
  console.error('with-env: --env needs a file name, e.g. --env .env.test');
  process.exit(2);
}

// .env.local is what `neon env pull` writes; .env is accepted as a fallback.
const candidates = (envOverride ? [envOverride] : ['.env.local', '.env']).map((name) =>
  resolve(repoRoot, name),
);
const envFile = candidates.find((file) => existsSync(file));

if (!envFile) {
  console.error(
    `with-env: none of these env files exist:\n  ${candidates.join('\n  ')}\n` +
      'Run "neon env pull" in the project root to write the database credentials.',
  );
  process.exit(1);
}

if (typeof process.loadEnvFile !== 'function') {
  console.error(`with-env: Node ${process.version} is too old. Node 20.12 or newer is required.`);
  process.exit(1);
}

process.loadEnvFile(envFile);

// shell: true so npm's node_modules/.bin entries (prisma, tsx, vitest) resolve on PATH.
const child = spawn(command[0], command.slice(1), { stdio: 'inherit', shell: true });
child.on('exit', (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
child.on('error', (error) => {
  console.error(`with-env: could not run "${command.join(' ')}": ${error.message}`);
  process.exit(1);
});
