import crypto from 'node:crypto';
import { checkBotId } from 'botid/server';
import { isMemoriesZip } from './_memories-zip.js';

const COMPOSIO_BASE = 'https://backend.composio.dev/api';
const MAX_ZIP_BYTES = 4.4 * 1024 * 1024;
// one plain address only: no lists, display names or quoting
const EMAIL_RE = /^[A-Za-z0-9._%+'-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,24}$/;

// the browser always sends Origin on a POST; it has to be this same site
function isSameSite(req) {
  try {
    return new URL(req.headers.origin).host === req.headers.host;
  } catch {
    return false;
  }
}

// 5 emails per visitor every 10 minutes. Counted in this server instance's memory, so it resets
// when Vercel starts a new one; a Vercel Firewall rate limit on this path is the firm limit.
const SEND_LIMIT = 5;
const SEND_WINDOW_MS = 10 * 60 * 1000;
const recentSends = new Map();

function overSendLimit(req) {
  const now = Date.now();
  for (const [ip, times] of recentSends) {
    if (now - times.at(-1) > SEND_WINDOW_MS) recentSends.delete(ip);
  }
  const ip = String(req.headers['x-real-ip'] || 'unknown'); // set by Vercel, visitors can't fake it
  const times = (recentSends.get(ip) || []).filter((t) => now - t < SEND_WINDOW_MS);
  if (times.length >= SEND_LIMIT) return true;
  recentSends.set(ip, [...times, now]);
  return false;
}

async function readRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (req.body instanceof Uint8Array) return Buffer.from(req.body);

  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_ZIP_BYTES) {
      throw new Error('Zip payload exceeds 4.4 MB limit.');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function resolveGmailAccount(apiKey) {
  if (process.env.COMPOSIO_GMAIL_ACCOUNT_ID) {
    return {
      connectedAccountId: process.env.COMPOSIO_GMAIL_ACCOUNT_ID,
      userId: process.env.COMPOSIO_USER_ID || undefined,
    };
  }

  const res = await fetch(
    `${COMPOSIO_BASE}/v3/connected_accounts?toolkit_slugs=gmail&statuses=ACTIVE`,
    { headers: { 'x-api-key': apiKey } }
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Failed to look up Gmail account in Composio (${res.status}): ${text}`);
  }
  const data = await res.json();
  const items = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
  const active = items.find((item) => item?.id);
  if (!active) {
    throw new Error('No active Gmail connected account found in Composio.');
  }
  return {
    connectedAccountId: active.id,
    userId: process.env.COMPOSIO_USER_ID || active.user_id || undefined,
  };
}

async function uploadZipToComposio(apiKey, zipBuffer, filename) {
  const md5 = crypto.createHash('md5').update(zipBuffer).digest('hex');

  const reqRes = await fetch(`${COMPOSIO_BASE}/v3.1/files/upload/request`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
    },
    body: JSON.stringify({
      toolkit_slug: 'gmail',
      tool_slug: 'GMAIL_SEND_EMAIL',
      filename,
      mimetype: 'application/zip',
      md5,
    }),
  });

  if (!reqRes.ok) {
    const text = await reqRes.text();
    throw new Error(`Composio file upload request failed (${reqRes.status}): ${text}`);
  }

  const { key, new_presigned_url: presignedUrl } = await reqRes.json();
  if (!key || !presignedUrl) {
    throw new Error('Composio did not return an upload URL and key.');
  }

  const putRes = await fetch(presignedUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/zip' },
    body: zipBuffer,
  });

  if (!putRes.ok) {
    const text = await putRes.text();
    throw new Error(`Failed uploading zip to Composio storage (${putRes.status}): ${text}`);
  }

  return key;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'Email service is not configured yet (missing COMPOSIO_API_KEY).' });
  }

  if (!isSameSite(req)) {
    return res.status(403).json({ error: 'Please send from the Self Studio page.' });
  }

  const recipientEmail = String(req.headers['x-recipient-email'] || '').trim();
  if (!EMAIL_RE.test(recipientEmail)) {
    return res.status(400).json({ error: 'Please provide a valid email address.' });
  }

  try {
    const { isBot } = await checkBotId();
    if (isBot) {
      return res.status(403).json({ error: "We couldn't verify your browser. Please refresh the page and try again." });
    }

    const zipBuffer = await readRawBody(req);
    if (!zipBuffer.length) {
      return res.status(400).json({ error: 'Empty zip payload.' });
    }
    if (zipBuffer.length > MAX_ZIP_BYTES) {
      return res.status(413).json({ error: 'Memories file is too large to email.' });
    }
    if (!isMemoriesZip(zipBuffer)) {
      return res.status(400).json({ error: 'Only Self Studio photos and videos can be emailed.' });
    }

    if (overSendLimit(req)) {
      return res.status(429).json({ error: 'Too many emails sent. Please wait 10 minutes and try again.' });
    }

    const dateTag = new Date().toISOString().slice(0, 10);
    const filename = `self-studio-memories-${dateTag}.zip`;

    const [gmailAccount, s3key] = await Promise.all([
      resolveGmailAccount(apiKey),
      uploadZipToComposio(apiKey, zipBuffer, filename),
    ]);

    const execBody = {
      connected_account_id: gmailAccount.connectedAccountId,
      arguments: {
        recipient_email: recipientEmail,
        subject: 'Your Self Studio Photo Strip ✨',
        body: [
          '<div style="font-family: Georgia, serif; color: #2a1d19; line-height: 1.6;">',
          '<h2 style="color: #8c1b23; margin-bottom: 8px;">Your Self Studio Memories</h2>',
          '<p>Thanks for stepping into <strong>Self Studio</strong>! Your photo strip, individual poses, and session video are attached in the <code>.zip</code> file below.</p>',
          '<p style="font-size: 13px; color: #6e5d56; margin-top: 20px;">Made by <a href="https://www.instagram.com/createdby_nikkii/" style="color: #8c1b23;">@createdby_nikkii</a> · <a href="https://nikkitizon.com/selfstudio" style="color: #8c1b23;">nikkitizon.com/selfstudio</a></p>',
          '</div>',
        ].join(''),
        is_html: true,
        attachment: {
          name: filename,
          mimetype: 'application/zip',
          s3key,
        },
      },
    };

    if (gmailAccount.userId) {
      execBody.user_id = gmailAccount.userId;
    }

    const execRes = await fetch(`${COMPOSIO_BASE}/v3/tools/execute/GMAIL_SEND_EMAIL`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
      },
      body: JSON.stringify(execBody),
    });

    const execData = await execRes.json().catch(() => ({}));
    if (!execRes.ok || execData?.successful === false) {
      const msg = execData?.error || execData?.message || `Composio Gmail error (${execRes.status})`;
      console.error('send-strip Composio error:', msg);
      return res.status(502).json({ error: 'Could not send email right now.' });
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('send-strip error:', err);
    return res.status(500).json({ error: 'Could not send email right now.' });
  }
}
