import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import type { Encryptor } from "../lib/crypto.js";
import { base32Decode, base32Encode, matchStep, newSecret, otpauthUri } from "../lib/totp.js";

export interface TwoFactorStatus {
  required: boolean;
  enrolled: boolean;
  verified: boolean;
}

export class TwoFactorError extends Error {
  constructor(
    public readonly code: "already_enrolled" | "not_enrolled" | "invalid_code" | "locked",
    public readonly status: number,
  ) {
    super(code);
  }
}

const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;
const RECOVERY_CODES = 10;

const hashCode = (c: string) =>
  createHash("sha256").update(c.replace(/[\s-]/g, "").toLowerCase()).digest("hex");
const context = (userId: string) => `totp:${userId}`;

/**
 * Two-factor step-up for studio admins, owners and managers. After a magic
 * link sign-in, these users must enter an authenticator code before the API
 * will do anything else for that session.
 */
export class TwoFactorService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly encryptor: Encryptor,
    private readonly now: () => number = Date.now,
  ) {}

  async status(userId: string, sessionId: string): Promise<TwoFactorStatus> {
    const { rows } = await this.pool.query<{
      required: boolean;
      enrolled: boolean;
      verified: boolean;
    }>(
      `SELECT app.user_requires_two_factor($1) AS required,
              EXISTS (SELECT 1 FROM auth.totp_factors WHERE user_id = $1 AND confirmed_at IS NOT NULL) AS enrolled,
              EXISTS (SELECT 1 FROM auth.sessions WHERE id = $2 AND user_id = $1 AND mfa_verified_at IS NOT NULL) AS verified`,
      [userId, sessionId],
    );
    return rows[0]!;
  }

  /** Starts (or restarts) setup. The secret is shown once and stored encrypted. */
  async beginSetup(userId: string, email: string): Promise<{ secret: string; otpauthUri: string }> {
    const existing = await this.pool.query(
      "SELECT 1 FROM auth.totp_factors WHERE user_id = $1 AND confirmed_at IS NOT NULL",
      [userId],
    );
    if (existing.rowCount) throw new TwoFactorError("already_enrolled", 409);
    const secret = newSecret();
    await this.pool.query(
      `INSERT INTO auth.totp_factors (user_id, secret_ciphertext) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET secret_ciphertext = EXCLUDED.secret_ciphertext, failed_attempts = 0, locked_until = NULL, last_used_step = NULL`,
      [userId, this.encryptor.encrypt(base32Encode(secret), context(userId))],
    );
    return {
      secret: base32Encode(secret),
      otpauthUri: otpauthUri(secret, email, "Proof & Batter"),
    };
  }

  /** Confirms setup with a first code; returns one-time recovery codes. */
  async confirmSetup(
    userId: string,
    sessionId: string,
    code: string,
    meta: AuditMeta,
  ): Promise<{ recoveryCodes: string[] }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const factor = await this.lockFactor(client, userId);
      if (!factor) throw new TwoFactorError("not_enrolled", 409);
      if (factor.confirmed_at) throw new TwoFactorError("already_enrolled", 409);
      await this.checkCode(client, userId, factor, code);

      const codes = Array.from({ length: RECOVERY_CODES }, () => {
        const raw = randomBytes(5).toString("hex");
        return `${raw.slice(0, 5)}-${raw.slice(5)}`;
      });
      await client.query("UPDATE auth.totp_factors SET confirmed_at = now() WHERE user_id = $1", [
        userId,
      ]);
      await client.query("DELETE FROM auth.recovery_codes WHERE user_id = $1", [userId]);
      for (const c of codes)
        await client.query("INSERT INTO auth.recovery_codes (user_id, code_hash) VALUES ($1, $2)", [
          userId,
          hashCode(c),
        ]);
      await client.query("UPDATE users SET two_factor_enabled = true WHERE id = $1", [userId]);
      await this.markVerified(client, userId, sessionId);
      await client.query(
        "SELECT app.write_auth_audit($1, 'auth.two_factor_enabled', '{}', $2, $3)",
        [userId, meta.ip, meta.userAgent],
      );
      await client.query("COMMIT");
      return { recoveryCodes: codes };
    } catch (err) {
      await client.query(
        err instanceof TwoFactorError && err.code === "invalid_code" ? "COMMIT" : "ROLLBACK",
      );
      throw err;
    } finally {
      client.release();
    }
  }

  /** Verifies this session with an authenticator code. */
  async verify(userId: string, sessionId: string, code: string, meta: AuditMeta): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const factor = await this.lockFactor(client, userId);
      if (!factor?.confirmed_at) throw new TwoFactorError("not_enrolled", 409);
      await this.checkCode(client, userId, factor, code);
      await this.markVerified(client, userId, sessionId);
      await client.query(
        "SELECT app.write_auth_audit($1, 'auth.two_factor_verified', '{}', $2, $3)",
        [userId, meta.ip, meta.userAgent],
      );
      await client.query("COMMIT");
    } catch (err) {
      // Keep the failed-attempt count even though the request failed.
      await client.query(
        err instanceof TwoFactorError && err.code === "invalid_code" ? "COMMIT" : "ROLLBACK",
      );
      throw err;
    } finally {
      client.release();
    }
  }

  /** Verifies this session with a one-time recovery code. */
  async verifyRecovery(
    userId: string,
    sessionId: string,
    recoveryCode: string,
    meta: AuditMeta,
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const factor = await this.lockFactor(client, userId);
      if (!factor?.confirmed_at) throw new TwoFactorError("not_enrolled", 409);
      if (factor.locked_until && factor.locked_until.getTime() > this.now())
        throw new TwoFactorError("locked", 429);
      const used = await client.query(
        "UPDATE auth.recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id",
        [userId, hashCode(recoveryCode)],
      );
      if (!used.rowCount) {
        await this.recordFailure(client, userId, factor.failed_attempts);
        throw new TwoFactorError("invalid_code", 422);
      }
      await client.query(
        "UPDATE auth.totp_factors SET failed_attempts = 0, locked_until = NULL WHERE user_id = $1",
        [userId],
      );
      await this.markVerified(client, userId, sessionId);
      await client.query(
        "SELECT app.write_auth_audit($1, 'auth.recovery_code_used', '{}', $2, $3)",
        [userId, meta.ip, meta.userAgent],
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query(
        err instanceof TwoFactorError && err.code === "invalid_code" ? "COMMIT" : "ROLLBACK",
      );
      throw err;
    } finally {
      client.release();
    }
  }

  private async lockFactor(client: pg.PoolClient, userId: string) {
    const { rows } = await client.query<Factor>(
      "SELECT secret_ciphertext, confirmed_at, last_used_step, failed_attempts, locked_until FROM auth.totp_factors WHERE user_id = $1 FOR UPDATE",
      [userId],
    );
    return rows[0] ?? null;
  }

  private async checkCode(client: pg.PoolClient, userId: string, factor: Factor, code: string) {
    if (factor.locked_until && factor.locked_until.getTime() > this.now())
      throw new TwoFactorError("locked", 429);
    const secretB32 = this.encryptor.decrypt(factor.secret_ciphertext, context(userId));
    const step = matchStep(base32Decode(secretB32), code.replace(/\s/g, ""), this.now());
    const last = factor.last_used_step === null ? null : Number(factor.last_used_step);
    if (step === null || (last !== null && step <= last)) {
      await this.recordFailure(client, userId, factor.failed_attempts);
      throw new TwoFactorError("invalid_code", 422);
    }
    await client.query(
      "UPDATE auth.totp_factors SET last_used_step = $2, failed_attempts = 0, locked_until = NULL WHERE user_id = $1",
      [userId, step],
    );
  }

  private async recordFailure(client: pg.PoolClient, userId: string, prior: number) {
    const failures = prior + 1;
    await client.query(
      "UPDATE auth.totp_factors SET failed_attempts = $2::int, locked_until = CASE WHEN $2::int >= $3::int THEN $4::timestamptz ELSE locked_until END WHERE user_id = $1",
      [userId, failures, MAX_FAILURES, new Date(this.now() + LOCK_MINUTES * 60_000)],
    );
  }

  private async markVerified(client: pg.PoolClient, userId: string, sessionId: string) {
    await client.query(
      "UPDATE auth.sessions SET mfa_verified_at = now() WHERE id = $1 AND user_id = $2",
      [sessionId, userId],
    );
  }
}

interface Factor {
  secret_ciphertext: string;
  confirmed_at: Date | null;
  last_used_step: string | null;
  failed_attempts: number;
  locked_until: Date | null;
}

export interface AuditMeta {
  ip: string | null;
  userAgent: string | null;
}
