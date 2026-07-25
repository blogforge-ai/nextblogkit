import { describe, it, expect } from 'vitest';

describe('test harness', () => {
  it('provides a mongo URI and api key', () => {
    expect(process.env.BLOGPANEL_MONGODB_URI).toMatch(/^mongodb:\/\//);
    expect(process.env.BLOGPANEL_API_KEY!.length).toBeGreaterThanOrEqual(32);
  });
});
