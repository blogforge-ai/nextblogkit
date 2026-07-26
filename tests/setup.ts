import { MongoMemoryServer } from 'mongodb-memory-server';
import { beforeAll, afterAll } from 'vitest';
import { setConfig } from '../src/lib/config';

let mongo: MongoMemoryServer | undefined;

// Stands in for the generated `next-blogpanel.setup` module that every
// scaffolded route imports: without it nothing has installed a config, which
// is the unconfigured state the GridFS provider now refuses to guess through.
// Tests that care about that refusal call resetConfig()/setConfig() themselves.
setConfig({ basePath: '/blog', adminPath: '/admin/blog', apiPath: '/api/blog' });

// Component tests run under the jsdom environment and never touch MongoDB;
// spinning up a mongod for them costs seconds per file for nothing.
const needsMongo = typeof window === 'undefined';

beforeAll(async () => {
  if (!needsMongo) return;
  mongo = await MongoMemoryServer.create();
  process.env.BLOGPANEL_MONGODB_URI = mongo.getUri();
  process.env.BLOGPANEL_MONGODB_DB = 'blogpanel_test';
  process.env.BLOGPANEL_API_KEY = 'test-api-key-that-is-at-least-32-characters-long';
});

afterAll(async () => {
  await mongo?.stop();
});
