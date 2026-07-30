import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

/**
 * Password hashing for human accounts.
 *
 * DELIBERATELY NOT the sha256 used for API tokens in db.ts. That is correct
 * there — an API token is 256 bits of `randomBytes`, so there is nothing to
 * brute-force and a fast hash is the right tool. A human password is
 * low-entropy and guessable, which is exactly what scrypt's memory-hard work
 * factor exists to slow down. Do not "unify" these two.
 *
 * Parameters live here and nowhere else. N=16384 needs 128*N*r = 16 MiB,
 * inside Node's 32 MiB default maxmem.
 */
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
/**
 * Describes the entropy source, not scrypt's literal input length: these 16
 * random bytes are hex-encoded below into a 32-character string, and
 * `scryptSync` treats a string salt as its raw UTF-8 bytes — so scrypt is
 * actually salted with those 32 bytes (each a hex digit character), not the
 * 16 this constant names. Nothing is broken by that (the encoding is
 * deterministic and the entropy is fully preserved either way), but the name
 * is about where the randomness comes from, not what scrypt receives.
 */
const SALT_BYTES = 16;

export const MIN_PASSWORD_LENGTH = 12;

export function hashPassword(plain: string): { hash: string; salt: string } {
  const salt = randomBytes(SALT_BYTES).toString('hex');
  const hash = scryptSync(plain, salt, KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }).toString('hex');
  return { hash, salt };
}

/**
 * Constant-time comparison, and total: a stored value that is not valid hex
 * of the right length returns false rather than throwing. A corrupted row
 * must fail the login, not 500 the route.
 */
export function verifyPassword(plain: string, hash: string, salt: string): boolean {
  try {
    const expected = Buffer.from(hash, 'hex');
    if (expected.length !== KEY_LENGTH) return false;
    const actual = scryptSync(plain, salt, KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
    return timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}
