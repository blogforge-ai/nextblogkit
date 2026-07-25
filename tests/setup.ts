import { MongoMemoryServer } from 'mongodb-memory-server';
import { beforeAll, afterAll } from 'vitest';

let mongo: MongoMemoryServer | undefined;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.BLOGPANEL_MONGODB_URI = mongo.getUri();
  process.env.BLOGPANEL_MONGODB_DB = 'blogpanel_test';
  process.env.BLOGPANEL_API_KEY = 'test-api-key-that-is-at-least-32-characters-long';
});

afterAll(async () => {
  await mongo?.stop();
});
