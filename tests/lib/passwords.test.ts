import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword, MIN_PASSWORD_LENGTH } from '../../src/lib/passwords';

describe('hashPassword / verifyPassword', () => {
  it('round-trips a correct password', () => {
    const { hash, salt } = hashPassword('correct horse battery staple');
    expect(verifyPassword('correct horse battery staple', hash, salt)).toBe(true);
  });

  it('rejects a wrong password', () => {
    const { hash, salt } = hashPassword('correct horse battery staple');
    expect(verifyPassword('Correct horse battery staple', hash, salt)).toBe(false);
    expect(verifyPassword('', hash, salt)).toBe(false);
  });

  it('salts per call, so identical passwords do not share a hash', () => {
    const a = hashPassword('the same password twelve');
    const b = hashPassword('the same password twelve');
    expect(a.salt).not.toBe(b.salt);
    expect(a.hash).not.toBe(b.hash);
    expect(verifyPassword('the same password twelve', a.hash, a.salt)).toBe(true);
    expect(verifyPassword('the same password twelve', b.hash, b.salt)).toBe(true);
  });

  it('never throws on malformed stored values — a corrupt row must not 500 a login', () => {
    expect(verifyPassword('anything', 'not-hex', 'also-not-hex')).toBe(false);
    expect(verifyPassword('anything', '', '')).toBe(false);
  });

  it('states the minimum length once, for the schemas to import', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(12);
  });
});
