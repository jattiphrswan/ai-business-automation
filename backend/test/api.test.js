import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PORT = 4095;
const BASE = `http://localhost:${PORT}`;
const tmpSeed = path.resolve(import.meta.dirname, '../src/data/tmp_suite_seed.json');
const tmpDb = path.resolve(import.meta.dirname, '../src/data/tmp_suite_seed.db');

let serverProc;

async function api(route, method = 'GET', headers = {}, body) {
  const res = await fetch(`${BASE}${route}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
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

  it('enforces RBAC permissions across roles', async () => {
    const auditorCreate = await api('/api/inquiries', 'POST', { 'x-actor-role': 'auditor' }, {
      name: 'Blocked User', email: 'b@test.com', subject: 'Hello world', message: 'Auditor should not create inquiries.',
    });
    assert.equal(auditorCreate.status, 403);

    const agentRules = await api('/api/rules', 'PATCH', { 'x-actor-role': 'agent' }, {
      confidenceThreshold: 0.9, autoApproveLowRisk: true, slaHighPriorityHours: 2, slaNormalPriorityHours: 24, alwaysFlagCategories: ['billing'],
    });
    assert.equal(agentRules.status, 403);
  });

  it('handles full inquiry -> edit variables -> approve -> mail dispatch flow', async () => {
    const created = await api('/api/inquiries', 'POST', { 'x-actor-role': 'agent' }, {
      name: 'Ada Lovelace',
      email: 'ada@analytical.io',
      subject: 'Urgent refund request',
      message: 'Please process an urgent billing refund for our team account.',
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.status, 'pending_approval');

    const regenerated = await api(`/api/inquiries/${created.data.id}/regenerate`, 'POST', { 'x-actor-role': 'agent' }, {
      tone: 'empathetic',
    });
    assert.equal(regenerated.status, 200);
    assert.equal(regenerated.data.classification.method, 'rules-empathetic');

    const auditorRegen = await api(`/api/inquiries/${created.data.id}/regenerate`, 'POST', { 'x-actor-role': 'auditor' }, {
      tone: 'concise',
    });
    assert.equal(auditorRegen.status, 403);

    const edited = await api(`/api/inquiries/${created.data.id}/draft`, 'PATCH', { 'x-actor-role': 'agent' }, {
      draft: 'Hi {{name}}, refund for {{subject}} [{{refId}}] in {{category}} is approved.',
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.isEdited, true);

    const agentApprove = await api(`/api/approvals/${created.data.id}/approve`, 'POST', { 'x-actor-role': 'agent' }, {});
    assert.equal(agentApprove.status, 403);

    const supApprove = await api(`/api/approvals/${created.data.id}/approve`, 'POST', { 'x-actor-role': 'supervisor' }, {});
    assert.equal(supApprove.status, 200);
    assert.equal(supApprove.data.status, 'approved');

    const sent = await api(`/api/inquiries/${created.data.id}/send`, 'POST', { 'x-actor-role': 'supervisor' }, {});
    assert.equal(sent.status, 200);
    assert.equal(sent.data.status, 'sent');
    assert.equal(sent.data.delivery.provider, 'simulated');
    assert.match(sent.data.draft, /Ada Lovelace/);
    assert.match(sent.data.draft, new RegExp(created.data.id.slice(0, 8)));
  });

  it('processes bulk approve and bulk send atomically', async () => {
    const one = await api('/api/inquiries', 'POST', { 'x-actor-role': 'supervisor' }, {
      name: 'Grace Hopper', email: 'grace@navy.mil', subject: 'Urgent outage report', message: 'System outage needs immediate review asap.',
    });
    assert.equal(one.data.status, 'pending_approval');

    const bulkApprove = await api('/api/inquiries/bulk', 'POST', { 'x-actor-role': 'supervisor' }, {
      ids: [one.data.id], action: 'approve',
    });
    assert.equal(bulkApprove.status, 200);
    assert.equal(bulkApprove.data.processedCount, 1);

    const bulkSend = await api('/api/inquiries/bulk', 'POST', { 'x-actor-role': 'supervisor' }, {
      ids: [one.data.id], action: 'send',
    });
    assert.equal(bulkSend.status, 200);
    assert.equal(bulkSend.data.processedCount, 1);
  });

  it('authenticates webhooks, logs errors, and rotates secrets', async () => {
    const whInfo = await api('/api/webhooks', 'GET', { 'x-actor-role': 'supervisor' });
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

    const rotated = await api('/api/webhooks/rotate', 'POST', { 'x-actor-role': 'supervisor' });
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
      const agentAttempt = await api('/api/alerts', 'PATCH', { 'x-actor-role': 'agent' }, {
        enabled: true, provider: 'slack', webhookUrl: `http://127.0.0.1:${port}/hook`,
        notifyOnHighPriority: true, notifyOnEscalation: true, notifyOnDispatch: false,
      });
      assert.equal(agentAttempt.status, 403);

      const saved = await api('/api/alerts', 'PATCH', { 'x-actor-role': 'supervisor' }, {
        enabled: true, provider: 'slack', webhookUrl: `http://127.0.0.1:${port}/hook`,
        notifyOnHighPriority: true, notifyOnEscalation: true, notifyOnDispatch: false,
      });
      assert.equal(saved.status, 200);

      const testRes = await api('/api/alerts/test', 'POST', { 'x-actor-role': 'supervisor' }, {});
      assert.equal(testRes.status, 200);
      assert.equal(testRes.data.ok, true);

      await api('/api/inquiries', 'POST', { 'x-actor-role': 'agent' }, {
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
    const created = await api('/api/inquiries', 'POST', { 'x-actor-role': 'agent' }, {
      name: 'Linus Torvalds', email: 'linus@kernel.org', subject: 'Login 2FA question', message: 'Need help resetting my account hardware key.',
    });
    assert.equal(created.status, 201);

    const assigned = await api(`/api/inquiries/${created.data.id}/assign`, 'PATCH', { 'x-actor-role': 'agent' }, {
      assignee: 'Sarah Chen (Billing)',
    });
    assert.equal(assigned.status, 200);
    assert.equal(assigned.data.assignee, 'Sarah Chen (Billing)');

    const noted = await api(`/api/inquiries/${created.data.id}/notes`, 'POST', { 'x-actor-role': 'supervisor' }, {
      text: 'Verified customer domain ownership in CRM.',
    });
    assert.equal(noted.status, 201);
    assert.equal(noted.data.notes.length, 1);
    assert.equal(noted.data.notes[0].author, 'Lead Supervisor');

    const auditorNote = await api(`/api/inquiries/${created.data.id}/notes`, 'POST', { 'x-actor-role': 'auditor' }, {
      text: 'Should be blocked.',
    });
    assert.equal(auditorNote.status, 403);
  });

  it('auto-routes new inquiries by category and supports bulk assignment', async () => {
    const billing = await api('/api/inquiries', 'POST', { 'x-actor-role': 'agent' }, {
      name: 'Auto Route Customer', email: 'route@test.io', subject: 'Invoice copy please', message: 'Can you send me the March billing invoice copy?',
    });
    assert.equal(billing.status, 201);
    assert.equal(billing.data.classification.category, 'billing');
    assert.equal(billing.data.assignee, 'Sarah Chen (Billing)');

    const bulkAssign = await api('/api/inquiries/bulk', 'POST', { 'x-actor-role': 'supervisor' }, {
      ids: [billing.data.id], action: 'assign', assignee: 'Marcus Vance (Tech Ops)',
    });
    assert.equal(bulkAssign.status, 200);
    assert.equal(bulkAssign.data.processedCount, 1);

    const list = await api('/api/inquiries');
    const updated = list.data.find((x) => x.id === billing.data.id);
    assert.equal(updated.assignee, 'Marcus Vance (Tech Ops)');
  });

  it('archives and restores tickets singly and in bulk while updating metrics', async () => {
    const created = await api('/api/inquiries', 'POST', { 'x-actor-role': 'agent' }, {
      name: 'Archive Tester', email: 'arch@test.io', subject: 'Completed question', message: 'Thanks for resolving this question quickly.',
    });
    assert.equal(created.status, 201);

    const beforeDash = await api('/api/dashboard');
    const auditorArchive = await api(`/api/inquiries/${created.data.id}/archive`, 'PATCH', { 'x-actor-role': 'auditor' }, {
      archived: true,
    });
    assert.equal(auditorArchive.status, 403);

    const archived = await api(`/api/inquiries/${created.data.id}/archive`, 'PATCH', { 'x-actor-role': 'agent' }, {
      archived: true,
    });
    assert.equal(archived.status, 200);
    assert.ok(archived.data.archivedAt);

    const afterArchDash = await api('/api/dashboard');
    assert.equal(afterArchDash.data.total, beforeDash.data.total - 1);
    assert.equal(afterArchDash.data.archived, beforeDash.data.archived + 1);

    const restored = await api('/api/inquiries/bulk', 'POST', { 'x-actor-role': 'supervisor' }, {
      ids: [created.data.id], action: 'restore',
    });
    assert.equal(restored.status, 200);
    assert.equal(restored.data.processedCount, 1);

    const afterRestoreDash = await api('/api/dashboard');
    assert.equal(afterRestoreDash.data.total, beforeDash.data.total);
  });

  it('creates and deletes custom quick response templates with RBAC enforcement', async () => {
    const initial = await api('/api/templates');
    assert.equal(initial.status, 200);
    assert.ok(initial.data.length >= 5);

    const auditorCreate = await api('/api/templates', 'POST', { 'x-actor-role': 'auditor' }, {
      name: 'Blocked', category: 'general', text: 'Auditors cannot create templates.',
    });
    assert.equal(auditorCreate.status, 403);

    const agentCreated = await api('/api/templates', 'POST', { 'x-actor-role': 'agent' }, {
      name: 'SSO Help', category: 'account', text: 'Hi {{name}}, please share your IdP metadata XML.',
    });
    assert.equal(agentCreated.status, 201);
    const createdItem = agentCreated.data.find((t) => t.name === 'SSO Help');
    assert.ok(createdItem);

    const agentDelete = await api(`/api/templates/${createdItem.id}`, 'DELETE', { 'x-actor-role': 'agent' });
    assert.equal(agentDelete.status, 403);

    const supDelete = await api(`/api/templates/${createdItem.id}`, 'DELETE', { 'x-actor-role': 'supervisor' });
    assert.equal(supDelete.status, 200);
    assert.equal(supDelete.data.some((t) => t.id === createdItem.id), false);
  });

  it('detects SLA breaches and dispatches sweep alert when overdue tickets exist', async () => {
    const overdue = await api('/api/inquiries', 'POST', { 'x-actor-role': 'agent' }, {
      name: 'Overdue Client', email: 'sla@test.io', subject: 'Urgent production timeout', message: 'Production gateway outage urgent asap.',
    });
    assert.equal(overdue.status, 201);

    // Backdate sla_deadline directly in SQLite to simulate a breached ticket
    const db = new DatabaseSync(tmpDb);
    const pastDeadline = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
    db.prepare('UPDATE inquiries SET sla_deadline = ? WHERE id = ?').run(pastDeadline, overdue.data.id);
    db.close();

    const breaches = await api('/api/sla/breaches');
    assert.equal(breaches.status, 200);
    assert.ok(breaches.data.breachedCount >= 1);
    assert.ok(breaches.data.breachedInquiries.some((x) => x.id === overdue.data.id));

    const auditorScan = await api('/api/sla/scan', 'POST', { 'x-actor-role': 'auditor' });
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
      await api('/api/alerts', 'PATCH', { 'x-actor-role': 'supervisor' }, {
        enabled: true, provider: 'slack', webhookUrl: `http://127.0.0.1:${port}/sla`,
        notifyOnHighPriority: true, notifyOnEscalation: true, notifyOnDispatch: false,
      });

      const scan = await api('/api/sla/scan', 'POST', { 'x-actor-role': 'supervisor' });
      assert.equal(scan.status, 200);
      assert.equal(scan.data.alertDispatched, true);
      assert.equal(received.length, 1);
      assert.match(received[0].text, /FlowPilot SLA Breach Alert/);
    } finally {
      await new Promise((resolve) => receiver.close(resolve));
    }
  });

  it('updates CRM contact tier to VIP and auto-escalates future routine tickets', async () => {
    const contacts = await api('/api/contacts');
    const target = contacts.data.find((c) => c.email === 'ada@analytical.io');
    assert.ok(target);

    const auditorEdit = await api(`/api/contacts/${target.id}`, 'PATCH', { 'x-actor-role': 'auditor' }, {
      tier: 'vip',
    });
    assert.equal(auditorEdit.status, 403);

    const upgraded = await api(`/api/contacts/${target.id}`, 'PATCH', { 'x-actor-role': 'agent' }, {
      tier: 'vip',
      company: 'Analytical Engine Ltd',
      notes: 'Annual enterprise contract',
    });
    assert.equal(upgraded.status, 200);
    assert.equal(upgraded.data.tier, 'vip');
    assert.equal(upgraded.data.company, 'Analytical Engine Ltd');

    // Routine non-urgent message from a VIP contact should auto-escalate to high priority & approval queue
    const vipTicket = await api('/api/inquiries', 'POST', { 'x-actor-role': 'agent' }, {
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
    const byType = await api('/api/audit?type=contact_updated');
    assert.equal(byType.status, 200);
    assert.ok(byType.data.length >= 1);
    assert.ok(byType.data.every((entry) => entry.type === 'contact_updated'));

    const byRoleAndQuery = await api('/api/audit?type=contact_updated&role=agent&q=ada@analytical.io');
    assert.equal(byRoleAndQuery.status, 200);
    assert.ok(byRoleAndQuery.data.length >= 1);

    const noMatch = await api('/api/audit?role=auditor&q=nonexistent_xyz_999');
    assert.equal(noMatch.status, 200);
    assert.equal(noMatch.data.length, 0);
  });
});
