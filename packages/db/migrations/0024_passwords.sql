-- Passwords. An account starts with a temporary one, emailed with the
-- invitation; the person must create their own before anything else works.

-- While a row is here, this person has to create their own password.
CREATE TABLE auth.temp_passwords (
  user_id    uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Wrong guesses at one account, from anywhere. Holds a fingerprint of the email, not the email.
CREATE TABLE auth.password_attempts (
  key        text PRIMARY KEY,
  count      integer NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON auth.temp_passwords, auth.password_attempts TO app_auth;

CREATE UNIQUE INDEX accounts_one_password ON auth.accounts (user_id) WHERE provider_id = 'credential';
