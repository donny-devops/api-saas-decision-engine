// Outbound webhooks (signed, retried, logged) and inbound signature verification.
//
// Signature header:  X-SDE-Signature: t=<unix>,v1=<hex hmac_sha256(secret, `${t}.${body}`)>
// Receivers should reject timestamps older than 5 minutes (replay protection).
import { isIP } from 'node:net';
import { decrypt, encrypt, hmac, randomToken, safeEqual } from '../secrets/crypto.js';
import { redact } from '../secrets/index.js';

export const EVENTS = [
  'model.run.completed', 'policy.violated', 'scenario.saved', 'scenario.deleted',
  'pipeline.completed', 'pipeline.failed', 'a2a.task.completed', 'commerce.settled',
  'credit.client.created', 'credit.document.received', 'credit.document.reviewed', 'credit.stage.changed',
  'credit.funding.matched', 'credit.session.scheduled',
];

const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal)$/i;
const BLOCKED_HOSTS = new Set(['metadata.google.internal', 'metadata.google.com', 'instance-data']);

// 0/8, 10/8, 127/8, 169.254/16 (link-local + cloud metadata), 172.16/12,
// 192.168/16, 100.64/10 (CGNAT; some clouds put metadata here), 224/3
// (multicast + reserved).
const PRIVATE_V4 = /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|22[4-9]\.|2[3-5]\d\.)/;

/** Expand an IPv6 literal (as normalised by the URL parser) to its eight 16-bit groups. */
function hextets(v6) {
  const halves = v6.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const last = halves.length === 2 ? tail : head;
  if (last.length && last[last.length - 1].includes('.')) {
    const o = last.pop().split('.').map(Number);
    last.push(((o[0] << 8) | o[1]).toString(16), ((o[2] << 8) | o[3]).toString(16));
  }
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 0 : fill !== 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? fill : 0).fill('0'), ...tail].map((g) => parseInt(g, 16));
  return groups.some((g) => Number.isNaN(g) || g < 0 || g > 0xffff) ? null : groups;
}

/**
 * IPv4 address carried in the low 32 bits of an IPv6 address that translates
 * or tunnels to IPv4: IPv4-mapped `::ffff:0:0/96`, IPv4-compatible `::/96`
 * (including the compressed `::101` form), IPv4-translated `::ffff:0:0:0/96`
 * (RFC 6145) and the NAT64 well-known prefix `64:ff9b::/96` (RFC 6052).
 */
function embeddedIpv4(v6) {
  const w = hextets(v6);
  if (!w) return null;
  const zero = (from, to) => w.slice(from, to).every((g) => g === 0);
  const mapped = zero(0, 5) && w[5] === 0xffff;
  const compatible = zero(0, 6);
  const translated = zero(0, 4) && w[4] === 0xffff && w[5] === 0;
  const nat64 = w[0] === 0x64 && w[1] === 0xff9b && zero(2, 6);
  if (!(mapped || compatible || translated || nat64)) return null;
  return [w[6] >> 8, w[6] & 255, w[7] >> 8, w[7] & 255].join('.');
}

function isPrivateIp(host) {
  const version = isIP(host);
  if (version === 4) return PRIVATE_V4.test(host);
  if (version !== 6) return false;
  const h = host.toLowerCase();
  // unspecified, loopback, unique-local fc00::/7, link-local fe80::/10, multicast ff00::/8
  if (h === '::' || h === '::1' || /^(f[cd]|fe[89ab]|ff)/.test(h)) return true;
  const v4 = embeddedIpv4(h);
  return v4 !== null && PRIVATE_V4.test(v4);
}

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

/** Basic SSRF guard for admin-registered URLs. Set ALLOW_PRIVATE_WEBHOOKS=true for local testing. */
export function assertSafeUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0') || raw.includes('\\')) {
    throw badRequest('Invalid URL');
  }
  let u;
  try { u = new URL(raw.trim()); } catch { throw badRequest('Invalid URL'); }
  if (u.username || u.password) throw badRequest('Webhook URL must not include credentials');
  if (!['https:', 'http:'].includes(u.protocol)) throw badRequest('Webhook URL must be http(s)');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (BLOCKED_HOSTS.has(host)) throw badRequest('Webhook URL points at a metadata host');
  if (process.env.ALLOW_PRIVATE_WEBHOOKS !== 'true' && (PRIVATE_HOST.test(host) || isPrivateIp(host))) {
    throw badRequest('Webhook URL points at a private address');
  }
  if (process.env.NODE_ENV === 'production' && u.protocol !== 'https:') throw badRequest('Webhook URL must be https in production');
  return u.toString();
}

export function signPayload(secret, body, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${hmac(secret, `${t}.${body}`)}`;
}

export function verifySignature(secret, body, header, toleranceSec = 300) {
  const parts = Object.fromEntries(String(header ?? '').split(',').map((kv) => kv.split('=')));
  const t = Number(parts.t);
  if (!t || !parts.v1) return false;
  if (Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  return safeEqual(parts.v1, hmac(secret, `${t}.${body}`));
}

/** GitHub-style `X-Hub-Signature-256: sha256=<hex>` verification. */
export function verifyGithubSignature(secret, body, header) {
  return typeof header === 'string' && safeEqual(header, `sha256=${hmac(secret, body)}`);
}

export class WebhookService {
  constructor(db, { fetchImpl = fetch, maxAttempts = 3, baseDelayMs = 500 } = {}) {
    Object.assign(this, { db, fetchImpl, maxAttempts, baseDelayMs });
  }

  async create({ url, events = ['*'] }) {
    const safe = assertSafeUrl(url);
    if (!Array.isArray(events) || events.length === 0 || events.some((e) => typeof e !== 'string')) {
      throw badRequest('events must be a non-empty array of strings');
    }
    const bad = events.filter((e) => e !== '*' && !EVENTS.includes(e));
    if (bad.length) throw badRequest(`Unknown events: ${bad.join(', ')}`);
    const secret = randomToken('whsec_');
    const { lastInsertRowid } = this.db.prepare('INSERT INTO webhooks (url, events, secret_enc) VALUES (?, ?, ?)').run(safe, events.join(','), await encrypt(secret));
    // The signing secret is returned exactly once.
    return { id: Number(lastInsertRowid), url: safe, events, secret };
  }

  list() {
    return this.db.prepare('SELECT id, url, events, active, created_at FROM webhooks ORDER BY id').all()
      .map((w) => ({ ...w, events: w.events.split(','), active: !!w.active }));
  }

  remove(id) {
    return this.db.prepare('DELETE FROM webhooks WHERE id = ?').run(id).changes > 0;
  }

  deliveries(id) {
    return this.db.prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT 100').all(id);
  }

  /** Fan an event out to every subscribed endpoint. Never throws; returns delivery results. */
  async emit(event, data) {
    const hooks = this.db.prepare('SELECT * FROM webhooks WHERE active = 1').all()
      .filter((w) => w.events === '*' || w.events.split(',').includes(event));
    return Promise.all(hooks.map((w) => this.#deliver(w, event, data)));
  }

  async #deliver(hook, event, data) {
    // URLs registered before the current SSRF policy are re-checked here, so a
    // stored target that the guard now rejects is never contacted.
    try {
      assertSafeUrl(hook.url);
    } catch (err) {
      const error = `Blocked by SSRF policy: ${err.message}`;
      this.db.prepare('INSERT INTO webhook_deliveries (webhook_id, event, status, attempts, response_code, error) VALUES (?, ?, ?, ?, ?, ?)')
        .run(hook.id, event, 'failed', 0, null, error);
      return { webhookId: hook.id, event, status: 'failed', attempts: 0, responseCode: null };
    }
    const body = JSON.stringify({ id: randomToken('evt_', 12), event, created: new Date().toISOString(), data });
    const secret = await decrypt(hook.secret_enc);
    let attempts = 0;
    let code = null;
    let error = null;
    while (attempts < this.maxAttempts) {
      attempts++;
      try {
        const res = await this.fetchImpl(hook.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sde-event': event, 'x-sde-signature': signPayload(secret, body) },
          body,
          signal: AbortSignal.timeout(10_000),
          redirect: 'manual',
        });
        code = res.status;
        if (res.ok) { error = null; break; }
        error = `HTTP ${res.status}`;
        if (res.status < 500 && res.status !== 429) break; // don't retry client errors
      } catch (err) {
        error = redact(err.message);
      }
      if (attempts < this.maxAttempts) await new Promise((r) => setTimeout(r, this.baseDelayMs * 2 ** (attempts - 1)));
    }
    const status = error ? 'failed' : 'delivered';
    this.db.prepare('INSERT INTO webhook_deliveries (webhook_id, event, status, attempts, response_code, error) VALUES (?, ?, ?, ?, ?, ?)')
      .run(hook.id, event, status, attempts, code, error);
    return { webhookId: hook.id, event, status, attempts, responseCode: code };
  }
}
