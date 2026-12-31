import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export async function isolateAgyHome(t) {
  const home = await mkdtemp(join(tmpdir(), 'agy-home-'));
  const prior = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  };
  process.env.HOME = process.env.USERPROFILE = home;
  delete process.env.GEMINI_API_KEY;
  t.after(async () => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(home, { recursive: true, force: true });
  });
  return home;
}
