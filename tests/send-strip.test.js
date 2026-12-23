// npm test: checks /api/send-strip with zips made by the page's own code. Composio is faked; nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Readable } from 'node:stream';

process.env.NODE_ENV = 'development'; // checkBotId() lets local requests through
process.env.COMPOSIO_API_KEY = 'test-key';
process.env.COMPOSIO_GMAIL_ACCOUNT_ID = 'ca_test';
const { default: handler } = await import('../api/send-strip.js');

const app = fs.readFileSync(new URL('../public/selfstudio/app.js', import.meta.url), 'utf8');
const zipCode = app.slice(app.indexOf('const CRC32_TABLE'), app.indexOf('async function buildMemoriesZip'));
const buildZipBlob = new Function(`${zipCode}; return buildZipBlob;`)();

const bytes = (...head) => new Uint8Array([...head, ...new Array(64).fill(7)]);
const D = '2026-12-23';
const strip = { name: `self-studio-strip-${D}.png`, data: bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) };
const pose = (n) => ({ name: `self-studio-pose-${n}-${D}.jpg`, data: bytes(0xff, 0xd8, 0xff, 0xe0) });
const mp4 = { name: `self-studio-video-${D}.mp4`, data: bytes(0, 0, 0, 32, 0x66, 0x74, 0x79, 0x70) };
const webm = { name: `self-studio-video-${D}.webm`, data: bytes(0x1a, 0x45, 0xdf, 0xa3) };
const zip = async (...entries) => Buffer.from(await buildZipBlob(entries).arrayBuffer());

let visitor = 0;
async function send(body, { email = 'guest@example.com', origin = 'https://nikkitizon.com', ip = `10.0.0.${visitor++}` } = {}) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return Response.json({ key: 'k', new_presigned_url: 'https://upload.test/x', successful: true });
  };
  const req = Readable.from([body]);
  req.method = 'POST';
  req.headers = { host: 'nikkitizon.com', 'x-real-ip': ip, 'x-recipient-email': email, ...(origin && { origin }) };
  const out = { calls };
  const res = {
    setHeader() {},
    status(code) { out.status = code; return this; },
    json(data) { out.data = data; return this; },
  };
  await handler(req, res);
  out.sent = calls.some((u) => u.includes('GMAIL_SEND_EMAIL'));
  return out;
}

test('sends every zip the page can make', async () => {
  for (const z of [[strip], [strip, pose(1), pose(2), pose(3)], [strip, pose(1), pose(2), pose(3), mp4], [strip, pose(1), webm]]) {
    const r = await send(await zip(...z));
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.sent);
  }
});

test('refuses other files, and never contacts Composio', async () => {
  const good = await zip(strip, pose(1));
  const bad = {
    'exe inside': await zip(strip, { name: 'invoice.exe', data: bytes(0x4d, 0x5a) }),
    'exe named as photo': await zip(strip, { ...pose(1), data: bytes(0x4d, 0x5a) }),
    'no strip': await zip(pose(1)),
    'same photo twice': await zip(strip, pose(1), pose(1)),
    'two videos': await zip(strip, mp4, webm),
    'path in name': await zip(strip, { ...pose(1), name: `../self-studio-pose-1-${D}.jpg` }),
    'hidden data in front': Buffer.concat([Buffer.from('MZ'), good]),
    'hidden data at end': Buffer.concat([good, Buffer.from('MZ')]),
    'cut short': good.subarray(0, 60),
    'not a zip': Buffer.from('hello'),
    'too big': Buffer.alloc(5 * 1024 * 1024),
  };
  for (const [name, z] of Object.entries(bad)) {
    const r = await send(z);
    assert.ok(r.status >= 400, name);
    assert.equal(r.calls.length, 0, name);
  }
});

test('refuses other sites and address tricks', async () => {
  const good = await zip(strip);
  for (const origin of [null, 'null', 'https://evil.com', 'https://nikkitizon.com.evil.com']) {
    assert.equal((await send(good, { origin })).status, 403, String(origin));
  }
  for (const email of ['', 'a@b.com,c@d.com', 'a@b.com;c@d.com', 'A <a@b.com>', 'a@b', 'a@b.com\r\nBcc: c@d.com']) {
    assert.equal((await send(good, { email })).status, 400, email);
  }
  for (const email of ['first.last+tag@mail.example.co.in', "o'neil@example.com"]) {
    assert.equal((await send(good, { email })).status, 200, email);
  }
});

test('limits each visitor to 5 emails per 10 minutes', async () => {
  const good = await zip(strip);
  for (let i = 0; i < 5; i++) assert.equal((await send(good, { ip: '1.1.1.1' })).status, 200);
  const sixth = await send(good, { ip: '1.1.1.1' });
  assert.equal(sixth.status, 429);
  assert.equal(sixth.calls.length, 0);
  assert.equal((await send(good, { ip: '2.2.2.2' })).status, 200);
});
