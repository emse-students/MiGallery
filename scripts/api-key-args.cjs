/**
 * The command line of `create-api-key.cjs`, as a pure function so a test can read it.
 *
 *   bun scripts/create-api-key.cjs [label] [scopes] [--label X] [--scopes a,b] [--expires-days N|never]
 *
 * The two positional words keep working (label, then comma-separated scopes). A key holding the
 * `admin` scope expires in 1 day unless told otherwise: an admin key is a loaded gun, and one
 * made by hand for a single operation has no reason to outlive it. Any other key never expires
 * unless a number of days is given (the admin page defaults those to a year).
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const ADMIN_DEFAULT_DAYS = 1;
const MAX_DAYS = 3650;

/**
 * @param {string[]} argv
 * @param {number} [now]
 * @returns {{ label: string, scopes: string | null, expiresAt: number | null, days: number | null }}
 */
function parseKeyArgs(argv, now = Date.now()) {
  /** @type {string[]} */
  const positional = [];
  /** @type {Record<string, string | undefined>} */
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const [name, inline] = arg.slice(2).split('=', 2);
      flags[name] = inline !== undefined ? inline : argv[++i];
    } else {
      positional.push(arg);
    }
  }
  for (const name of Object.keys(flags)) {
    if (!['label', 'scopes', 'expires-days'].includes(name)) {
      throw new Error(`Unknown option --${name}`);
    }
    if (flags[name] === undefined) {
      throw new Error(`Option --${name} needs a value`);
    }
  }
  const label = flags.label ?? positional[0] ?? 'generated-by-script';
  const scopesArg = flags.scopes ?? positional[1] ?? null;
  const scopes = scopesArg
    ? scopesArg
        .split(',')
        .map((/** @type {string} */ s) => s.trim())
        .filter(Boolean)
        .join(',')
    : null;
  const isAdmin = (scopes ?? '').split(',').includes('admin');

  let days;
  const raw = flags['expires-days'];
  if (raw === undefined) {
    days = isAdmin ? ADMIN_DEFAULT_DAYS : null;
  } else if (raw === 'never') {
    days = null;
  } else {
    days = Number(raw);
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
      throw new Error(`--expires-days is a whole number from 1 to ${MAX_DAYS}, or "never"`);
    }
  }
  return {
    label,
    scopes: scopes || null,
    days,
    expiresAt: days === null ? null : now + days * DAY_MS,
  };
}

module.exports = { parseKeyArgs, ADMIN_DEFAULT_DAYS };
