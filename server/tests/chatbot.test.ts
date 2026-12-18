import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createDatabase } from '../src/db/database.js';
import { seedDatabase } from '../src/db/seed.js';
import { createApp } from '../src/app.js';
import { resetRateLimits } from '../src/auth/rbac.js';
import { resetChatRateLimits } from '../src/ai/chatbot.js';

let server: http.Server;
let baseUrl = '';
const db = createDatabase(':memory:');
const prevGeminiKey = process.env.GEMINI_API_KEY;

async function reqJson(path: string, opts: { method?: string; cookie?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

async function loginCookie(email: string): Promise<string> {
  resetRateLimits();
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'compostiq2026' }),
  });
  const cookie = res.headers.get('set-cookie')?.match(/ciq_session=([^;]+)/)?.[1];
  assert.ok(cookie);
  return `ciq_session=${cookie}`;
}

describe('Phase 4: Role-Aware AI Chatbot, Fallback Mode & Permissions', () => {
  before(async () => {
    delete process.env.GEMINI_API_KEY;
    seedDatabase(db);
    const app = createApp(db);
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (prevGeminiKey !== undefined) process.env.GEMINI_API_KEY = prevGeminiKey;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  it('rejects unauthenticated requests to /api/chat', async () => {
    const res = await reqJson('/api/chat', { method: 'POST', body: { message: 'hello' } });
    assert.equal(res.status, 401);
  });

  it('uses rule-based fallback when GEMINI_API_KEY is missing and enforces role boundaries', async () => {
    resetChatRateLimits();
    const resCookie = await loginCookie('sharma302@shantiniketan.in');
    const buyerCookie = await loginCookie('aarav@greenroots.in');
    const opCookie = await loginCookie('ramesh@shantiniketan.in');

    // Resident asking to stir slot 3 -> fallback works, NO proposedAction!
    const resChat = await reqJson('/api/chat', {
      method: 'POST',
      cookie: resCookie,
      body: { message: 'Please stir slot 3' },
    });
    assert.equal(resChat.status, 200);
    assert.equal(resChat.data.label, 'AI-generated');
    assert.equal(resChat.data.mode, 'fallback');
    assert.match(String(resChat.data.reply), /Fallback mode/i);
    assert.equal(resChat.data.proposedAction, null);

    // Buyer asking about unit telemetry -> only sees marketplace info, NO internal unit slots, NO action
    const buyerChat = await reqJson('/api/chat', {
      method: 'POST',
      cookie: buyerCookie,
      body: { message: 'What compost is available and what is slot 2 temp?' },
    });
    assert.equal(buyerChat.status, 200);
    assert.equal(buyerChat.data.proposedAction, null);
    assert.doesNotMatch(String(buyerChat.data.reply), /Slot 2 \[Simulated\]/);

    // Operator asking to stir slot 3 -> receives confirmation-gated proposedAction
    const opChat = await reqJson('/api/chat', {
      method: 'POST',
      cookie: opCookie,
      body: { message: 'Stir slot 3', unitId: 'CIQ-UNIT-01' },
    });
    assert.equal(opChat.status, 200);
    const prop = opChat.data.proposedAction as { type: string; slotNumber: number; requiresConfirmation: boolean } | null;
    assert.ok(prop);
    assert.equal(prop.type, 'STIR');
    assert.equal(prop.slotNumber, 3);
    assert.equal(prop.requiresConfirmation, true);

    // Operator asking to approve harvest -> NEVER proposed
    const harvChat = await reqJson('/api/chat', {
      method: 'POST',
      cookie: opCookie,
      body: { message: 'Approve harvest for DRW-3', unitId: 'CIQ-UNIT-01' },
    });
    assert.equal(harvChat.status, 200);
    assert.equal(harvChat.data.proposedAction, null);
  });

  it('enforces per-user rate limit on /api/chat', async () => {
    resetChatRateLimits();
    const resCookie = await loginCookie('sharma302@shantiniketan.in');
    let got429 = false;
    for (let i = 0; i < 24; i++) {
      const r = await reqJson('/api/chat', {
        method: 'POST',
        cookie: resCookie,
        body: { message: 'status?' },
      });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true);
    resetChatRateLimits();
  });
});
