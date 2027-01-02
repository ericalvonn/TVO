import { createHash, randomInt } from "node:crypto";
import type pg from "pg";
import { hashPassword } from "better-auth/crypto";

export const MIN_PASSWORD = 12;
export const MAX_PASSWORD = 128;
export const TEMP_DAYS = 7;
const MAX_TRIES = 10;
const TRY_MINUTES = 15;

// No letters or numbers that look alike, so it can be typed from a phone.
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
const newTemp = () =>
  Array.from({ length: 3 }, () =>
    Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join(""),
  ).join("-");

const COMMON = /password|passw0rd|qwerty\w*|letmein|welcome|iloveyou|admin|abc|(\d)\1+|0?12345\d*/g;

/** Why a password won't do, in plain words, or null when it's fine. */
export function passwordProblem(password: string, email = ""): string | null {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (password.length > MAX_PASSWORD) return `Use ${MAX_PASSWORD} characters or fewer.`;
  const low = password.toLowerCase();
  const left = low.replace(email.toLowerCase().split("@")[0] || "\0", "").replace(COMMON, "");
  if (new Set(left.replace(/[^\p{L}\p{N}]/gu, "")).size < 5)
    return "That one is easy to guess. Try three or four words that don't go together.";
  return null;
}

// A temporary password only ever arrives in their inbox, so the address is theirs.
const PROVEN = "UPDATE users SET email_verified = true, updated_at = now() WHERE id = $1";

/** Temporary passwords, first passwords, and the limit on guesses. */
export class PasswordService {
  constructor(private readonly pool: pg.Pool) {}

  /**
   * A temporary password for someone just added. Null when they already have a
   * password of their own, which an invitation must never replace.
   */
  async issueTemp(email: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ id: string; own: boolean }>(
      `SELECT u.id, EXISTS (SELECT 1 FROM auth.accounts a WHERE a.user_id = u.id AND a.provider_id = 'credential'
                              AND a.password IS NOT NULL)
                    AND NOT EXISTS (SELECT 1 FROM auth.temp_passwords t WHERE t.user_id = u.id) AS own
       FROM users u WHERE u.email = $1 AND u.disabled_at IS NULL`,
      [email],
    );
    if (!rows[0] || rows[0].own) return null;
    const temp = newTemp();
    await this.save(rows[0].id, temp, true);
    return temp;
  }

  /** Whether this person still has to create their own password. */
  async mustCreate(userId: string): Promise<boolean> {
    const r = await this.pool.query("SELECT 1 FROM auth.temp_passwords WHERE user_id = $1", [
      userId,
    ]);
    return r.rows.length > 0;
  }

  /** Their first own password. Other places they're signed in with the temporary one are signed out. */
  async create(userId: string, sessionId: string, password: string): Promise<boolean> {
    if (!(await this.mustCreate(userId))) return false;
    await this.save(userId, password, false);
    await this.pool.query("DELETE FROM auth.sessions WHERE user_id = $1 AND id <> $2", [
      userId,
      sessionId,
    ]);
    return true;
  }

  /**
   * A new temporary password in place of whatever they had, sent by their account
   * manager. Ends every sign-in, and clears the count of wrong guesses.
   */
  async replaceWithTemp(userId: string): Promise<string> {
    const temp = newTemp();
    await this.save(userId, temp, true);
    await this.pool.query("DELETE FROM auth.sessions WHERE user_id = $1", [userId]);
    await this.clearTries(userId);
    return temp;
  }

  /** Studio admins who have no way in yet: nobody else could send them a temporary password. */
  async adminsWithout(): Promise<{ id: string; email: string; name: string }[]> {
    const { rows } = await this.pool.query<{ id: string; email: string; name: string }>(
      `SELECT u.id, u.email, u.name FROM users u
       WHERE u.platform_role = 'studio_admin' AND u.disabled_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM auth.temp_passwords t WHERE t.user_id = u.id AND t.expires_at > now())
         AND (EXISTS (SELECT 1 FROM auth.temp_passwords t WHERE t.user_id = u.id)
              OR NOT EXISTS (SELECT 1 FROM auth.accounts a WHERE a.user_id = u.id
                               AND a.provider_id = 'credential' AND a.password IS NOT NULL))`,
    );
    return rows;
  }

  /** Before each try: counts it, and takes back a temporary password that has run out. */
  async beforeTry(email: string): Promise<"ok" | "too_many"> {
    await this.pool.query(
      `UPDATE auth.accounts SET password = NULL WHERE provider_id = 'credential' AND password IS NOT NULL AND user_id IN
         (SELECT t.user_id FROM auth.temp_passwords t JOIN users u ON u.id = t.user_id
          WHERE u.email = $1 AND t.expires_at < now())`,
      [email],
    );
    const { rows } = await this.pool.query<{ count: number }>(
      `INSERT INTO auth.password_attempts AS a (key, count) VALUES ($1, 1)
       ON CONFLICT (key) DO UPDATE SET
         count = CASE WHEN a.started_at < now() - $2 * interval '1 minute' THEN 1 ELSE a.count + 1 END,
         started_at = CASE WHEN a.started_at < now() - $2 * interval '1 minute' THEN now() ELSE a.started_at END
       RETURNING count`,
      [attemptKey(email), TRY_MINUTES],
    );
    return rows[0]!.count > MAX_TRIES ? "too_many" : "ok";
  }

  /** They got in: a temporary password is now used up, and the count of guesses starts again. */
  async signedIn(userId: string) {
    await this.pool.query(
      `UPDATE auth.accounts SET password = NULL WHERE user_id = $1 AND provider_id = 'credential'
         AND EXISTS (SELECT 1 FROM auth.temp_passwords t WHERE t.user_id = $1)`,
      [userId],
    );
    await this.clearTries(userId);
  }

  private async clearTries(userId: string) {
    const { rows } = await this.pool.query<{ email: string }>(
      "SELECT email FROM users WHERE id = $1",
      [userId],
    );
    await this.pool.query(
      "DELETE FROM auth.password_attempts WHERE key = $1 OR started_at < now() - interval '1 day'",
      [attemptKey(rows[0]?.email ?? "")],
    );
  }

  private async save(userId: string, password: string, temp: boolean) {
    const hash = await hashPassword(password);
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        `INSERT INTO auth.accounts (user_id, account_id, provider_id, password) VALUES ($1::uuid, ($1::uuid)::text, 'credential', $2)
         ON CONFLICT (user_id) WHERE provider_id = 'credential'
         DO UPDATE SET password = excluded.password, updated_at = now()`,
        [userId, hash],
      );
      await c.query(
        temp
          ? `INSERT INTO auth.temp_passwords (user_id, expires_at) VALUES ($1, now() + interval '${TEMP_DAYS} days')
             ON CONFLICT (user_id) DO UPDATE SET expires_at = excluded.expires_at, created_at = now()`
          : "DELETE FROM auth.temp_passwords WHERE user_id = $1",
        [userId],
      );
      if (!temp) await c.query(PROVEN, [userId]);
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }
}

const attemptKey = (email: string) =>
  createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
