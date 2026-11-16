#!/usr/bin/env node
// Stands in for a browser in tests: opens an invite page, creates an account, follows the hand-off.
const url = new URL(process.argv[2]);
// "Sign in this computer?": follow the hand-off back to the waiting terminal.
if (url.pathname === '/cli') {
  await fetch(url);
  process.exit(0);
}
const page = await fetch(url);
if (!page.ok) process.exit(1);
const fields = {
  action: 'create',
  name: process.env.FAKE_NAME ?? 'Alice',
  email: process.env.FAKE_EMAIL ?? 'alice@example.com',
  password: 'correct horse battery',
};
for (const key of ['cb', 'state', 'challenge', 'label'])
  fields[key] = url.searchParams.get(key) ?? '';
const res = await fetch(url.origin + url.pathname, {
  method: 'POST',
  redirect: 'manual',
  headers: { origin: url.origin, 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields),
});
const next = res.headers.get('location');
if (next) await fetch(next);
