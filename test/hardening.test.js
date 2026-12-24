import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openDb } from '../src/db/index.js';
import { createApp } from '../src/api/app.js';
import { assertSafeUrl, WebhookService } from '../src/webhooks/index.js';

process.env.LOG_REQUESTS = 'false';
process.env.SECRETS_PROVIDERS = 'env';

test('assertSafeUrl blocks private targets hidden behind IPv6 and CGNAT forms', () => {
  const blocked = [
    'http://[::ffff:127.0.0.1]/hook', // IPv4-mapped loopback (URL normalises to ::ffff:7f00:1)
    'http://[::ffff:a9fe:a9fe]/latest/meta-data', // IPv4-mapped 169.254.169.254
    'http://[::ffff:10.0.0.5]/',
    'http://[::127.0.0.1]/', // IPv4-compatible loopback
    'http://[::]/',
    'http://[::1]/',
    'http://[fe80::1]/', // link-local
    'http://[fd00::1]/', // unique-local
    'http://[ff02::1]/', // multicast
    'http://100.100.100.200/', // CGNAT range used for cloud metadata
    'http://0x7f.1/', // URL parser normalises to 127.0.0.1
    'http://2130706433/', // decimal 127.0.0.1
    'http://224.0.0.1/',
    'http://[0:0:0:0:0:ffff:127.0.0.1]/', // full form, normalised to ::ffff:7f00:1
    'http://[::0.0.1.1]/', // IPv4-compatible 0/8, normalised to the single-hextet ::101
    'http://[::ffff:0:127.0.0.1]/', // IPv4-translated (RFC 6145) loopback
    'http://[64:ff9b::169.254.169.254]/', // NAT64 well-known prefix to cloud metadata
    'http://[64:ff9b::10.0.0.5]/',
  ];
  for (const url of blocked) assert.throws(() => assertSafeUrl(url), /private address/, url);
});

test('assertSafeUrl still accepts public addresses', () => {
  for (const url of ['https://hooks.example.com/x', 'https://8.8.8.8/hook', 'https://100.63.0.1/', 'https://[2606:4700::1111]/', 'https://[::ffff:8.8.8.8]/', 'https://[64:ff9b::8.8.8.8]/']) {
    assert.ok(assertSafeUrl(url), url);
  }
});

test('stored webhook URLs that fail the SSRF guard are not delivered to', async () => {
  const db = openDb(':memory:');
  let calls = 0;
  const svc = new WebhookService(db, { fetchImpl: async () => { calls++; return { ok: true, status: 200 }; } });
  // Simulate a row registered before the current policy existed.
  db.prepare('INSERT INTO webhooks (url, events, secret_enc) VALUES (?, ?, ?)').run('http://[::ffff:a9fe:a9fe]/', '*', 'unused');
  const [res] = await svc.emit('scenario.saved', {});
  assert.equal(res.status, 'failed');
  assert.equal(res.attempts, 0);
  assert.equal(calls, 0);
  assert.match(db.prepare('SELECT error FROM webhook_deliveries').get().error, /SSRF policy/);
});

let server;
let base;

before(async () => {
  const app = createApp({ db: openDb(':memory:'), fetchImpl: async () => ({ ok: true, status: 200 }) });
  server = createServer((req, res) => app.handle(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((r) => server.close(r)));

test('malformed percent-encoding in a path parameter is a 400, not a 500', async () => {
  const res = await fetch(`${base}/engine/%E0%A4%A`);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error.message, /percent-encoding/);
});
