import type { Isolation } from './context.ts';

/** The variables git reads that stay: where its programs are and which certificates it trusts, never whom it acts as. */
const KEPT = /^GIT_(SSL_|EXEC_PATH$)/i;
const DROPPED = /^(GIT_|SSH_)/i;

/** GitHub takes an installation token as the password of this user. */
const basic = (token: string) => `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;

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
    GIT_ALLOW_PROTOCOL: 'https:file',
  });
  if (!url?.startsWith('https://') || !rules.token) return env;
  const token = await rules.token(url);
  if (!token) return env;
  const { origin, pathname } = new URL(url);
  return {
    ...env,
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: `http.${origin}${pathname}.extraHeader`,
    GIT_CONFIG_VALUE_0: basic(token),
    GIT_CONFIG_KEY_1: 'http.followRedirects',
    GIT_CONFIG_VALUE_1: 'false',
  };
}
