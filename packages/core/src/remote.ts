import type { Isolation } from './context.ts';
import { AdrienError } from './errors.ts';

/** The variables git reads that stay: where its programs are and which certificates it trusts, never whom it acts as. */
const KEPT = /^GIT_(SSL_CAINFO|SSL_CAPATH|EXEC_PATH)$/i;
const DROPPED = /^(GIT_|SSH_)/i;

/** GitHub takes an installation token as the password of this user. */
const basic = (token: string) => `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;

/**
 * Refuses a log named any other way than a plain `https` URL: `file` reads the server's disk, `ssh` uses its keys, and a
 * user name, password or query (`?access_token=`) in the URL would be written into the clone. The URL is not repeated, as it may hold one.
 */
export function assertIsolatedUrl(url: string, rules: Isolation): void {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  const plain = parsed?.protocol === 'https:' && !/[?#]/.test(url) && !parsed.username && !parsed.password;
  if (plain || (rules.allowLocalLogs && parsed?.protocol === 'file:')) return;
  throw new AdrienError(
    'CONFIG_INVALID',
    'An organisation names its logs by an https URL without user name, password or query.',
  );
}

async function tokenFor(url: string, rules: Isolation): Promise<string | null> {
  try {
    return (await rules.token?.(url)) ?? null;
  } catch {
    // The provider's own words can name the app's key or other organisations.
    throw new AdrienError('CONFIG_INVALID', 'Could not get a credential for this repository.');
  }
}

/**
 * The environment of a git call that reaches `url` for one organisation (ADR-0042): none of the server's git settings,
 * stored credentials or keys, and the organisation's own short-lived token for that repository only. The token is in
 * the environment alone, so it is neither on a command line nor written into the clone.
 */
export async function isolatedEnv(url: string | null, rules: Isolation): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!DROPPED.test(name) || KEPT.test(name)) env[name] = value;
  }
  Object.assign(env, {
    // Where git looks for a global config, a .netrc and stored credentials.
    HOME: rules.home,
    USERPROFILE: rules.home,
    XDG_CONFIG_HOME: rules.home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    // Without ssh the server's own keys can never be used.
    GIT_ALLOW_PROTOCOL: rules.allowLocalLogs ? 'https:file' : 'https',
  });
  // A redirection could lead the call, and what it carries, somewhere the organisation never named.
  const config: Array<[string, string]> = [['http.followRedirects', 'false']];
  if (url?.startsWith('https://')) {
    const token = await tokenFor(url, rules);
    const { origin, pathname } = new URL(url);
    if (token) config.push([`http.${origin}${pathname}.extraHeader`, basic(token)]);
  }
  env.GIT_CONFIG_COUNT = String(config.length);
  config.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
}
