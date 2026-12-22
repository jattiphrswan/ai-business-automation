import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PORT = 4095;
const BASE = `http://localhost:${PORT}`;
const tmpSeed = path.resolve(import.meta.dirname, '../src/data/tmp_suite_seed.json');
const tmpDb = path.resolve(import.meta.dirname, '../src/data/tmp_suite_seed.db');

let serverProc;
let adminToken = '';
let managerToken = '';
let sarahToken = '';
let marcusToken = '';
let auditorToken = '';

const auth = (token) => (token ? { Authorization: `Bearer ${token}` } : {});

async function api(route, method = 'GET', headers = {}, body) {
  const res = await fetch(`${BASE}${route}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function loginAs(email, password) {
  const res = await api('/api/auth/login', 'POST', {}, { email, password });
  assert.equal(res.status, 200, `Expected 200 login for ${email}, got ${res.status}`);
  assert.ok(res.data.token);
  return res.data.token;
}

async function waitForHealth() {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Test API server failed to boot in time');
}

describe('FlowPilot Backend Integration Suite', () => {
  before(async () => {
    fs.writeFileSync(tmpSeed, JSON.stringify({ inquiries: [], contacts: [], audit: [] }));
    serverProc = spawn(process.execPath, ['src/server.js'], {
      cwd: path.resolve(import.meta.dirname, '..'),
      env: { ...process.env, PORT: String(PORT), DATA_FILE: './src/data/tmp_suite_seed.json', DATABASE_URL: '' },
      stdio: 'ignore',
    });
    await waitForHealth();
    adminToken = await loginAs('admin@flowpilot.ai', 'Admin@123');
    managerToken = await loginAs('manager@flowpilot.ai', 'Manager@123');
    sarahToken = await loginAs('sarah@flowpilot.ai', 'Staff@123');
    marcusToken = await loginAs('marcus@flowpilot.ai', 'Staff@123');
    auditorToken = await loginAs('auditor@flowpilot.ai', 'Audit@123');
  });

  after(async () => {
    if (serverProc) serverProc.kill();
    await new Promise((r) => setTimeout(r, 250));
    for (const file of [tmpSeed, tmpDb, `${tmpDb}-wal`, `${tmpDb}-shm`]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
  });

  it('exposes health, SQLite storage, and mailer status', async () => {
    const res = await api('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.equal(res.data.storage.engine, 'sqlite');
    assert.equal(res.data.mailer.provider, 'simulated');
  });

  it('rejects unauthenticated requests and enforces position permissions', async () => {
    const anon = await api('/api/inquiries');
    assert.equal(anon.status, 401);

    const anonDash = await api('/api/dashboard');
    assert.equal(anonDash.status, 401);

    const auditorCreate = await api('/api/inquiries', 'POST', auth(auditorToken), {
      name: 'Blocked User', email: 'b@test.com', subject: 'Hello world', message: 'Auditor should not create inquiries.',
    });
    assert.equal(auditorCreate.status, 403);

    const employeeRules = await api('/api/rules', 'PATCH', auth(sarahToken), {
      confidenceThreshold: 0.9, autoApproveLowRisk: true, slaHighPriorityHours: 2, slaNormalPriorityHours: 24, alwaysFlagCategories: ['billing'],
    });
    assert.equal(employeeRules.status, 403);
  });

  it('isolates employee data by default and allows Admin granular permission grants + logout revocation', async () => {
    // Manager creates a support ticket auto-routed to Marcus Vance (Tech Ops)
    const marcusTicket = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Marcus Support Client',
      email: 'support-client@example.com',
      subject: 'API server bug timeout error',
      message: 'We have a bug crash timeout in production API sync.',
    });
    assert.equal(marcusTicket.status, 201);
    assert.equal(marcusTicket.data.assignee, 'Marcus Vance (Tech Ops)');

    // Sarah (employee) cannot see Marcus's ticket, contacts, audit, or users
    const sarahInbox = await api('/api/inquiries', 'GET', auth(sarahToken));
    assert.equal(sarahInbox.status, 200);
    assert.equal(sarahInbox.data.some((x) => x.id === marcusTicket.data.id), false);

    const sarahPeekDraft = await api(`/api/inquiries/${marcusTicket.data.id}/draft`, 'PATCH', auth(sarahToken), {
      draft: 'Unauthorized cross-employee edit attempt',
    });
    assert.equal(sarahPeekDraft.status, 403);

    assert.equal((await api('/api/contacts', 'GET', auth(sarahToken))).status, 403);
    assert.equal((await api('/api/audit', 'GET', auth(sarahToken))).status, 403);
    assert.equal((await api('/api/webhooks', 'GET', auth(sarahToken))).status, 403);
    assert.equal((await api('/api/users', 'GET', auth(sarahToken))).status, 403);

    // Marcus CAN see his own assigned ticket
    const marcusInbox = await api('/api/inquiries', 'GET', auth(marcusToken));
    assert.equal(marcusInbox.status, 200);
    assert.equal(marcusInbox.data.some((x) => x.id === marcusTicket.data.id), true);

    // Admin grants viewAllTickets & viewContacts to Sarah
    const granted = await api('/api/users/usr-emp-sarah/permissions', 'PATCH', auth(adminToken), {
      permissions: { viewAllTickets: true, viewContacts: true },
    });
    assert.equal(granted.status, 200);
    assert.equal(granted.data.permissions.viewAllTickets, true);
    assert.equal(granted.data.permissions.viewContacts, true);

    const sarahInboxNow = await api('/api/inquiries', 'GET', auth(sarahToken));
    assert.equal(sarahInboxNow.data.some((x) => x.id === marcusTicket.data.id), true);
    assert.equal((await api('/api/contacts', 'GET', auth(sarahToken))).status, 200);

    // Admin resets Sarah back to strict employee defaults
    const reset = await api('/api/users/usr-emp-sarah/permissions', 'PATCH', auth(adminToken), {
      resetToRoleDefaults: true,
    });
    assert.equal(reset.status, 200);
    assert.equal(reset.data.permissions.viewAllTickets, false);

    // Admin creates a new employee, logs in, verifies /me, logs out -> token rejected with 401
    const createdUser = await api('/api/users', 'POST', auth(adminToken), {
      name: 'Jordan Lee',
      email: 'jordan@flowpilot.ai',
      password: 'Jordan@123',
      role: 'employee',
      title: 'Support Rep',
    });
    assert.equal(createdUser.status, 201);

    const jordanToken = await loginAs('jordan@flowpilot.ai', 'Jordan@123');
    const meBefore = await api('/api/auth/me', 'GET', auth(jordanToken));
    assert.equal(meBefore.status, 200);
    assert.equal(meBefore.data.user.email, 'jordan@flowpilot.ai');

    const loggedOut = await api('/api/auth/logout', 'POST', auth(jordanToken));
    assert.equal(loggedOut.status, 200);

    const meAfter = await api('/api/auth/me', 'GET', auth(jordanToken));
    assert.equal(meAfter.status, 401);
  });

  it('supports password change, admin password reset, session TTL expiry, and login rate limiting', async () => {
    const tempUser = await api('/api/users', 'POST', auth(adminToken), {
      name: 'Taylor Security',
      email: 'taylor@flowpilot.ai',
      password: 'StartPass!1',
      role: 'employee',
      title: 'QA Specialist',
    });
    assert.equal(tempUser.status, 201);

    const loginOne = await api('/api/auth/login', 'POST', {}, {
      email: 'taylor@flowpilot.ai',
      password: 'StartPass!1',
    });
    assert.equal(loginOne.status, 200);
    assert.ok(loginOne.data.expiresAt);
    const tokenOne = loginOne.data.token;

    const tokenTwo = await loginAs('taylor@flowpilot.ai', 'StartPass!1');

    // Wrong current password rejected
    const badChange = await api('/api/auth/change-password', 'POST', auth(tokenOne), {
      currentPassword: 'WrongPassword',
      newPassword: 'UpdatedPass!2',
    });
    assert.equal(badChange.status, 401);

    // Valid password change keeps current session (tokenOne) and revokes other sessions (tokenTwo)
    const goodChange = await api('/api/auth/change-password', 'POST', auth(tokenOne), {
      currentPassword: 'StartPass!1',
      newPassword: 'UpdatedPass!2',
    });
    assert.equal(goodChange.status, 200);
    assert.equal((await api('/api/auth/me', 'GET', auth(tokenOne))).status, 200);
    assert.equal((await api('/api/auth/me', 'GET', auth(tokenTwo))).status, 401);

    // Non-admin cannot reset another user's password
    const forbiddenReset = await api(`/api/users/${tempUser.data.id}/reset-password`, 'POST', auth(sarahToken), {
      newPassword: 'HackedPass!9',
    });
    assert.equal(forbiddenReset.status, 403);

    // Admin resets Taylor's password and revokes active sessions
    const adminReset = await api(`/api/users/${tempUser.data.id}/reset-password`, 'POST', auth(adminToken), {
      newPassword: 'AdminReset!3',
    });
    assert.equal(adminReset.status, 200);
    assert.equal((await api('/api/auth/me', 'GET', auth(tokenOne))).status, 401);

    // New password works, and expired sessions are rejected cleanly
    const loginThree = await api('/api/auth/login', 'POST', {}, {
      email: 'taylor@flowpilot.ai',
      password: 'AdminReset!3',
    });
    assert.equal(loginThree.status, 200);

    const db = new DatabaseSync(tmpDb);
    const row = db.prepare("SELECT value_json FROM settings WHERE key = 'sessions'").get();
    const sessions = JSON.parse(row.value_json).map((s) =>
      s.token === loginThree.data.token ? { ...s, expiresAt: new Date(Date.now() - 60000).toISOString() } : s
    );
    db.prepare("UPDATE settings SET value_json = ? WHERE key = 'sessions'").run(JSON.stringify(sessions));
    db.close();

    assert.equal((await api('/api/auth/me', 'GET', auth(loginThree.data.token))).status, 401);

    // Brute-force login protection triggers HTTP 429 on 5th failed attempt for same account
    for (let i = 0; i < 4; i++) {
      const failAttempt = await api('/api/auth/login', 'POST', {}, {
        email: 'taylor@flowpilot.ai',
        password: 'BadGuessPassword',
      });
      assert.equal(failAttempt.status, 401);
    }
    const lockedAttempt = await api('/api/auth/login', 'POST', {}, {
      email: 'taylor@flowpilot.ai',
      password: 'BadGuessPassword',
    });
    assert.equal(lockedAttempt.status, 429);
  });

  it('streams authenticated SSE real-time sync events and isolates private security events', async () => {
    const anonStream = await fetch(`${BASE}/api/events`);
    assert.equal(anonStream.status, 401);

    const controller = new AbortController();
    const res = await fetch(`${BASE}/api/events?token=${encodeURIComponent(sarahToken)}`, {
      signal: controller.signal,
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/event-stream/);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    async function readUntil(substring) {
      const deadline = Date.now() + 3000;
      while (!buffer.includes(substring)) {
        if (Date.now() > deadline) throw new Error(`Timed out waiting for "${substring}" in SSE stream: ${buffer}`);
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
      }
    }

    try {
      await readUntil('event: connected');

      // Marcus permission update should NOT leak to Sarah's stream
      await api('/api/users/usr-emp-marcus/permissions', 'PATCH', auth(adminToken), {
        permissions: { exportCsv: true },
      });
      await api('/api/users/usr-emp-marcus/permissions', 'PATCH', auth(adminToken), {
        resetToRoleDefaults: true,
      });

      // Inquiry mutation triggers general sync event
      await api('/api/inquiries', 'POST', auth(managerToken), {
        name: 'Realtime Client',
        email: 'realtime@test.io',
        subject: 'Live sync check',
        message: 'Confirming SSE broadcasts inquiries_updated cleanly.',
      });

      await readUntil('inquiries_updated');
      assert.equal(buffer.includes('usr-emp-marcus'), false);
    } finally {
      controller.abort();
      await reader.cancel().catch(() => {});
    }
  });

  it('handles full inquiry -> edit variables -> approve -> mail dispatch flow', async () => {
    const created = await api('/api/inquiries', 'POST', auth(sarahToken), {
      name: 'Ada Lovelace',
      email: 'ada@analytical.io',
      subject: 'Urgent refund request',
      message: 'Please process an urgent billing refund for our team account.',
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.status, 'pending_approval');

    const regenerated = await api(`/api/inquiries/${created.data.id}/regenerate`, 'POST', auth(sarahToken), {
      tone: 'empathetic',
    });
    assert.equal(regenerated.status, 200);
    assert.equal(regenerated.data.classification.method, 'rules-empathetic');

    const auditorRegen = await api(`/api/inquiries/${created.data.id}/regenerate`, 'POST', auth(auditorToken), {
      tone: 'concise',
    });
    assert.equal(auditorRegen.status, 403);

    const edited = await api(`/api/inquiries/${created.data.id}/draft`, 'PATCH', auth(sarahToken), {
      draft: 'Hi {{name}}, refund for {{subject}} [{{refId}}] in {{category}} is approved.',
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.isEdited, true);

    const employeeApprove = await api(`/api/approvals/${created.data.id}/approve`, 'POST', auth(sarahToken), {});
    assert.equal(employeeApprove.status, 403);

    const mgrApprove = await api(`/api/approvals/${created.data.id}/approve`, 'POST', auth(managerToken), {});
    assert.equal(mgrApprove.status, 200);
    assert.equal(mgrApprove.data.status, 'approved');

    const sent = await api(`/api/inquiries/${created.data.id}/send`, 'POST', auth(managerToken), {});
    assert.equal(sent.status, 200);
    assert.equal(sent.data.status, 'sent');
    assert.equal(sent.data.delivery.provider, 'simulated');
    assert.equal(sent.data.thread.length, 2);
    assert.equal(sent.data.thread[0].sender, 'customer');
    assert.equal(sent.data.thread[1].sender, 'agent');
    assert.match(sent.data.draft, /Ada Lovelace/);
    assert.match(sent.data.draft, new RegExp(created.data.id.slice(0, 8)));
  });

  it('supports multi-turn customer follow-up replies via UI endpoint and threaded webhooks', async () => {
    const ticket = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Threaded User',
      email: 'thread@example.com',
      subject: 'Account access question',
      message: 'How do I enable 2FA for my team?',
    });
    assert.equal(ticket.status, 201);
    assert.equal(ticket.data.thread.length, 1);

    // Default assignee for account category is Priya Patel (Support); employee Sarah cannot post reply on Priya's ticket
    assert.equal(ticket.data.assignee, 'Priya Patel (Support)');
    const sarahBlocked = await api(`/api/inquiries/${ticket.data.id}/reply`, 'POST', auth(sarahToken), {
      message: 'Should be blocked by ticket scope isolation.',
    });
    assert.equal(sarahBlocked.status, 403);

    // Auditor cannot post follow-up reply
    const auditorBlocked = await api(`/api/inquiries/${ticket.data.id}/reply`, 'POST', auth(auditorToken), {
      message: 'Auditors are read-only.',
    });
    assert.equal(auditorBlocked.status, 403);

    // Approve & send initial draft -> turn count becomes 2
    const approved = await api(`/api/approvals/${ticket.data.id}/approve`, 'POST', auth(managerToken), {});
    assert.equal(approved.status, 200);
    const sent = await api(`/api/inquiries/${ticket.data.id}/send`, 'POST', auth(managerToken), {});
    assert.equal(sent.status, 200);
    assert.equal(sent.data.thread.length, 2);

    // Customer follow-up reply reopens ticket with fresh AI draft and 3 turns
    const followUp = await api(`/api/inquiries/${ticket.data.id}/reply`, 'POST', auth(managerToken), {
      message: 'Wait — this is urgent, we also need an invoice refund!',
    });
    assert.equal(followUp.status, 201);
    assert.equal(followUp.data.thread.length, 3);
    assert.equal(followUp.data.thread[2].sender, 'customer');
    assert.equal(followUp.data.status, 'pending_approval');

    // Threaded inbound webhook reply appends 4th turn
    const whInfo = await api('/api/webhooks', 'GET', auth(adminToken));
    const whReply = await api('/api/webhooks/incoming', 'POST', { 'x-webhook-token': whInfo.data.token }, {
      inquiryId: ticket.data.id,
      message: 'Customer attached billing receipt screenshot in reply.',
    });
    assert.equal(whReply.status, 201);
    assert.equal(whReply.data.threaded, true);
    assert.equal(whReply.data.turnCount, 4);

    const fetched = await api('/api/inquiries', 'GET', auth(managerToken));
    const persisted = fetched.data.find((x) => x.id === ticket.data.id);
    assert.equal(persisted.thread.length, 4);
  });

  it('processes bulk approve and bulk send atomically', async () => {
    const one = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Grace Hopper', email: 'grace@navy.mil', subject: 'Urgent outage report', message: 'System outage needs immediate review asap.',
    });
    assert.equal(one.data.status, 'pending_approval');

    const bulkApprove = await api('/api/inquiries/bulk', 'POST', auth(managerToken), {
      ids: [one.data.id], action: 'approve',
    });
    assert.equal(bulkApprove.status, 200);
    assert.equal(bulkApprove.data.processedCount, 1);

    const bulkSend = await api('/api/inquiries/bulk', 'POST', auth(managerToken), {
      ids: [one.data.id], action: 'send',
    });
    assert.equal(bulkSend.status, 200);
    assert.equal(bulkSend.data.processedCount, 1);
  });

  it('authenticates webhooks, logs errors, and rotates secrets', async () => {
    const whInfo = await api('/api/webhooks', 'GET', auth(adminToken));
    assert.equal(whInfo.status, 200);

    const unauthorized = await api('/api/webhooks/incoming', 'POST', { 'x-webhook-token': 'invalid' }, {
      name: 'Bad', email: 'bad@test.io', subject: 'Bad hook', message: 'Should be rejected.',
    });
    assert.equal(unauthorized.status, 401);

    const ingested = await api('/api/webhooks/incoming', 'POST', { 'x-webhook-token': whInfo.data.token }, {
      senderName: 'Stripe Hook', from: 'stripe@billing.io', topic: 'Chargeback alert', body: 'Urgent chargeback event opened today.',
    });
    assert.equal(ingested.status, 201);
    assert.equal(ingested.data.ok, true);

    const rotated = await api('/api/webhooks/rotate', 'POST', auth(adminToken));
    assert.equal(rotated.status, 200);
    assert.ok(rotated.data.token.startsWith('fp_wh_'));

    const oldRejected = await api('/api/webhooks/incoming', 'POST', { 'x-webhook-token': whInfo.data.token }, {
      name: 'Old', email: 'old@test.io', subject: 'Old token', message: 'Must fail with old token.',
    });
    assert.equal(oldRejected.status, 401);
  });

  it('delivers outbound Slack/Discord team alerts on escalation and test trigger', async () => {
    const received = [];
    const receiver = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        received.push(JSON.parse(body));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
    });

    await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    const { port } = receiver.address();

    try {
      const empAttempt = await api('/api/alerts', 'PATCH', auth(sarahToken), {
        enabled: true, provider: 'slack', webhookUrl: `http://127.0.0.1:${port}/hook`,
        notifyOnHighPriority: true, notifyOnEscalation: true, notifyOnDispatch: false,
      });
      assert.equal(empAttempt.status, 403);

      const saved = await api('/api/alerts', 'PATCH', auth(adminToken), {
        enabled: true, provider: 'slack', webhookUrl: `http://127.0.0.1:${port}/hook`,
        notifyOnHighPriority: true, notifyOnEscalation: true, notifyOnDispatch: false,
      });
      assert.equal(saved.status, 200);

      const testRes = await api('/api/alerts/test', 'POST', auth(adminToken), {});
      assert.equal(testRes.status, 200);
      assert.equal(testRes.data.ok, true);

      await api('/api/inquiries', 'POST', auth(sarahToken), {
        name: 'Alert Trigger', email: 'alert@test.io', subject: 'Urgent outage', message: 'Production outage urgent asap.',
      });

      assert.equal(received.length, 2);
      assert.match(received[0].text, /FlowPilot Test Alert/);
      assert.match(received[1].text, /FlowPilot Escalation Required/);
    } finally {
      await new Promise((resolve) => receiver.close(resolve));
    }
  });

  it('assigns ticket ownership and stores private internal team notes', async () => {
    const created = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Linus Torvalds', email: 'linus@kernel.org', subject: 'Login 2FA question', message: 'Need help resetting my account hardware key.',
    });
    assert.equal(created.status, 201);

    const assigned = await api(`/api/inquiries/${created.data.id}/assign`, 'PATCH', auth(managerToken), {
      assignee: 'Sarah Chen (Billing)',
    });
    assert.equal(assigned.status, 200);
    assert.equal(assigned.data.assignee, 'Sarah Chen (Billing)');

    const noted = await api(`/api/inquiries/${created.data.id}/notes`, 'POST', auth(managerToken), {
      text: 'Verified customer domain ownership in CRM.',
    });
    assert.equal(noted.status, 201);
    assert.equal(noted.data.notes.length, 1);
    assert.equal(noted.data.notes[0].author, 'Operations Manager');

    const auditorNote = await api(`/api/inquiries/${created.data.id}/notes`, 'POST', auth(auditorToken), {
      text: 'Should be blocked.',
    });
    assert.equal(auditorNote.status, 403);
  });

  it('auto-routes new inquiries by category and supports bulk assignment', async () => {
    const billing = await api('/api/inquiries', 'POST', auth(sarahToken), {
      name: 'Auto Route Customer', email: 'route@test.io', subject: 'Invoice copy please', message: 'Can you send me the March billing invoice copy?',
    });
    assert.equal(billing.status, 201);
    assert.equal(billing.data.classification.category, 'billing');
    assert.equal(billing.data.assignee, 'Sarah Chen (Billing)');

    const bulkAssign = await api('/api/inquiries/bulk', 'POST', auth(managerToken), {
      ids: [billing.data.id], action: 'assign', assignee: 'Marcus Vance (Tech Ops)',
    });
    assert.equal(bulkAssign.status, 200);
    assert.equal(bulkAssign.data.processedCount, 1);

    const list = await api('/api/inquiries', 'GET', auth(managerToken));
    const updated = list.data.find((x) => x.id === billing.data.id);
    assert.equal(updated.assignee, 'Marcus Vance (Tech Ops)');
  });

  it('archives and restores tickets singly and in bulk while updating metrics', async () => {
    const created = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Archive Tester', email: 'arch@test.io', subject: 'Completed question', message: 'Thanks for resolving this question quickly.',
    });
    assert.equal(created.status, 201);

    const beforeDash = await api('/api/dashboard', 'GET', auth(managerToken));
    const auditorArchive = await api(`/api/inquiries/${created.data.id}/archive`, 'PATCH', auth(auditorToken), {
      archived: true,
    });
    assert.equal(auditorArchive.status, 403);

    const archived = await api(`/api/inquiries/${created.data.id}/archive`, 'PATCH', auth(managerToken), {
      archived: true,
    });
    assert.equal(archived.status, 200);
    assert.ok(archived.data.archivedAt);

    const afterArchDash = await api('/api/dashboard', 'GET', auth(managerToken));
    assert.equal(afterArchDash.data.total, beforeDash.data.total - 1);
    assert.equal(afterArchDash.data.archived, beforeDash.data.archived + 1);

    const restored = await api('/api/inquiries/bulk', 'POST', auth(managerToken), {
      ids: [created.data.id], action: 'restore',
    });
    assert.equal(restored.status, 200);
    assert.equal(restored.data.processedCount, 1);

    const afterRestoreDash = await api('/api/dashboard', 'GET', auth(managerToken));
    assert.equal(afterRestoreDash.data.total, beforeDash.data.total);
  });

  it('creates and deletes custom quick response templates with RBAC enforcement', async () => {
    const initial = await api('/api/templates', 'GET', auth(sarahToken));
    assert.equal(initial.status, 200);
    assert.ok(initial.data.length >= 5);

    const auditorCreate = await api('/api/templates', 'POST', auth(auditorToken), {
      name: 'Blocked', category: 'general', text: 'Auditors cannot create templates.',
    });
    assert.equal(auditorCreate.status, 403);

    const empCreated = await api('/api/templates', 'POST', auth(sarahToken), {
      name: 'SSO Help', category: 'account', text: 'Hi {{name}}, please share your IdP metadata XML.',
    });
    assert.equal(empCreated.status, 201);
    const createdItem = empCreated.data.find((t) => t.name === 'SSO Help');
    assert.ok(createdItem);

    const empDelete = await api(`/api/templates/${createdItem.id}`, 'DELETE', auth(sarahToken));
    assert.equal(empDelete.status, 403);

    const mgrDelete = await api(`/api/templates/${createdItem.id}`, 'DELETE', auth(managerToken));
    assert.equal(mgrDelete.status, 200);
    assert.equal(mgrDelete.data.some((t) => t.id === createdItem.id), false);
  });

  it('detects SLA breaches and dispatches sweep alert when overdue tickets exist', async () => {
    const overdue = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Overdue Client', email: 'sla@test.io', subject: 'Urgent production timeout', message: 'Production gateway outage urgent asap.',
    });
    assert.equal(overdue.status, 201);

    // Backdate sla_deadline directly in SQLite to simulate a breached ticket
    const db = new DatabaseSync(tmpDb);
    const pastDeadline = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
    db.prepare('UPDATE inquiries SET sla_deadline = ? WHERE id = ?').run(pastDeadline, overdue.data.id);
    db.close();

    const breaches = await api('/api/sla/breaches', 'GET', auth(managerToken));
    assert.equal(breaches.status, 200);
    assert.ok(breaches.data.breachedCount >= 1);
    assert.ok(breaches.data.breachedInquiries.some((x) => x.id === overdue.data.id));

    const auditorScan = await api('/api/sla/scan', 'POST', auth(auditorToken));
    assert.equal(auditorScan.status, 403);

    const received = [];
    const receiver = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        received.push(JSON.parse(body));
        res.writeHead(200);
        res.end('ok');
      });
    });
    await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    const { port } = receiver.address();

    try {
      await api('/api/alerts', 'PATCH', auth(adminToken), {
        enabled: true, provider: 'slack', webhookUrl: `http://127.0.0.1:${port}/sla`,
        notifyOnHighPriority: true, notifyOnEscalation: true, notifyOnDispatch: false,
      });

      const scan = await api('/api/sla/scan', 'POST', auth(managerToken));
      assert.equal(scan.status, 200);
      assert.equal(scan.data.alertDispatched, true);
      assert.equal(received.length, 1);
      assert.match(received[0].text, /FlowPilot SLA Breach Alert/);
    } finally {
      await new Promise((resolve) => receiver.close(resolve));
    }
  });

  it('updates CRM contact tier to VIP and auto-escalates future routine tickets', async () => {
    const contacts = await api('/api/contacts', 'GET', auth(managerToken));
    const target = contacts.data.find((c) => c.email === 'ada@analytical.io');
    assert.ok(target);

    const auditorEdit = await api(`/api/contacts/${target.id}`, 'PATCH', auth(auditorToken), {
      tier: 'vip',
    });
    assert.equal(auditorEdit.status, 403);

    const upgraded = await api(`/api/contacts/${target.id}`, 'PATCH', auth(managerToken), {
      tier: 'vip',
      company: 'Analytical Engine Ltd',
      notes: 'Annual enterprise contract',
    });
    assert.equal(upgraded.status, 200);
    assert.equal(upgraded.data.tier, 'vip');
    assert.equal(upgraded.data.company, 'Analytical Engine Ltd');

    // Routine non-urgent message from a VIP contact should auto-escalate to high priority & approval queue
    const vipTicket = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Ada Lovelace',
      email: 'ada@analytical.io',
      subject: 'Quick general question',
      message: 'Just checking on our account onboarding checklist for next week.',
    });
    assert.equal(vipTicket.status, 201);
    assert.equal(vipTicket.data.classification.priority, 'high');
    assert.equal(vipTicket.data.status, 'pending_approval');
  });

  it('filters audit trail events by type, actor role, and search query', async () => {
    const byType = await api('/api/audit?type=contact_updated', 'GET', auth(auditorToken));
    assert.equal(byType.status, 200);
    assert.ok(byType.data.length >= 1);
    assert.ok(byType.data.every((entry) => entry.type === 'contact_updated'));

    const byRoleAndQuery = await api('/api/audit?type=contact_updated&role=manager&q=ada@analytical.io', 'GET', auth(auditorToken));
    assert.equal(byRoleAndQuery.status, 200);
    assert.ok(byRoleAndQuery.data.length >= 1);

    const noMatch = await api('/api/audit?role=auditor&q=nonexistent_xyz_999', 'GET', auth(auditorToken));
    assert.equal(noMatch.status, 200);
    assert.equal(noMatch.data.length, 0);
  });

  it('verifies outbound mailer transport and scheduled SLA monitor background sweeps', async () => {
    const empVerify = await api('/api/mailer/verify', 'POST', auth(sarahToken), {});
    assert.equal(empVerify.status, 403);

    const badEmail = await api('/api/mailer/verify', 'POST', auth(adminToken), { testEmail: 'not-an-email' });
    assert.equal(badEmail.status, 400);

    const verified = await api('/api/mailer/verify', 'POST', auth(adminToken), {
      testEmail: 'qa@flowpilot.ai',
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.data.ok, true);
    assert.equal(verified.data.provider, 'simulated');
    assert.equal(verified.data.testDelivery.recipient, 'qa@flowpilot.ai');
    assert.ok(verified.data.testDelivery.messageId.startsWith('sim_'));

    const updatedRules = await api('/api/rules', 'PATCH', auth(managerToken), {
      confidenceThreshold: 0.85,
      autoApproveLowRisk: true,
      slaHighPriorityHours: 2,
      slaNormalPriorityHours: 24,
      alwaysFlagCategories: ['billing'],
      autoRouteByCategory: true,
      autoSlaMonitorEnabled: true,
      slaCheckIntervalMinutes: 3,
      categoryRoutes: {
        billing: 'Sarah Chen (Billing)',
        support: 'Marcus Vance (Tech Ops)',
        sales: 'Lead Supervisor',
        account: 'Priya Patel (Support)',
        general: '',
      },
    });
    assert.equal(updatedRules.status, 200);
    assert.equal(updatedRules.data.slaCheckIntervalMinutes, 3);

    const breaches = await api('/api/sla/breaches', 'GET', auth(managerToken));
    assert.equal(breaches.status, 200);
    assert.equal(breaches.data.monitor.enabled, true);
    assert.equal(breaches.data.monitor.intervalMinutes, 3);

    // Verify fast background scheduled sweep runs automatically via SLA_SCAN_INTERVAL_MS
    const schedPort = 4096;
    const schedBase = `http://localhost:${schedPort}`;
    const schedSeed = path.resolve(import.meta.dirname, '../src/data/tmp_sched_seed.json');
    const schedDb = path.resolve(import.meta.dirname, '../src/data/tmp_sched_seed.db');
    fs.writeFileSync(schedSeed, JSON.stringify({
      inquiries: [{
        id: 'overdue-sched-1',
        name: 'Cron Watcher',
        email: 'cron@test.io',
        subject: 'Urgent overdue ticket',
        message: 'Urgent production issue needing attention.',
        channel: 'web_form',
        contactId: 'c1',
        classification: { category: 'support', priority: 'high', requiresApproval: true, confidence: 0.75, method: 'rules-engine' },
        draft: 'Draft pending',
        status: 'pending_approval',
        slaTargetHours: 1,
        slaDeadline: new Date(Date.now() - 2 * 3600 * 1000).toISOString(),
        createdAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
        updatedAt: new Date().toISOString(),
      }],
      contacts: [],
      audit: [],
    }));
    const schedProc = spawn(process.execPath, ['src/server.js'], {
      cwd: path.resolve(import.meta.dirname, '..'),
      env: {
        ...process.env,
        PORT: String(schedPort),
        DATA_FILE: './src/data/tmp_sched_seed.json',
        DATABASE_URL: '',
        SLA_SCAN_INTERVAL_MS: '120',
      },
      stdio: 'ignore',
    });

    try {
      for (let i = 0; i < 30; i++) {
        try {
          const h = await fetch(`${schedBase}/api/health`);
          if (h.ok) break;
        } catch {
          // waiting for boot
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      const loginRes = await fetch(`${schedBase}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@flowpilot.ai', password: 'Admin@123' }),
      }).then((r) => r.json());

      let autoScanFound = false;
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const auditRes = await fetch(`${schedBase}/api/audit?type=sla_auto_scan`, {
          headers: { Authorization: `Bearer ${loginRes.token}` },
        }).then((r) => r.json());
        if (Array.isArray(auditRes) && auditRes.length >= 1) {
          autoScanFound = true;
          break;
        }
      }
      assert.equal(autoScanFound, true);
    } finally {
      schedProc.kill();
      await new Promise((r) => setTimeout(r, 200));
      for (const file of [schedSeed, schedDb, `${schedDb}-wal`, `${schedDb}-shm`]) {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      }
    }
  });

  it('manages knowledge base policies and grounds AI drafts automatically', async () => {
    const initial = await api('/api/knowledge', 'GET', auth(sarahToken));
    assert.equal(initial.status, 200);
    assert.ok(initial.data.length >= 4);

    const auditorAdd = await api('/api/knowledge', 'POST', auth(auditorToken), {
      title: 'Blocked KB', category: 'general', keywords: ['blocked'], content: 'Auditors have read-only access.',
    });
    assert.equal(auditorAdd.status, 403);

    const createdKb = await api('/api/knowledge', 'POST', auth(sarahToken), {
      title: 'SAML SSO Configuration Guide',
      category: 'account',
      keywords: ['saml', 'idp', 'okta'],
      content: 'Upload your IdP metadata XML under Workspace Security -> Single Sign-On and verify the ACS URL.',
    });
    assert.equal(createdKb.status, 201);
    const addedArticle = createdKb.data.find((k) => k.title === 'SAML SSO Configuration Guide');
    assert.ok(addedArticle);

    const groundedTicket = await api('/api/inquiries', 'POST', auth(sarahToken), {
      name: 'Okta Admin',
      email: 'sso@enterprise.io',
      subject: 'Need SAML SSO IdP setup steps',
      message: 'Where do we upload our Okta SAML metadata XML to enable SSO login?',
    });
    assert.equal(groundedTicket.status, 201);
    assert.ok(Array.isArray(groundedTicket.data.classification.matchedArticles));
    assert.equal(groundedTicket.data.classification.matchedArticles[0].id, addedArticle.id);
    assert.match(groundedTicket.data.draft, /IdP metadata XML/);

    const empDel = await api(`/api/knowledge/${addedArticle.id}`, 'DELETE', auth(sarahToken));
    assert.equal(empDel.status, 403);

    const mgrDel = await api(`/api/knowledge/${addedArticle.id}`, 'DELETE', auth(managerToken));
    assert.equal(mgrDel.status, 200);
    assert.equal(mgrDel.data.some((k) => k.id === addedArticle.id), false);
  });

  it('evaluates conditional automation playbooks on intake, upgrades CRM tier, and tracks hit counts', async () => {
    const initial = await api('/api/playbooks', 'GET', auth(managerToken));
    assert.equal(initial.status, 200);
    assert.ok(initial.data.length >= 2);

    const empCreate = await api('/api/playbooks', 'POST', auth(sarahToken), {
      name: 'Blocked Playbook',
      matchField: 'text',
      matchOperator: 'contains',
      matchValue: 'test',
      actions: {},
    });
    assert.equal(empCreate.status, 403);

    const created = await api('/api/playbooks', 'POST', auth(managerToken), {
      name: 'VIP Partner Routing',
      enabled: true,
      matchField: 'email_domain',
      matchOperator: 'equals',
      matchValue: 'partner.co',
      actions: {
        setPriority: 'high',
        forceApproval: true,
        assignTo: 'Marcus Vance (Tech Ops)',
        upgradeContactTier: 'vip',
        addNote: 'Auto-prioritized strategic partner',
      },
    });
    assert.equal(created.status, 201);
    const pb = created.data.find((p) => p.name === 'VIP Partner Routing');
    assert.ok(pb);

    const partnerTicket = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Alex Partner',
      email: 'alex@partner.co',
      subject: 'Monthly check-in',
      message: 'Quick general status check on our deployment schedule.',
    });
    assert.equal(partnerTicket.status, 201);
    assert.equal(partnerTicket.data.classification.priority, 'high');
    assert.equal(partnerTicket.data.status, 'pending_approval');
    assert.equal(partnerTicket.data.assignee, 'Marcus Vance (Tech Ops)');
    assert.equal(partnerTicket.data.notes[0].role, 'automation');
    assert.equal(partnerTicket.data.classification.matchedPlaybooks[0].id, pb.id);

    const contacts = await api('/api/contacts', 'GET', auth(managerToken));
    const partnerContact = contacts.data.find((c) => c.email === 'alex@partner.co');
    assert.equal(partnerContact.tier, 'vip');

    const toggled = await api(`/api/playbooks/${pb.id}`, 'PATCH', auth(managerToken), { enabled: false });
    assert.equal(toggled.status, 200);
    const updatedPb = toggled.data.find((p) => p.id === pb.id);
    assert.equal(updatedPb.enabled, false);
    assert.equal(updatedPb.hitCount, 1);

    const deleted = await api(`/api/playbooks/${pb.id}`, 'DELETE', auth(managerToken));
    assert.equal(deleted.status, 200);
    assert.equal(deleted.data.some((p) => p.id === pb.id), false);
  });

  it('supports Customer Self-Service Portal submission, redacted lookup, and reply syncing', async () => {
    const submitted = await api('/api/public/inquiries', 'POST', {}, {
      name: 'Taylor Customer',
      email: 'taylor@acme-client.com',
      subject: 'SSO login redirect issue',
      message: 'Our team gets a 400 error when redirecting back from Okta SSO.',
    });
    assert.equal(submitted.status, 201);
    assert.ok(submitted.data.id);
    assert.equal(submitted.data.refId.length, 8);
    assert.equal(submitted.data.draft, undefined);
    assert.equal(submitted.data.notes, undefined);
    assert.equal(submitted.data.assignee, undefined);
    assert.equal(submitted.data.confidence, undefined);
    assert.equal(submitted.data.thread.length, 1);

    const wrongEmail = await api(
      `/api/public/tickets/lookup?email=${encodeURIComponent('wrong@acme-client.com')}&ref=${submitted.data.refId}`,
    );
    assert.equal(wrongEmail.status, 404);

    const wrongRef = await api(
      `/api/public/tickets/lookup?email=${encodeURIComponent('taylor@acme-client.com')}&ref=DEAD1234`,
    );
    assert.equal(wrongRef.status, 404);

    const noted = await api(`/api/inquiries/${submitted.data.id}/notes`, 'POST', auth(managerToken), {
      text: 'Internal check — verify Okta metadata URL before replying.',
    });
    assert.equal(noted.status, 201);

    const lookedUp = await api(
      `/api/public/tickets/lookup?email=${encodeURIComponent('taylor@acme-client.com')}&ref=${encodeURIComponent(`#${submitted.data.refId}`)}`,
    );
    assert.equal(lookedUp.status, 200);
    assert.equal(lookedUp.data.id, submitted.data.id);
    assert.equal(lookedUp.data.draft, undefined);
    assert.equal(lookedUp.data.notes, undefined);
    assert.equal(lookedUp.data.assignee, undefined);
    assert.equal(lookedUp.data.thread.some((t) => String(t.body || '').includes('Okta metadata URL')), false);

    const replied = await api('/api/public/tickets/reply', 'POST', {}, {
      email: 'taylor@acme-client.com',
      ref: submitted.data.refId,
      message: 'Attaching the screenshot — the error code is AADSTS50011.',
    });
    assert.equal(replied.status, 201);
    assert.equal(replied.data.thread.length, 2);
    assert.match(replied.data.thread[1].body, /AADSTS50011/);

    const staffList = await api('/api/inquiries', 'GET', auth(managerToken));
    assert.equal(staffList.status, 200);
    const syncedTicket = staffList.data.find((item) => item.id === submitted.data.id);
    assert.ok(syncedTicket);
    assert.equal(syncedTicket.thread.length, 2);
    assert.equal(syncedTicket.notes.length, 1);
  });

  it('collects portal CSAT ratings after dispatch, exposes dashboard CSAT metrics, and enforces RBAC + formula-safe CSV exports', async () => {
    const portalTicket = await api('/api/public/inquiries', 'POST', {}, {
      name: '=CSVInjectUser',
      email: 'csat@enterprise.co',
      subject: '+FormulaSubject Check',
      message: 'General question about workspace billing permissions.',
    });
    assert.equal(portalTicket.status, 201);
    assert.equal(portalTicket.data.canRate, false);

    // Cannot rate before agent response exists
    const earlyRate = await api('/api/public/tickets/rate', 'POST', {}, {
      email: 'csat@enterprise.co',
      ref: portalTicket.data.refId,
      rating: 5,
    });
    assert.equal(earlyRate.status, 400);

    // Invalid score rejected
    const invalidRate = await api('/api/public/tickets/rate', 'POST', {}, {
      email: 'csat@enterprise.co',
      ref: portalTicket.data.refId,
      rating: 6,
    });
    assert.equal(invalidRate.status, 400);

    // Manager approves and sends an agent reply so ticket becomes eligible for CSAT feedback
    const approved = await api(`/api/approvals/${portalTicket.data.id}/approve`, 'POST', auth(managerToken));
    assert.equal(approved.status, 200);
    const sent = await api(`/api/inquiries/${portalTicket.data.id}/send`, 'POST', auth(managerToken));
    assert.equal(sent.status, 200);

    const readyLookup = await api(
      `/api/public/tickets/lookup?email=${encodeURIComponent('csat@enterprise.co')}&ref=${portalTicket.data.refId}`,
    );
    assert.equal(readyLookup.status, 200);
    assert.equal(readyLookup.data.canRate, true);

    const rated = await api('/api/public/tickets/rate', 'POST', {}, {
      email: 'csat@enterprise.co',
      ref: portalTicket.data.refId,
      rating: 5,
      comment: 'Super clear turnaround!',
    });
    assert.equal(rated.status, 200);
    assert.equal(rated.data.csat.rating, 5);
    assert.equal(rated.data.csat.comment, 'Super clear turnaround!');

    const dash = await api('/api/dashboard', 'GET', auth(managerToken));
    assert.equal(dash.status, 200);
    assert.ok(dash.data.csat.count >= 1);
    assert.equal(dash.data.csat.average, 5);
    assert.equal(dash.data.csat.positiveRate, 100);

    // Employee without exportCsv permission is rejected
    const sarahDenied = await fetch(`${BASE}/api/export/inquiries.csv`, { headers: auth(sarahToken) });
    assert.equal(sarahDenied.status, 403);

    // Manager exports inquiries CSV and formula prefixes (= / +) are neutralized with leading apostrophe
    const csvRes = await fetch(`${BASE}/api/export/inquiries.csv`, { headers: auth(managerToken) });
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type') || '', /text\/csv/);
    const csvText = await csvRes.text();
    assert.match(csvText, /'=CSVInjectUser/);
    assert.match(csvText, /'\+FormulaSubject Check/);
    assert.match(csvText, /Super clear turnaround!/);

    // Audit CSV requires both exportCsv and viewAudit
    const sarahAuditCsv = await fetch(`${BASE}/api/export/audit.csv`, { headers: auth(sarahToken) });
    assert.equal(sarahAuditCsv.status, 403);

    const auditCsvRes = await fetch(`${BASE}/api/export/audit.csv`, { headers: auth(auditorToken) });
    assert.equal(auditCsvRes.status, 200);
    const auditCsvText = await auditCsvRes.text();
    assert.match(auditCsvText, /ticket_rated/);
    assert.match(auditCsvText, /export_downloaded/);
  });

  it('reports active session counts, revokes target user sessions cleanly, and auto-balances unassigned tickets', async () => {
    // Log in a dedicated Sarah session to test Admin remote session revocation
    const tempSarahToken = await loginAs('sarah@flowpilot.ai', 'Staff@123');
    const beforeUsers = await api('/api/users', 'GET', auth(adminToken));
    assert.equal(beforeUsers.status, 200);
    const adminRec = beforeUsers.data.find((u) => u.email === 'admin@flowpilot.ai');
    const sarahRec = beforeUsers.data.find((u) => u.email === 'sarah@flowpilot.ai');
    assert.ok(sarahRec.activeSessions >= 1);

    // Self-revocation via admin endpoint must be blocked
    const selfRevoke = await api(`/api/users/${adminRec.id}/revoke-sessions`, 'POST', auth(adminToken));
    assert.equal(selfRevoke.status, 400);

    // Admin revokes Sarah's active sessions
    const revoked = await api(`/api/users/${sarahRec.id}/revoke-sessions`, 'POST', auth(adminToken));
    assert.equal(revoked.status, 200);
    assert.ok(revoked.data.revokedCount >= 1);
    assert.equal(revoked.data.activeSessions, 0);

    const revokedCheck = await api('/api/auth/me', 'GET', auth(tempSarahToken));
    assert.equal(revokedCheck.status, 401);

    // Re-login Sarah so shared token stays valid if needed
    sarahToken = await loginAs('sarah@flowpilot.ai', 'Staff@123');

    // Employee without viewAllTickets cannot trigger global rebalance
    const sarahRebalance = await api('/api/inquiries/rebalance', 'POST', auth(sarahToken));
    assert.equal(sarahRebalance.status, 403);

    // Create two tickets and ensure both are unassigned before least-loaded balancing
    const t1 = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Balance Client A',
      email: 'balance-a@example.com',
      subject: 'General inquiry A',
      message: 'General question about team seats.',
    });
    const t2 = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Balance Client B',
      email: 'balance-b@example.com',
      subject: 'General inquiry B',
      message: 'General question about annual invoicing.',
    });
    const clearAssign = await api('/api/inquiries/bulk', 'POST', auth(managerToken), {
      ids: [t1.data.id, t2.data.id],
      action: 'assign',
      assignee: '',
    });
    assert.equal(clearAssign.status, 200);

    const balanced = await api('/api/inquiries/rebalance', 'POST', auth(managerToken));
    assert.equal(balanced.status, 200);
    assert.ok(balanced.data.assignedCount >= 2);
    assert.ok(balanced.data.assignments.every((a) => Boolean(a.assignee)));

    const audit = await api('/api/audit?type=bulk_rebalanced', 'GET', auth(auditorToken));
    assert.equal(audit.status, 200);
    assert.ok(audit.data.length >= 1);
  });

  it('merges duplicate customer tickets cleanly and redirects portal lookup to canonical thread', async () => {
    const primary = await api('/api/public/inquiries', 'POST', {}, {
      name: 'Duplicate Sender',
      email: 'dup-merge@client.io',
      subject: 'Primary webhook configuration issue',
      message: 'Webhook verification returns 401 on production.',
    });
    assert.equal(primary.status, 201);

    const duplicate = await api('/api/public/inquiries', 'POST', {}, {
      name: 'Duplicate Sender',
      email: 'dup-merge@client.io',
      subject: 'Duplicate follow-up on webhook 401',
      message: 'Also seeing HTTP 401 in staging environment.',
    });
    assert.equal(duplicate.status, 201);

    // Self-merge and Auditor merge denied
    const selfMerge = await api(`/api/inquiries/${primary.data.id}/merge`, 'POST', auth(managerToken), {
      sourceId: primary.data.id,
    });
    assert.equal(selfMerge.status, 400);

    const auditorMerge = await api(`/api/inquiries/${primary.data.id}/merge`, 'POST', auth(auditorToken), {
      sourceId: duplicate.data.id,
    });
    assert.equal(auditorMerge.status, 403);

    // Manager adds an internal note on duplicate ticket before merging
    const dupNote = await api(`/api/inquiries/${duplicate.data.id}/notes`, 'POST', auth(managerToken), {
      text: 'Staging secret rotated last night.',
    });
    assert.equal(dupNote.status, 201);

    const merged = await api(`/api/inquiries/${primary.data.id}/merge`, 'POST', auth(managerToken), {
      sourceId: duplicate.data.id,
    });
    assert.equal(merged.status, 200);
    assert.equal(merged.data.target.thread.length, 2);
    assert.match(merged.data.target.thread[1].body, /Merged #/);
    assert.equal(merged.data.target.notes.length, 2);
    assert.ok(merged.data.source.archivedAt);
    assert.equal(merged.data.source.status, 'rejected');
    assert.match(merged.data.source.decisionReason, /^Merged into #/);

    // Second merge attempt on already archived duplicate must fail
    const repeatMerge = await api(`/api/inquiries/${primary.data.id}/merge`, 'POST', auth(managerToken), {
      sourceId: duplicate.data.id,
    });
    assert.equal(repeatMerge.status, 400);

    // Portal lookup using duplicate refId transparently resolves to canonical target ticket without leaking notes
    const portalFollow = await api(
      `/api/public/tickets/lookup?email=${encodeURIComponent('dup-merge@client.io')}&ref=${duplicate.data.refId}`,
    );
    assert.equal(portalFollow.status, 200);
    assert.equal(portalFollow.data.id, primary.data.id);
    assert.equal(portalFollow.data.thread.length, 2);
    assert.equal(portalFollow.data.notes, undefined);

    const mergeAudit = await api('/api/audit?type=ticket_merged', 'GET', auth(auditorToken));
    assert.equal(mergeAudit.status, 200);
    assert.ok(mergeAudit.data.some((a) => a.entityId === primary.data.id));
  });

  it('delivers RBAC-scoped operational notifications on assignment, customer replies, and low CSAT with read tracking', async () => {
    const sarahTicket = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Notif Client',
      email: 'notif@client.io',
      subject: 'Invoice refund alert test',
      message: 'General question about our invoice tax ID.',
    });
    assert.equal(sarahTicket.status, 201);

    // Assign specifically to Sarah Chen so she receives a scoped notification
    const assigned = await api(`/api/inquiries/${sarahTicket.data.id}/assign`, 'PATCH', auth(managerToken), {
      assignee: 'Sarah Chen (Billing)',
    });
    assert.equal(assigned.status, 200);

    // Assign a separate ticket to Marcus; Sarah must NOT see Marcus's assignment notification
    const marcusTicket = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Marcus Client',
      email: 'marcus-notif@client.io',
      subject: 'Marcus only ticket alert',
      message: 'Need technical webhook debug assistance.',
    });
    assert.equal(marcusTicket.status, 201);
    await api(`/api/inquiries/${marcusTicket.data.id}/assign`, 'PATCH', auth(managerToken), {
      assignee: 'Marcus Vance (Tech Ops)',
    });

    // Customer submits low CSAT (2 stars) after manager sends Sarah's ticket
    await api(`/api/approvals/${sarahTicket.data.id}/approve`, 'POST', auth(managerToken));
    await api(`/api/inquiries/${sarahTicket.data.id}/send`, 'POST', auth(managerToken));
    const lowCsat = await api('/api/public/tickets/rate', 'POST', {}, {
      email: 'notif@client.io',
      ref: sarahTicket.data.id.slice(0, 8),
      rating: 2,
      comment: 'Still waiting on invoice PDF copy.',
    });
    assert.equal(lowCsat.status, 200);

    const sarahFeed = await api('/api/notifications', 'GET', auth(sarahToken));
    assert.equal(sarahFeed.status, 200);
    assert.ok(sarahFeed.data.unreadCount >= 2);
    assert.ok(sarahFeed.data.items.some((n) => n.inquiryId === sarahTicket.data.id && n.type === 'ticket_assigned'));
    assert.ok(sarahFeed.data.items.some((n) => n.inquiryId === sarahTicket.data.id && n.severity === 'urgent'));
    assert.equal(sarahFeed.data.items.some((n) => n.inquiryId === marcusTicket.data.id), false);

    // Mark Sarah's notifications read; manager's unread count for those alerts stays independent
    const readRes = await api('/api/notifications/read', 'POST', auth(sarahToken), { all: true });
    assert.equal(readRes.status, 200);
    assert.equal(readRes.data.unreadCount, 0);

    const managerFeed = await api('/api/notifications', 'GET', auth(managerToken));
    assert.equal(managerFeed.status, 200);
    assert.ok(managerFeed.data.unreadCount >= 1);
    assert.ok(managerFeed.data.items.some((n) => n.inquiryId === marcusTicket.data.id));
  });

  it('creates One-Click Support Macros, enforces granular RBAC on execution, and applies multi-action bundles atomically', async () => {
    const initialMacros = await api('/api/macros', 'GET', auth(managerToken));
    assert.equal(initialMacros.status, 200);
    assert.ok(initialMacros.data.length >= 3);

    // Employee without manageRules cannot create macros
    const deniedCreate = await api('/api/macros', 'POST', auth(sarahToken), {
      name: 'Unauthorized Macro',
      addNote: 'Test',
    });
    assert.equal(deniedCreate.status, 403);

    const created = await api('/api/macros', 'POST', auth(managerToken), {
      name: 'Escalate & Approve VIP Check',
      description: 'Interpolates customer name/ref, reassigns Marcus, adds audit note, and approves draft.',
      replyTemplate: 'Hello {{name}}, reference #{{refId}} has been approved for {{subject}}.',
      assignTo: 'Marcus Vance (Tech Ops)',
      addNote: 'Macro verified and pre-approved by manager.',
      action: 'approve',
    });
    assert.equal(created.status, 201);
    const customMacro = created.data.find((m) => m.name === 'Escalate & Approve VIP Check');
    assert.ok(customMacro);

    const ticket = await api('/api/inquiries', 'POST', auth(sarahToken), {
      name: 'Macro Customer',
      email: 'macro@acme.io',
      subject: 'Invoice Tax Exemption Update',
      message: 'Please approve our VAT certificate update.',
    });
    assert.equal(ticket.status, 201);

    // Sarah lacks assignTickets/approveDrafts so running a macro requiring both must fail cleanly with 403
    const deniedRun = await api(`/api/inquiries/${ticket.data.id}/run-macro`, 'POST', auth(sarahToken), {
      macroId: customMacro.id,
    });
    assert.equal(deniedRun.status, 403);

    const executed = await api(`/api/inquiries/${ticket.data.id}/run-macro`, 'POST', auth(managerToken), {
      macroId: customMacro.id,
    });
    assert.equal(executed.status, 200);
    assert.equal(
      executed.data.inquiry.draft,
      `Hello Macro Customer, reference #${ticket.data.id.slice(0, 8)} has been approved for Invoice Tax Exemption Update.`,
    );
    assert.equal(executed.data.inquiry.assignee, 'Marcus Vance (Tech Ops)');
    assert.equal(executed.data.inquiry.status, 'approved');
    assert.ok(executed.data.inquiry.notes.some((n) => n.text.includes('Macro verified')));
    assert.equal(executed.data.macro.hitCount, 1);

    const macroAudit = await api('/api/audit?type=macro_executed', 'GET', auth(auditorToken));
    assert.equal(macroAudit.status, 200);
    assert.ok(macroAudit.data.some((a) => a.entityId === ticket.data.id));

    const deleted = await api(`/api/macros/${customMacro.id}`, 'DELETE', auth(managerToken));
    assert.equal(deleted.status, 200);
    assert.equal(deleted.data.some((m) => m.id === customMacro.id), false);
  });

  it('registers HMAC-signed outbound webhook subscriptions, verifies signatures, and logs event deliveries', async () => {
    const received = [];
    const receiver = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        received.push({
          event: req.headers['x-flowpilot-event'],
          signature: req.headers['x-flowpilot-signature'],
          rawBody: body,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    const hookPort = receiver.address().port;

    try {
      // Employee without manageWebhooks is denied
      const denied = await api('/api/outbound-webhooks', 'POST', auth(sarahToken), {
        name: 'Denied Hook',
        url: `http://127.0.0.1:${hookPort}/events`,
        events: ['inquiry.created'],
      });
      assert.equal(denied.status, 403);

      const created = await api('/api/outbound-webhooks', 'POST', auth(managerToken), {
        name: 'CRM Event Pipe',
        url: `http://127.0.0.1:${hookPort}/events`,
        events: ['inquiry.created', 'inquiry.sent'],
      });
      assert.equal(created.status, 201);
      const subId = created.data.created.id;
      const secret = created.data.created.signingSecret;
      assert.match(secret, /^whsec_/);

      // GET list must mask plaintext signingSecret
      const listRes = await api('/api/outbound-webhooks', 'GET', auth(managerToken));
      assert.equal(listRes.status, 200);
      const listed = listRes.data.subscriptions.find((s) => s.id === subId);
      assert.equal(listed.signingSecret, undefined);
      assert.ok(listed.signingSecretPreview.includes('••••'));

      // Send test ping and verify HMAC-SHA256 signature
      const ping = await api(`/api/outbound-webhooks/${subId}/test`, 'POST', auth(managerToken));
      assert.equal(ping.status, 200);
      assert.equal(ping.data.delivery.ok, true);
      assert.equal(ping.data.delivery.status, 200);
      assert.equal(received.length, 1);
      assert.equal(received[0].event, 'webhook.test');

      const expectedSig = `sha256=${crypto.createHmac('sha256', secret).update(received[0].rawBody).digest('hex')}`;
      assert.equal(received[0].signature, expectedSig);

      // Trigger inquiry.created + inquiry.sent (but not inquiry.approved, which wasn't subscribed)
      const ticket = await api('/api/inquiries', 'POST', auth(managerToken), {
        name: 'Webhook Recipient',
        email: 'hook-client@example.com',
        subject: 'General webhook sync question',
        message: 'Testing real outbound webhook lifecycle events.',
      });
      assert.equal(ticket.status, 201);
      await api(`/api/approvals/${ticket.data.id}/approve`, 'POST', auth(managerToken));
      await api(`/api/inquiries/${ticket.data.id}/send`, 'POST', auth(managerToken));

      assert.equal(received.filter((r) => r.event === 'inquiry.created').length, 1);
      assert.equal(received.filter((r) => r.event === 'inquiry.approved').length, 0);
      assert.equal(received.filter((r) => r.event === 'inquiry.sent').length, 1);

      // Pausing stops further deliveries
      const paused = await api(`/api/outbound-webhooks/${subId}`, 'PATCH', auth(managerToken), { enabled: false });
      assert.equal(paused.status, 200);
      const del = await api(`/api/outbound-webhooks/${subId}`, 'DELETE', auth(managerToken));
      assert.equal(del.status, 200);
      assert.equal(del.data.some((s) => s.id === subId), false);
    } finally {
      await new Promise((resolve) => receiver.close(resolve));
    }
  });

  it('executes Support Macros in bulk with upfront RBAC validation and hit-count accounting', async () => {
    const t1 = await api('/api/inquiries', 'POST', auth(sarahToken), {
      name: 'Batch Macro One',
      email: 'batch1@example.com',
      subject: 'Question one',
      message: 'Need quick confirmation on seat billing.',
    });
    const t2 = await api('/api/inquiries', 'POST', auth(sarahToken), {
      name: 'Batch Macro Two',
      email: 'batch2@example.com',
      subject: 'Question two',
      message: 'Need invoice copy for finance.',
    });
    assert.equal(t1.status, 201);
    assert.equal(t2.status, 201);

    // Default macro 'macro-escalate-billing' requires assignTickets; Sarah lacks it -> 403
    const deniedBulk = await api('/api/inquiries/bulk', 'POST', auth(sarahToken), {
      ids: [t1.data.id, t2.data.id],
      action: 'macro',
      macroId: 'macro-escalate-billing',
    });
    assert.equal(deniedBulk.status, 403);

    const bulkMacro = await api('/api/inquiries/bulk', 'POST', auth(managerToken), {
      ids: [t1.data.id, t2.data.id],
      action: 'macro',
      macroId: 'macro-verify-2fa',
    });
    assert.equal(bulkMacro.status, 200);
    assert.equal(bulkMacro.data.processedCount, 2);

    const listRes = await api('/api/inquiries', 'GET', auth(managerToken));
    const u1 = listRes.data.find((x) => x.id === t1.data.id);
    const u2 = listRes.data.find((x) => x.id === t2.data.id);
    assert.equal(u1.status, 'approved');
    assert.equal(u2.status, 'approved');
    assert.equal(u1.assignee, 'Marcus Vance (Tech Ops)');
    assert.match(u2.draft, /Batch Macro Two/);

    const macrosRes = await api('/api/macros', 'GET', auth(managerToken));
    const verifyMacro = macrosRes.data.find((m) => m.id === 'macro-verify-2fa');
    assert.ok(verifyMacro.hitCount >= 2);

    const bulkAudit = await api('/api/audit?type=bulk_macro_executed', 'GET', auth(auditorToken));
    assert.equal(bulkAudit.status, 200);
    assert.ok(bulkAudit.data.length >= 1);
  });

  it('blocks outbound delivery containing unmasked PII or secrets (422) until redacted cleanly', async () => {
    const ticket = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Compliance Client',
      email: 'pii@enterprise.io',
      subject: 'Card & API Key Echo Guard',
      message: 'Checking general billing documentation.',
    });
    assert.equal(ticket.status, 201);

    const edited = await api(`/api/inquiries/${ticket.data.id}/draft`, 'PATCH', auth(managerToken), {
      draft: 'Confirming card 4111-1111-1111-1111, SSN 123-45-6789, and secret sk_live_9876543210abcdef on file.',
    });
    assert.equal(edited.status, 200);

    const approved = await api(`/api/approvals/${ticket.data.id}/approve`, 'POST', auth(managerToken));
    assert.equal(approved.status, 200);

    // Pre-send compliance guard blocks dispatch with HTTP 422
    const blocked = await api(`/api/inquiries/${ticket.data.id}/send`, 'POST', auth(managerToken));
    assert.equal(blocked.status, 422);
    assert.equal(blocked.data.code, 'SENSITIVE_DATA_DETECTED');
    assert.equal(blocked.data.findings.length, 3);

    // Auditor lacks editDrafts -> 403
    const deniedRedact = await api(`/api/inquiries/${ticket.data.id}/redact`, 'POST', auth(auditorToken));
    assert.equal(deniedRedact.status, 403);

    // Manager redacts sensitive values and dispatches cleanly
    const redacted = await api(`/api/inquiries/${ticket.data.id}/redact`, 'POST', auth(managerToken));
    assert.equal(redacted.status, 200);
    assert.equal(redacted.data.redactedCount, 3);
    assert.match(redacted.data.inquiry.draft, /\[REDACTED_CARD_1111\]/);
    assert.match(redacted.data.inquiry.draft, /\[REDACTED_SSN\]/);
    assert.match(redacted.data.inquiry.draft, /\[REDACTED_SECRET\]/);

    const sent = await api(`/api/inquiries/${ticket.data.id}/send`, 'POST', auth(managerToken));
    assert.equal(sent.status, 200);
    assert.equal(sent.data.status, 'sent');

    const redactAudit = await api('/api/audit?type=draft_redacted', 'GET', auth(auditorToken));
    assert.equal(redactAudit.status, 200);
    assert.ok(redactAudit.data.some((a) => a.entityId === ticket.data.id));
  });

  it('supports normalized custom ticket tags, bulk tagging, RBAC scoping, and CSV export column', async () => {
    const t1 = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Tag Client One',
      email: 'tag1@example.com',
      subject: 'Tagging check one',
      message: 'General question about enterprise SSO onboarding.',
    });
    const t2 = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Tag Client Two',
      email: 'tag2@example.com',
      subject: 'Tagging check two',
      message: 'General question about SOC2 compliance report.',
    });
    assert.equal(t1.status, 201);
    assert.equal(t2.status, 201);

    // Auditor cannot update tags
    const deniedTag = await api(`/api/inquiries/${t1.data.id}/tags`, 'PATCH', auth(auditorToken), {
      tags: ['soc2'],
    });
    assert.equal(deniedTag.status, 403);

    const updated = await api(`/api/inquiries/${t1.data.id}/tags`, 'PATCH', auth(managerToken), {
      tags: ['#VIP Escalation!', 'vip-escalation', 'SOC2 Review', 'x'],
    });
    assert.equal(updated.status, 200);
    assert.deepEqual(updated.data.tags, ['vip-escalation', 'soc2-review']);

    // Bulk tag adds #incident-q4 cleanly to both tickets
    const bulkTagged = await api('/api/inquiries/bulk', 'POST', auth(managerToken), {
      ids: [t1.data.id, t2.data.id],
      action: 'tag',
      tag: '#Incident Q4',
    });
    assert.equal(bulkTagged.status, 200);
    assert.equal(bulkTagged.data.processedCount, 2);

    const csvRes = await fetch(`${BASE}/api/export/inquiries.csv?q=soc2-review`, { headers: auth(managerToken) });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.match(csvText, /Tags,Subject/);
    assert.match(csvText, /vip-escalation; soc2-review; incident-q4/);
  });

  it('generates RBAC-scoped Operations Digest snapshots and dispatches Markdown briefings to alert webhooks', async () => {
    // Sarah without viewAnalytics is denied digest access
    const sarahDenied = await api('/api/reports/digest', 'GET', auth(sarahToken));
    assert.equal(sarahDenied.status, 403);

    const managerDigest = await api('/api/reports/digest?hours=24', 'GET', auth(managerToken));
    assert.equal(managerDigest.status, 200);
    assert.equal(managerDigest.data.periodHours, 24);
    assert.ok(managerDigest.data.receivedInWindow >= 1);
    assert.match(managerDigest.data.markdownSummary, /# FlowPilot Operations Digest \(Last 24h\)/);
    assert.match(managerDigest.data.markdownSummary, /#vip-escalation/);

    // Auditor lacks manageRules so cannot dispatch digest alert
    const auditorDenied = await api('/api/reports/digest/send', 'POST', auth(auditorToken), { hours: 24 });
    assert.equal(auditorDenied.status, 403);

    const delivered = [];
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        delivered.push(JSON.parse(body));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;

    try {
      const savedAlerts = await api('/api/alerts', 'PATCH', auth(adminToken), {
        enabled: true,
        provider: 'slack',
        webhookUrl: `http://127.0.0.1:${port}/digest`,
        notifyOnHighPriority: true,
        notifyOnEscalation: true,
        notifyOnDispatch: false,
      });
      assert.equal(savedAlerts.status, 200);

      const sent = await api('/api/reports/digest/send', 'POST', auth(managerToken), { hours: 168 });
      assert.equal(sent.status, 200);
      assert.equal(sent.data.alertDispatched, true);
      assert.equal(delivered.length, 1);
      assert.match(delivered[0].text, /FlowPilot Operations Digest/);

      const auditRes = await api('/api/audit?type=operations_digest_generated', 'GET', auth(auditorToken));
      assert.equal(auditRes.status, 200);
      assert.ok(auditRes.data.length >= 1);
    } finally {
      await api('/api/alerts', 'PATCH', auth(adminToken), {
        enabled: false,
        provider: 'slack',
        webhookUrl: '',
        notifyOnHighPriority: true,
        notifyOnEscalation: true,
        notifyOnDispatch: false,
      });
      await new Promise((resolve) => srv.close(resolve));
    }
  });

  it('tracks live agent presence per ticket (RBAC-scoped) and prevents stale draft overwrites (409)', async () => {
    const tSarah = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Presence Sarah',
      email: 'psarah@example.com',
      subject: 'Invoice collision test',
      message: 'Need quick update on March invoice PDF.',
    });
    const tMarcus = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Presence Marcus',
      email: 'pmarcus@example.com',
      subject: 'Server API collision test',
      message: 'API gateway timeout bug crash urgent investigation.',
    });
    assert.equal(tSarah.status, 201);
    assert.equal(tMarcus.status, 201);

    // Ensure ownership assignment
    await api(`/api/inquiries/${tSarah.data.id}/assign`, 'PATCH', auth(managerToken), { assignee: 'Sarah Chen (Billing)' });
    await api(`/api/inquiries/${tMarcus.data.id}/assign`, 'PATCH', auth(managerToken), { assignee: 'Marcus Vance (Tech Ops)' });

    const p1 = await api(`/api/inquiries/${tSarah.data.id}/presence`, 'POST', auth(managerToken), { mode: 'editing' });
    assert.equal(p1.status, 200);
    assert.equal(p1.data.activePeers[0].mode, 'editing');

    const p2 = await api(`/api/inquiries/${tMarcus.data.id}/presence`, 'POST', auth(marcusToken), { mode: 'viewing' });
    assert.equal(p2.status, 200);

    // Sarah must NOT see Marcus's ticket presence lock
    const sarahPresence = await api('/api/presence', 'GET', auth(sarahToken));
    assert.equal(sarahPresence.status, 200);
    assert.ok(sarahPresence.data[tSarah.data.id]);
    assert.equal(sarahPresence.data[tMarcus.data.id], undefined);

    // Optimistic concurrency lock: Sarah captures initial updatedAt before Manager edits
    const initialUpdatedAt = tSarah.data.updatedAt;
    const managerEdit = await api(`/api/inquiries/${tSarah.data.id}/draft`, 'PATCH', auth(managerToken), {
      draft: 'Manager verified March invoice #INV-771 and attached updated copy.',
    });
    assert.equal(managerEdit.status, 200);

    // Sarah saving with stale expectedUpdatedAt must return 409 DRAFT_CONFLICT
    const staleSave = await api(`/api/inquiries/${tSarah.data.id}/draft`, 'PATCH', auth(sarahToken), {
      draft: 'Sarah stale overwrite attempt that should be rejected cleanly.',
      expectedUpdatedAt: initialUpdatedAt,
    });
    assert.equal(staleSave.status, 409);
    assert.equal(staleSave.data.code, 'DRAFT_CONFLICT');

    // Saving with currentUpdatedAt succeeds cleanly
    const freshSave = await api(`/api/inquiries/${tSarah.data.id}/draft`, 'PATCH', auth(sarahToken), {
      draft: 'Sarah reviewed manager draft and added final invoice totals.',
      expectedUpdatedAt: staleSave.data.currentUpdatedAt,
    });
    assert.equal(freshSave.status, 200);

    // Clearing presence removes entry cleanly
    await api(`/api/inquiries/${tMarcus.data.id}/presence`, 'DELETE', auth(marcusToken));
    const afterClear = await api('/api/presence', 'GET', auth(managerToken));
    assert.equal(afterClear.data[tMarcus.data.id], undefined);
  });

  it('stores and isolates per-user Saved Custom Inbox Views with create/list/delete lifecycle', async () => {
    const created = await api('/api/views', 'POST', auth(sarahToken), {
      name: 'Sarah Billing SLA Queue',
      activeTab: 'inquiries',
      selectedCategory: 'billing',
      selectedStatus: 'pending_approval',
      selectedOwner: 'Sarah Chen (Billing)',
      selectedTag: 'vip-escalation',
      quickView: 'sla_risk',
      searchQuery: '',
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.length, 1);
    const viewId = created.data[0].id;
    assert.equal(created.data[0].name, 'Sarah Billing SLA Queue');

    const sarahList = await api('/api/views', 'GET', auth(sarahToken));
    assert.equal(sarahList.status, 200);
    assert.equal(sarahList.data.length, 1);

    // Marcus must not see or delete Sarah's personal saved view
    const marcusList = await api('/api/views', 'GET', auth(marcusToken));
    assert.equal(marcusList.status, 200);
    assert.equal(marcusList.data.some((v) => v.id === viewId), false);

    const marcusDelete = await api(`/api/views/${viewId}`, 'DELETE', auth(marcusToken));
    assert.equal(marcusDelete.status, 404);

    const sarahDelete = await api(`/api/views/${viewId}`, 'DELETE', auth(sarahToken));
    assert.equal(sarahDelete.status, 200);
    assert.equal(sarahDelete.data.length, 0);
  });

  it('snoozes tickets with RBAC enforcement, wakes due snoozes with notification, and supports early unsnooze', async () => {
    const tSarah = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Snooze Customer',
      email: 'snooze.customer@example.com',
      subject: 'Invoice refund verification pending bank',
      message: 'Please hold while I confirm the wire trace ID with my bank.',
      channel: 'email',
    });
    assert.equal(tSarah.status, 201);
    assert.equal(tSarah.data.assignee, 'Sarah Chen (Billing)');

    // Auditor lacks editDrafts and Marcus lacks access to Sarah's ticket
    const auditorDeny = await api(`/api/inquiries/${tSarah.data.id}/snooze`, 'POST', auth(auditorToken), {
      minutes: 60,
    });
    assert.equal(auditorDeny.status, 403);

    const marcusDeny = await api(`/api/inquiries/${tSarah.data.id}/snooze`, 'POST', auth(marcusToken), {
      minutes: 60,
    });
    assert.equal(marcusDeny.status, 403);

    // Sarah snoozes for 60 minutes with a reason
    const snoozed = await api(`/api/inquiries/${tSarah.data.id}/snooze`, 'POST', auth(sarahToken), {
      minutes: 60,
      reason: 'Waiting on bank trace ID',
    });
    assert.equal(snoozed.status, 200);
    assert.equal(snoozed.data.snooze?.reason, 'Waiting on bank trace ID');
    assert.ok(Date.parse(snoozed.data.snooze?.until) > Date.now());

    // Early manual wakeup clears snooze
    const unsnoozed = await api(`/api/inquiries/${tSarah.data.id}/snooze`, 'DELETE', auth(sarahToken));
    assert.equal(unsnoozed.status, 200);
    assert.equal(unsnoozed.data.snooze, undefined);

    // Snooze for a short future timestamp, wait briefly, then run sweep wakeup
    const dueSnooze = await api(`/api/inquiries/${tSarah.data.id}/snooze`, 'POST', auth(sarahToken), {
      until: new Date(Date.now() + 90).toISOString(),
      reason: 'Follow-up timer check',
    });
    assert.equal(dueSnooze.status, 200);

    await new Promise((r) => setTimeout(r, 150));

    const sweep = await api('/api/snooze/sweep', 'POST', auth(sarahToken), {});
    assert.equal(sweep.status, 200);
    assert.ok(sweep.data.wokenCount >= 1);
    assert.equal(sweep.data.wokenIds.includes(tSarah.data.id), true);

    const notifs = await api('/api/notifications', 'GET', auth(sarahToken));
    assert.equal(notifs.status, 200);
    assert.equal(
      notifs.data.items.some((n) => n.type === 'ticket_woken' && n.inquiryId === tSarah.data.id),
      true,
    );
  });

  it('supports manual Category/Priority triage override with SLA recalculation and @mention note notifications', async () => {
    const ticket = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Triage Customer',
      email: 'triage.customer@example.com',
      subject: 'Question on onboarding setup timeline',
      message: 'Could you confirm expected kickoff dates for our team workspace?',
      channel: 'web_form',
    });
    assert.equal(ticket.status, 201);
    assert.equal(ticket.data.classification.priority, 'normal');

    // Auditor cannot override triage
    const auditorDeny = await api(`/api/inquiries/${ticket.data.id}/triage`, 'PATCH', auth(auditorToken), {
      priority: 'high',
    });
    assert.equal(auditorDeny.status, 403);

    // Manager overrides category to billing and priority to high -> 2h SLA + pending_approval
    const triaged = await api(`/api/inquiries/${ticket.data.id}/triage`, 'PATCH', auth(managerToken), {
      category: 'billing',
      priority: 'high',
    });
    assert.equal(triaged.status, 200);
    assert.equal(triaged.data.classification.category, 'billing');
    assert.equal(triaged.data.classification.priority, 'high');
    assert.equal(triaged.data.classification.method, 'human-override');
    assert.equal(triaged.data.slaTargetHours, 2);
    assert.equal(triaged.data.status, 'pending_approval');

    // Internal note with @sarah and @marcus triggers note_mention notifications cleanly
    const teamRes = await api('/api/team', 'GET', auth(managerToken));
    assert.equal(teamRes.status, 200);
    assert.equal(teamRes.data.some((m) => m.mentionHandle === 'sarah'), true);

    const noted = await api(`/api/inquiries/${ticket.data.id}/notes`, 'POST', auth(managerToken), {
      text: 'Looping in @sarah for invoice terms and @marcus for SSO prep.',
    });
    assert.equal(noted.status, 201);
    assert.deepEqual(noted.data.notes[0].mentions, ['Sarah Chen (Billing)', 'Marcus Vance (Tech Ops)']);

    const marcusNotifs = await api('/api/notifications', 'GET', auth(marcusToken));
    assert.equal(marcusNotifs.status, 200);
    assert.equal(
      marcusNotifs.data.items.some((n) => n.type === 'note_mention' && n.inquiryId === ticket.data.id),
      true,
    );
  });

  it('updates knowledge base policies in-place and serves RBAC-scoped per-ticket activity timeline', async () => {
    const createdKb = await api('/api/knowledge', 'POST', auth(managerToken), {
      title: 'Warranty Replacement Terms',
      category: 'support',
      keywords: ['warranty', 'replacement'],
      content: 'Hardware defects within 30 days qualify for express replacement shipping.',
    });
    assert.equal(createdKb.status, 201);
    const kbItem = createdKb.data.find((k) => k.title === 'Warranty Replacement Terms');
    assert.ok(kbItem);

    // Auditor lacks editDrafts for editing Knowledge Base
    const auditorKbDeny = await api(`/api/knowledge/${kbItem.id}`, 'PATCH', auth(auditorToken), {
      title: 'Blocked Edit',
      category: 'support',
      keywords: ['warranty'],
      content: 'Unauthorized policy update attempt.',
    });
    assert.equal(auditorKbDeny.status, 403);

    const updatedKb = await api(`/api/knowledge/${kbItem.id}`, 'PATCH', auth(sarahToken), {
      title: 'Extended Warranty Terms',
      category: 'billing',
      keywords: ['warranty', 'rma'],
      content: 'Hardware defects within 60 days qualify for express RMA replacement.',
    });
    assert.equal(updatedKb.status, 200);
    const edited = updatedKb.data.find((k) => k.id === kbItem.id);
    assert.equal(edited.title, 'Extended Warranty Terms');
    assert.equal(edited.category, 'billing');

    // Create a billing ticket assigned to Sarah and check scoped /activity
    const t = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Timeline Customer',
      email: 'timeline.customer@example.com',
      subject: 'Invoice adjustment & warranty question',
      message: 'Checking my extended warranty and invoice charge.',
      channel: 'email',
    });
    assert.equal(t.status, 201);
    assert.equal(t.data.assignee, 'Sarah Chen (Billing)');

    await api(`/api/inquiries/${t.data.id}/tags`, 'PATCH', auth(sarahToken), { tags: ['rma-check'] });

    const sarahTimeline = await api(`/api/inquiries/${t.data.id}/activity`, 'GET', auth(sarahToken));
    assert.equal(sarahTimeline.status, 200);
    assert.equal(sarahTimeline.data.events.some((e) => e.type === 'inquiry_created'), true);
    assert.equal(sarahTimeline.data.events.some((e) => e.type === 'ticket_tags_updated'), true);

    // Marcus must not view Sarah's scoped ticket activity
    const marcusTimeline = await api(`/api/inquiries/${t.data.id}/activity`, 'GET', auth(marcusToken));
    assert.equal(marcusTimeline.status, 403);
  });

  it('simulates playbooks, KB grounding, and routing dry-run with zero store side effects and RBAC enforcement', async () => {
    const beforeRes = await api('/api/inquiries', 'GET', auth(managerToken));
    const beforeCount = beforeRes.data.length;

    // Employee without manageRules cannot invoke playbook dry-run simulator
    const empDeny = await api('/api/playbooks/simulate', 'POST', auth(sarahToken), {
      name: 'Preview Denied',
      email: 'preview@acme.io',
      subject: 'Chargeback alert',
      message: 'We spotted a chargeback issue on this invoice.',
      channel: 'email',
    });
    assert.equal(empDeny.status, 403);

    const sim = await api('/api/playbooks/simulate', 'POST', auth(managerToken), {
      name: 'Elena Preview',
      email: 'elena@enterprise-test.io',
      subject: 'Urgent chargeback verification for enterprise workspace',
      message: 'We need urgent chargeback and enterprise SLA assistance today.',
      channel: 'email',
    });
    assert.equal(sim.status, 200);
    assert.equal(sim.data.dryRun, true);
    assert.equal(sim.data.classification.priority, 'high');
    assert.equal(sim.data.status, 'pending_approval');
    assert.equal(sim.data.effectiveContactTier, 'vip');
    assert.equal(sim.data.slaTargetHours, 2);
    assert.equal(sim.data.classification.matchedPlaybooks.length >= 1, true);
    assert.ok(sim.data.approvalReasons.length >= 1);
    assert.ok(sim.data.previewDraft.length > 10);

    // Dry-run must NOT create an inquiry record
    const afterRes = await api('/api/inquiries', 'GET', auth(managerToken));
    assert.equal(afterRes.data.length, beforeCount);
  });

  it('edits Playbooks, Support Macros, and Response Templates in-place with RBAC enforcement', async () => {
    // 1. Playbook in-place edit (condition + action)
    const pbCreate = await api('/api/playbooks', 'POST', auth(managerToken), {
      name: 'Temp VIP Esc',
      matchField: 'text',
      matchOperator: 'contains',
      matchValue: 'urgent',
      actions: { setPriority: 'high', forceApproval: true },
    });
    assert.equal(pbCreate.status, 201);
    const pbId = pbCreate.data[0].id;

    const pbEdit = await api(`/api/playbooks/${pbId}`, 'PATCH', auth(managerToken), {
      name: 'Updated Security Rule',
      matchField: 'channel',
      matchOperator: 'equals',
      matchValue: 'stripe_webhook',
      actions: { setPriority: 'high', forceApproval: true, assignTo: 'Sarah Chen (Billing)' },
    });
    assert.equal(pbEdit.status, 200);
    const editedPb = pbEdit.data.find((p) => p.id === pbId);
    assert.equal(editedPb.name, 'Updated Security Rule');
    assert.equal(editedPb.matchField, 'channel');
    assert.equal(editedPb.actions.assignTo, 'Sarah Chen (Billing)');

    // 2. Macro in-place edit (RBAC + preserves fields cleanly)
    const macrosList = await api('/api/macros', 'GET', auth(managerToken));
    const macroId = macrosList.data[0].id;
    const empMacroDeny = await api(`/api/macros/${macroId}`, 'PATCH', auth(sarahToken), {
      name: 'Blocked Macro Edit',
      action: 'approve',
    });
    assert.equal(empMacroDeny.status, 403);

    const macroEdit = await api(`/api/macros/${macroId}`, 'PATCH', auth(managerToken), {
      name: 'Updated Billing Escalation',
      description: 'Updated macro workflow',
      replyTemplate: 'Hi {{name}}, updated review in progress.',
      assignTo: 'Sarah Chen (Billing)',
      addNote: 'Escalated cleanly.',
      action: 'approve',
    });
    assert.equal(macroEdit.status, 200);
    assert.equal(macroEdit.data.find((m) => m.id === macroId).name, 'Updated Billing Escalation');

    // 3. Response Template in-place edit (editDrafts allowed for employee, denied for auditor)
    const tpls = await api('/api/templates', 'GET', auth(sarahToken));
    const tplId = tpls.data[0].id;
    const auditorTplDeny = await api(`/api/templates/${tplId}`, 'PATCH', auth(auditorToken), {
      name: 'Auditor Edit Blocked',
      category: 'general',
      text: 'This update must be blocked by RBAC.',
    });
    assert.equal(auditorTplDeny.status, 403);

    const tplEdit = await api(`/api/templates/${tplId}`, 'PATCH', auth(sarahToken), {
      name: '✅ Updated Template',
      category: 'billing',
      text: 'Hello {{name}}, we have reviewed "{{subject}}" and issued an updated confirmation.',
    });
    assert.equal(tplEdit.status, 200);
    assert.equal(tplEdit.data.find((t) => t.id === tplId).name, '✅ Updated Template');
  });

  it('supports bulk snooze, bulk wake-up, and bulk triage with SLA recalculation and RBAC checks', async () => {
    const b1 = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Bulk Triage 1',
      email: 'bulk1@example.com',
      subject: 'General profile question',
      message: 'Where can I update our notification settings?',
      channel: 'web_form',
    });
    const b2 = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Bulk Triage 2',
      email: 'bulk2@example.com',
      subject: 'Another routine question',
      message: 'Checking workspace member permissions docs.',
      channel: 'email',
    });
    assert.equal(b1.status, 201);
    assert.equal(b2.status, 201);
    const ids = [b1.data.id, b2.data.id];

    // Auditor lacks editDrafts for bulk snooze or triage
    const auditorDeny = await api('/api/inquiries/bulk', 'POST', auth(auditorToken), {
      ids,
      action: 'snooze',
      snoozeMinutes: 60,
    });
    assert.equal(auditorDeny.status, 403);

    // Bulk snooze for 4 hours
    const bulkSnooze = await api('/api/inquiries/bulk', 'POST', auth(managerToken), {
      ids,
      action: 'snooze',
      snoozeMinutes: 240,
      snoozeReason: 'Batch maintenance hold',
    });
    assert.equal(bulkSnooze.status, 200);
    assert.equal(bulkSnooze.data.processedCount, 2);

    // Bulk wake-up clears snooze
    const bulkWake = await api('/api/inquiries/bulk', 'POST', auth(managerToken), {
      ids,
      action: 'unsnooze',
    });
    assert.equal(bulkWake.status, 200);
    assert.equal(bulkWake.data.processedCount, 2);

    // Bulk triage upgrades category to billing + high priority + 2h SLA
    const bulkTriage = await api('/api/inquiries/bulk', 'POST', auth(managerToken), {
      ids,
      action: 'triage',
      category: 'billing',
      priority: 'high',
    });
    assert.equal(bulkTriage.status, 200);
    assert.equal(bulkTriage.data.processedCount, 2);

    const listRes = await api('/api/inquiries', 'GET', auth(managerToken));
    for (const id of ids) {
      const updated = listRes.data.find((x) => x.id === id);
      assert.equal(updated.classification.category, 'billing');
      assert.equal(updated.classification.priority, 'high');
      assert.equal(updated.slaTargetHours, 2);
      assert.equal(updated.snooze, undefined);
    }
  });

  it('auto-dispatches scheduled Operations Digest briefings to alert webhooks and respects cadence cooldown', async () => {
    const captured = [];
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        captured.push(JSON.parse(raw || '{}'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;

    try {
      // Employee without manageRules cannot trigger digest sweep
      const empDeny = await api('/api/reports/digest/sweep', 'POST', auth(sarahToken), {});
      assert.equal(empDeny.status, 403);

      const saved = await api('/api/alerts', 'PATCH', auth(managerToken), {
        enabled: true,
        provider: 'slack',
        webhookUrl: `http://127.0.0.1:${port}/digest-hook`,
        notifyOnHighPriority: true,
        notifyOnEscalation: true,
        notifyOnDispatch: false,
        autoDigestEnabled: true,
        autoDigestIntervalHours: 8,
        autoDigestPeriodHours: 24,
      });
      assert.equal(saved.status, 200);
      assert.equal(saved.data.autoDigestEnabled, true);
      assert.equal(saved.data.autoDigestIntervalHours, 8);

      // First sweep dispatches immediately since lastDigestDispatchedAt is null
      const firstSweep = await api('/api/reports/digest/sweep', 'POST', auth(managerToken), {});
      assert.equal(firstSweep.status, 200);
      assert.equal(firstSweep.data.dispatched, true);
      assert.equal(firstSweep.data.reason, 'sent');
      assert.equal(captured.length, 1);

      // Immediate second sweep respects 8h cooldown
      const secondSweep = await api('/api/reports/digest/sweep', 'POST', auth(managerToken), {});
      assert.equal(secondSweep.status, 200);
      assert.equal(secondSweep.data.dispatched, false);
      assert.equal(secondSweep.data.reason, 'not_due_yet');
      assert.equal(captured.length, 1);

      // Disable scheduled digest afterwards to keep local alerts clean
      await api('/api/alerts', 'PATCH', auth(managerToken), {
        enabled: false,
        provider: 'slack',
        webhookUrl: '',
        notifyOnHighPriority: true,
        notifyOnEscalation: true,
        notifyOnDispatch: false,
        autoDigestEnabled: false,
        autoDigestIntervalHours: 24,
        autoDigestPeriodHours: 24,
      });
    } finally {
      srv.close();
    }
  });

  it('serves Helmet security headers and structured JSON 404 responses for unknown /api routes', async () => {
    const res = await fetch(`${BASE}/api/non-existent-endpoint-check`, {
      headers: auth(adminToken),
    });
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const body = await res.json();
    assert.equal(body.error, 'API route not found');
  });

  it('edits outbound webhooks, rotates HMAC signing secrets, and retries failed deliveries cleanly', async () => {
    let returnStatus = 503;
    const deliveries = [];
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        deliveries.push({ sig: req.headers['x-flowpilot-signature'], event: req.headers['x-flowpilot-event'], raw });
        res.writeHead(returnStatus, { 'Content-Type': 'application/json' });
        res.end('{"status":"ok"}');
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;

    try {
      const created = await api('/api/outbound-webhooks', 'POST', auth(managerToken), {
        name: 'Retryable Hook',
        url: `http://127.0.0.1:${port}/hook`,
        events: ['inquiry.created'],
      });
      assert.equal(created.status, 201);
      const subId = created.data.created.id;
      const oldSecret = created.data.created.signingSecret;

      // Update name + events in place
      const patched = await api(`/api/outbound-webhooks/${subId}`, 'PATCH', auth(managerToken), {
        name: 'Updated Retryable Hook',
        events: ['inquiry.created', 'inquiry.sent'],
      });
      assert.equal(patched.status, 200);
      assert.equal(patched.data.find((s) => s.id === subId).name, 'Updated Retryable Hook');

      // Rotate HMAC secret
      const rotated = await api(`/api/outbound-webhooks/${subId}/rotate-secret`, 'POST', auth(managerToken), {});
      assert.equal(rotated.status, 200);
      const newSecret = rotated.data.signingSecret;
      assert.ok(newSecret && newSecret !== oldSecret);

      // Initial test ping fails with 503
      const failedPing = await api(`/api/outbound-webhooks/${subId}/test`, 'POST', auth(managerToken), {});
      assert.equal(failedPing.status, 200);
      assert.equal(failedPing.data.delivery.ok, false);
      assert.equal(failedPing.data.delivery.status, 503);
      const failedLogId = failedPing.data.delivery.id;

      // Downstream recovers -> retry succeeds cleanly with new HMAC signature
      returnStatus = 200;
      const retried = await api(`/api/outbound-webhooks/deliveries/${failedLogId}/retry`, 'POST', auth(managerToken), {});
      assert.equal(retried.status, 200);
      assert.equal(retried.data.delivery.ok, true);
      assert.equal(retried.data.delivery.status, 200);

      const latestRecv = deliveries[deliveries.length - 1];
      const expectedSig = `sha256=${crypto.createHmac('sha256', newSecret).update(latestRecv.raw).digest('hex')}`;
      const staleSig = `sha256=${crypto.createHmac('sha256', oldSecret).update(latestRecv.raw).digest('hex')}`;
      assert.equal(latestRecv.sig, expectedSig);
      assert.notEqual(latestRecv.sig, staleSig);

      await api(`/api/outbound-webhooks/${subId}`, 'DELETE', auth(managerToken));
    } finally {
      srv.close();
    }
  });

  it('serves public Help Center Knowledge Base search without auth and filters cleanly', async () => {
    const allRes = await fetch(`${BASE}/api/public/knowledge`);
    assert.equal(allRes.status, 200);
    const allArticles = await allRes.json();
    assert.ok(Array.isArray(allArticles) && allArticles.length >= 3);
    assert.equal('passwordHash' in allArticles[0], false);

    const searchRes = await fetch(`${BASE}/api/public/knowledge?q=refund&category=billing`);
    assert.equal(searchRes.status, 200);
    const matched = await searchRes.json();
    assert.ok(matched.length >= 1);
    assert.equal(matched.every((a) => a.category === 'billing'), true);
  });

  it('manages ticket verification checklists with RBAC isolation and clean completion toggling', async () => {
    const ticket = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Checklist Client',
      email: 'checklist@example.com',
      subject: 'Account 2FA hardware token reset request',
      message: 'Please reset our hardware MFA security key after domain check.',
      channel: 'email',
    });
    assert.equal(ticket.status, 201);

    // Auditor cannot add checklist steps (lacks editDrafts)
    const auditorDeny = await api(`/api/inquiries/${ticket.data.id}/checklist`, 'POST', auth(auditorToken), {
      text: 'Verify corporate domain ownership',
    });
    assert.equal(auditorDeny.status, 403);

    const added = await api(`/api/inquiries/${ticket.data.id}/checklist`, 'POST', auth(managerToken), {
      text: 'Verify corporate domain ownership',
    });
    assert.equal(added.status, 201);
    assert.equal(added.data.checklist.length, 1);
    const stepId = added.data.checklist[0].id;
    assert.equal(added.data.checklist[0].done, false);

    const toggled = await api(`/api/inquiries/${ticket.data.id}/checklist/${stepId}`, 'PATCH', auth(managerToken), {
      done: true,
    });
    assert.equal(toggled.status, 200);
    assert.equal(toggled.data.checklist[0].done, true);

    const deleted = await api(`/api/inquiries/${ticket.data.id}/checklist/${stepId}`, 'DELETE', auth(managerToken));
    assert.equal(deleted.status, 200);
    assert.equal(deleted.data.checklist.length, 0);
  });

  it('filters audit trail JSON and CSV compliance exports by inclusive from/to date range', async () => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const futureRes = await api(`/api/audit?from=2099-01-01&to=2099-01-02`, 'GET', auth(auditorToken));
    assert.equal(futureRes.status, 200);
    assert.equal(futureRes.data.length, 0);

    const todayRes = await api(`/api/audit?from=${todayIso}&to=${todayIso}`, 'GET', auth(auditorToken));
    assert.equal(todayRes.status, 200);
    assert.ok(todayRes.data.length >= 1);

    const csvRes = await fetch(`${BASE}/api/export/audit.csv?from=${todayIso}&to=${todayIso}`, {
      headers: auth(auditorToken),
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.match(csvText, /^ID,Timestamp,Event Type,/);
  });

  it('creates CRM contacts proactively, rejects duplicates (409), and returns live health metrics', async () => {
    // Employee without editContacts is blocked cleanly
    const empDeny = await api('/api/contacts', 'POST', auth(sarahToken), {
      name: 'Blocked CRM Contact',
      email: 'blocked.crm@example.com',
      tier: 'vip',
    });
    assert.equal(empDeny.status, 403);

    const created = await api('/api/contacts', 'POST', auth(managerToken), {
      name: 'Jordan Mercer',
      email: 'jordan.mercer@enterprise-crm.io',
      tier: 'vip',
      company: 'Mercer Robotics',
      notes: 'Key enterprise sponsor',
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.tier, 'vip');
    assert.equal(created.data.metrics.totalTickets, 0);

    // Duplicate email rejected with 409
    const dup = await api('/api/contacts', 'POST', auth(managerToken), {
      name: 'Jordan Duplicate',
      email: 'JORDAN.MERCER@enterprise-crm.io',
      tier: 'standard',
    });
    assert.equal(dup.status, 409);

    // Creating a ticket for this contact reflects live metrics on GET /api/contacts
    await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Jordan Mercer',
      email: 'jordan.mercer@enterprise-crm.io',
      subject: 'VIP onboarding SLA check',
      message: 'Confirming our dedicated multi-region onboarding timeline.',
    });

    const listRes = await api('/api/contacts', 'GET', auth(managerToken));
    assert.equal(listRes.status, 200);
    const jordan = listRes.data.find((c) => c.id === created.data.id);
    assert.ok(jordan);
    assert.equal(jordan.metrics.totalTickets, 1);
    assert.equal(jordan.metrics.openTickets, 1);
  });

  it('filters CSV exports by category, owner, and tag and serves RBAC-scoped JSON ticket briefings', async () => {
    const billingT = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Briefing Client',
      email: 'briefing@example.com',
      subject: 'Invoice VAT refund tax receipt needed',
      message: 'Please provide an updated VAT invoice and refund receipt.',
      channel: 'email',
    });
    assert.equal(billingT.status, 201);
    assert.equal(billingT.data.assignee, 'Sarah Chen (Billing)');
    await api(`/api/inquiries/${billingT.data.id}/tags`, 'PATCH', auth(sarahToken), { tags: ['vat-audit'] });

    const filteredCsv = await fetch(
      `${BASE}/api/export/inquiries.csv?category=billing&tag=vat-audit&owner=${encodeURIComponent('Sarah Chen (Billing)')}`,
      { headers: auth(managerToken) },
    );
    assert.equal(filteredCsv.status, 200);
    const csvBody = await filteredCsv.text();
    assert.match(csvBody, /Invoice VAT refund tax receipt needed/);
    assert.equal(csvBody.trim().split(/\r?\n/).length, 2);

    // JSON case summary respects ticket RBAC isolation
    const marcusDeny = await api(`/api/inquiries/${billingT.data.id}/summary.json`, 'GET', auth(marcusToken));
    assert.equal(marcusDeny.status, 403);

    const summary = await api(`/api/inquiries/${billingT.data.id}/summary.json`, 'GET', auth(sarahToken));
    assert.equal(summary.status, 200);
    assert.equal(summary.data.inquiry.id, billingT.data.id);
    assert.deepEqual(summary.data.inquiry.tags, ['vat-audit']);
  });

  it('includes resolution latency telemetry in Operations Digest snapshot and Markdown', async () => {
    const digestRes = await api('/api/reports/digest?hours=24', 'GET', auth(managerToken));
    assert.equal(digestRes.status, 200);
    assert.ok('avgResolutionHours' in digestRes.data);
    assert.match(digestRes.data.markdownSummary, /Avg Resolution Speed:/);
  });

  it('prevents auto-routing to suspended users and supports Admin open-queue handoff on offboarding', async () => {
    const t = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Offboard Check',
      email: 'offboard@example.com',
      subject: 'Invoice refund before leave',
      message: 'Please review my billing invoice charge.',
      channel: 'email',
    });
    assert.equal(t.status, 201);
    assert.equal(t.data.assignee, 'Sarah Chen (Billing)');

    const usersBefore = await api('/api/users', 'GET', auth(adminToken));
    const sarahRec = usersBefore.data.find((u) => u.email === 'sarah@flowpilot.ai');
    const marcusRec = usersBefore.data.find((u) => u.email === 'marcus@flowpilot.ai');
    assert.ok(sarahRec.openTicketCount >= 1);

    // Manager lacks manageUsers -> 403
    const mgrDeny = await api(`/api/users/${sarahRec.id}/reassign-open`, 'POST', auth(managerToken), {
      targetAssignee: marcusRec.name,
    });
    assert.equal(mgrDeny.status, 403);

    // Suspend Sarah -> incoming billing tickets must no longer auto-route to Sarah
    const suspRes = await api(`/api/users/${sarahRec.id}/permissions`, 'PATCH', auth(adminToken), {
      active: false,
    });
    assert.equal(suspRes.status, 200);

    const newBillingWhileSuspended = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Suspended Route Check',
      email: 'suspended-route@example.com',
      subject: 'Billing invoice question',
      message: 'Invoice receipt needed while Sarah is suspended.',
    });
    assert.equal(newBillingWhileSuspended.status, 201);
    assert.notEqual(newBillingWhileSuspended.data.assignee, 'Sarah Chen (Billing)');

    // Admin hands off Sarah's open tickets to Marcus cleanly
    const handoff = await api(`/api/users/${sarahRec.id}/reassign-open`, 'POST', auth(adminToken), {
      targetAssignee: marcusRec.name,
    });
    assert.equal(handoff.status, 200);
    assert.ok(handoff.data.reassignedCount >= 1);
    assert.equal(handoff.data.user.openTicketCount, 0);

    // Reactivate Sarah cleanly and refresh session token so rest of workspace state stays clean
    await api(`/api/users/${sarahRec.id}/permissions`, 'PATCH', auth(adminToken), {
      active: true,
    });
    sarahToken = await loginAs('sarah@flowpilot.ai', 'Staff@123');
  });

  it('notifies assigned operator on draft rejection and supports Resubmit/Reopen to Approval Queue', async () => {
    const t = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'Reopen Flow Check',
      email: 'reopen-flow@example.com',
      subject: 'Invoice refund revision check',
      message: 'Please review my billing invoice refund timeline.',
      channel: 'email',
    });
    assert.equal(t.status, 201);
    assert.equal(t.data.assignee, 'Sarah Chen (Billing)');

    // Pending draft cannot be reopened -> 400
    const badReopen = await api(`/api/inquiries/${t.data.id}/reopen`, 'POST', auth(sarahToken), {});
    assert.equal(badReopen.status, 400);

    // Manager rejects with reason
    const rej = await api(`/api/approvals/${t.data.id}/reject`, 'POST', auth(managerToken), {
      reason: 'Include exact 5-business-day settlement timeline',
    });
    assert.equal(rej.status, 200);
    assert.equal(rej.data.status, 'rejected');

    // Assigned employee receives draft_rejected notification
    const sarahNotifs = await api('/api/notifications', 'GET', auth(sarahToken));
    assert.equal(sarahNotifs.status, 200);
    assert.ok(sarahNotifs.data.items.some((n) => n.type === 'draft_rejected' && n.inquiryId === t.data.id));

    // Employee edits draft then resubmits into pending_approval (clearing rejection box)
    const edited = await api(`/api/inquiries/${t.data.id}/draft`, 'PATCH', auth(sarahToken), {
      draft: 'Hi Reopen Flow Check, your refund settles within 5 business days.',
    });
    assert.equal(edited.status, 200);

    const resubmitted = await api(`/api/inquiries/${t.data.id}/reopen`, 'POST', auth(sarahToken), {
      reason: 'Added 5-business-day timeline per feedback',
    });
    assert.equal(resubmitted.status, 200);
    assert.equal(resubmitted.data.status, 'pending_approval');
    assert.equal(resubmitted.data.decisionReason, undefined);

    // Manager approves resubmitted draft, then recalls approved draft back to pending review
    const approved = await api(`/api/approvals/${t.data.id}/approve`, 'POST', auth(managerToken), {});
    assert.equal(approved.status, 200);
    assert.equal(approved.data.status, 'approved');

    const recalled = await api(`/api/inquiries/${t.data.id}/reopen`, 'POST', auth(managerToken), {});
    assert.equal(recalled.status, 200);
    assert.equal(recalled.data.status, 'pending_approval');

    // Auditor lacks editDrafts -> 403
    const reapproved = await api(`/api/approvals/${t.data.id}/approve`, 'POST', auth(managerToken), {});
    assert.equal(reapproved.status, 200);
    const audDeny = await api(`/api/inquiries/${t.data.id}/reopen`, 'POST', auth(auditorToken), {});
    assert.equal(audDeny.status, 403);
  });

  it('auto-escalates breached normal-priority tickets to high priority and tags #sla-escalated when enabled', async () => {
    const currentRules = await api('/api/rules', 'GET', auth(managerToken));
    assert.equal(currentRules.status, 200);
    const enableRes = await api('/api/rules', 'PATCH', auth(managerToken), {
      ...currentRules.data,
      autoEscalateBreachedPriority: true,
    });
    assert.equal(enableRes.status, 200);
    assert.equal(enableRes.data.autoEscalateBreachedPriority, true);

    const normalTicket = await api('/api/inquiries', 'POST', auth(managerToken), {
      name: 'SLA Escalate Client',
      email: 'sla-esc@example.com',
      subject: 'General question about workspace plan',
      message: 'Could you share a summary of our monthly plan renewal terms?',
      channel: 'email',
    });
    assert.equal(normalTicket.status, 201);
    assert.equal(normalTicket.data.classification.priority, 'normal');

    const db = new DatabaseSync(tmpDb);
    const pastDeadline = new Date(Date.now() - 4 * 3600 * 1000).toISOString();
    db.prepare('UPDATE inquiries SET sla_deadline = ? WHERE id = ?').run(pastDeadline, normalTicket.data.id);
    db.close();

    const scanRes = await api('/api/sla/scan', 'POST', auth(managerToken));
    assert.equal(scanRes.status, 200);
    assert.ok(scanRes.data.escalatedCount >= 1);
    assert.ok(scanRes.data.escalatedIds.includes(normalTicket.data.id));

    const updatedList = await api('/api/inquiries', 'GET', auth(managerToken));
    const escalatedTicket = updatedList.data.find((x) => x.id === normalTicket.data.id);
    assert.equal(escalatedTicket.classification.priority, 'high');
    assert.ok(escalatedTicket.tags.includes('sla-escalated'));

    const activityRes = await api(`/api/inquiries/${normalTicket.data.id}/activity`, 'GET', auth(managerToken));
    assert.equal(activityRes.status, 200);
    assert.ok(activityRes.data.events.some((evt) => evt.type === 'sla_priority_escalated'));

    // Restore default rules cleanly
    await api('/api/rules', 'PATCH', auth(managerToken), { reset: true });
  });
});
