import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import pg from 'pg';
import { createDefaultUsers } from './auth.js';
import { DEFAULT_PLAYBOOKS } from './playbooks.js';

const backendRoot = path.resolve(import.meta.dirname, '../..');
const jsonSeedPath = path.resolve(backendRoot, process.env.DATA_FILE || './src/data/store.json');
const dbPath = process.env.DB_FILE
  ? path.resolve(backendRoot, process.env.DB_FILE)
  : process.env.DATA_FILE
    ? path.resolve(backendRoot, process.env.DATA_FILE.replace(/\.json$/i, '.db'))
    : path.resolve(backendRoot, './src/data/flowpilot.db');

export const DEFAULT_RULES = {
  confidenceThreshold: 0.85,
  autoApproveLowRisk: true,
  slaHighPriorityHours: 2,
  slaNormalPriorityHours: 24,
  alwaysFlagCategories: ['billing'],
  autoRouteByCategory: true,
  autoSlaMonitorEnabled: true,
  slaCheckIntervalMinutes: 5,
  autoEscalateBreachedPriority: false,
  enforcePiiGuard: true,
  categoryRoutes: {
    billing: 'Sarah Chen (Billing)',
    support: 'Marcus Vance (Tech Ops)',
    sales: 'Lead Supervisor',
    account: 'Priya Patel (Support)',
    general: '',
  },
};

export const DEFAULT_WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'fp_wh_dev_2026_flowpilot';

export const DEFAULT_ALERTS = {
  enabled: false,
  provider: 'slack',
  webhookUrl: '',
  notifyOnHighPriority: true,
  notifyOnEscalation: true,
  notifyOnDispatch: false,
  autoDigestEnabled: false,
  autoDigestIntervalHours: 24,
  autoDigestPeriodHours: 24,
  lastDigestDispatchedAt: null,
};

export const DEFAULT_TEMPLATES = [
  {
    id: 'refund',
    name: '💳 Refund Approved',
    category: 'billing',
    text: 'We have processed your request regarding "{{subject}}" and approved a full refund. The funds will reflect in your account within 3–5 business days.',
  },
  {
    id: 'more_info',
    name: '🔍 Request Details',
    category: 'general',
    text: 'Could you please reply with your account number, transaction ID, or a screenshot so we can investigate "{{subject}}" [Ref #{{refId}}] thoroughly?',
  },
  {
    id: 'escalate',
    name: '🛠️ Senior Escalation',
    category: 'support',
    text: 'Your request has been escalated to our senior operations team. We are actively investigating and will follow up shortly.',
  },
  {
    id: 'meeting',
    name: '📅 Schedule Call',
    category: 'sales',
    text: "We'd be glad to discuss tailored options with you directly. You can pick a 15-minute slot that fits your schedule here: https://cal.example.com/flowpilot",
  },
  {
    id: 'resolved',
    name: '✅ Issue Resolved',
    category: 'general',
    text: 'Everything has now been resolved on our end for "{{subject}}". Please verify when convenient and feel free to reach out if you have any other questions!',
  },
];

export const DEFAULT_KNOWLEDGE = [
  {
    id: 'kb-refund',
    title: 'Refund & Chargeback SLA Policy',
    category: 'billing',
    keywords: ['refund', 'chargeback', 'invoice', 'billing', 'credit'],
    content:
      'Eligible refund requests are reviewed within 24 hours and credited back to the original payment method within 3-5 business days.',
  },
  {
    id: 'kb-sla',
    title: 'Enterprise Multi-Region SLA Tiers',
    category: 'sales',
    keywords: ['enterprise', 'sla', 'pricing', 'quote', 'failover', 'multi-region'],
    content:
      'FlowPilot Enterprise plans include 99.99% uptime SLA guarantees, active-active multi-region failover, SSO/SAML, and dedicated onboarding starting at 50 seats.',
  },
  {
    id: 'kb-2fa',
    title: '2FA Lockout & Hardware Key Recovery',
    category: 'account',
    keywords: ['2fa', 'authenticator', 'locked', 'password', 'login', 'reset', 'hardware'],
    content:
      'For 2FA lockouts or hardware key resets, verify account domain ownership or backup recovery codes with an Admin before issuing a temporary recovery token.',
  },
  {
    id: 'kb-outage',
    title: 'Production Outage Escalation Protocol',
    category: 'support',
    keywords: ['outage', 'timeout', 'crash', 'down', 'error', 'bug'],
    content:
      'Production gateway outages and critical errors escalate immediately to senior engineering with status updates shared every 30 minutes.',
  },
];

export const DEFAULT_MACROS = [
  {
    id: 'macro-escalate-billing',
    name: 'Escalate Billing Review',
    description: 'Apply billing escalation draft, assign Sarah Chen (Billing), and log internal note.',
    replyTemplate:
      'Hi {{name}},\n\nI have escalated your request (#{{refId}} - "{{subject}}") to our Billing Lead for priority verification. We will follow up with a detailed update shortly.',
    assignTo: 'Sarah Chen (Billing)',
    addNote: 'Escalated to Billing Lead via Quick Macro.',
    action: 'none',
    hitCount: 0,
  },
  {
    id: 'macro-verify-2fa',
    name: 'Send Security Verification Steps',
    description: 'Apply verification template, assign Tech Ops, and pre-approve reply.',
    replyTemplate:
      'Hi {{name}},\n\nTo complete your account recovery request (#{{refId}}), please verify your registered company domain and share any backup recovery code on file.',
    assignTo: 'Marcus Vance (Tech Ops)',
    addNote: 'Requested domain ownership & recovery code verification.',
    action: 'approve',
    hitCount: 0,
  },
  {
    id: 'macro-resolve-close',
    name: 'Approve, Dispatch & Archive',
    description: 'Send resolution confirmation to customer and move ticket cleanly to Archive.',
    replyTemplate:
      'Hi {{name}},\n\nYour ticket (#{{refId}} - "{{subject}}") has been resolved. Reply anytime through the Customer Portal if you need further assistance!',
    assignTo: '',
    addNote: 'Resolved, dispatched, and archived via Quick Macro.',
    action: 'send_and_archive',
    hitCount: 0,
  },
];

const TABLE_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS contacts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    tier TEXT DEFAULT 'standard',
    company TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS inquiries (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    subject TEXT NOT NULL,
    message TEXT NOT NULL,
    channel TEXT NOT NULL,
    contact_id TEXT NOT NULL,
    classification_json TEXT NOT NULL,
    draft TEXT NOT NULL,
    status TEXT NOT NULL,
    decision_reason TEXT,
    is_edited INTEGER DEFAULT 0,
    sla_target_hours INTEGER,
    sla_deadline TEXT,
    delivery_json TEXT,
    assignee TEXT,
    notes_json TEXT,
    thread_json TEXT,
    csat_json TEXT,
    tags_json TEXT,
    snooze_json TEXT,
    checklist_json TEXT,
    archived_at TEXT,
    sent_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    detail_json TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS webhook_logs (
    id TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    status INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    inquiry_id TEXT,
    inquiry_status TEXT,
    channel TEXT NOT NULL,
    latency_ms INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    error TEXT
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
  );
`;

function mergeRules(rawRules) {
  const parsed = typeof rawRules === 'string' ? JSON.parse(rawRules) : rawRules || {};
  return {
    ...DEFAULT_RULES,
    ...parsed,
    categoryRoutes: { ...DEFAULT_RULES.categoryRoutes, ...(parsed.categoryRoutes || {}) },
  };
}
function loadSeedData() {
  if (!fs.existsSync(jsonSeedPath)) return null;
  const raw = JSON.parse(fs.readFileSync(jsonSeedPath, 'utf8'));
  return {
    inquiries: raw.inquiries || [],
    contacts: raw.contacts || [],
    audit: raw.audit || [],
    rules: mergeRules(raw.rules),
    webhookSecret: process.env.WEBHOOK_SECRET || raw.webhookSecret || DEFAULT_WEBHOOK_SECRET,
    webhookLogs: raw.webhookLogs || [],
    knowledge: raw.knowledge || [...DEFAULT_KNOWLEDGE],
    playbooks: raw.playbooks || DEFAULT_PLAYBOOKS.map((p) => ({ ...p, actions: { ...p.actions } })),
    macros: raw.macros || DEFAULT_MACROS.map((m) => ({ ...m })),
    users: raw.users || createDefaultUsers(),
    sessions: raw.sessions || [],
    notifications: raw.notifications || [],
    outboundWebhooks: raw.outboundWebhooks || [],
    outboundWebhookLogs: raw.outboundWebhookLogs || [],
    savedViewsByUser: raw.savedViewsByUser || {},
  };
}

function mapRowsToStore({ contacts, inquiries, auditRows, webhookRows, rulesJson, secretJson, alertsJson, templatesJson, knowledgeJson, playbooksJson, macrosJson, usersJson, sessionsJson, notificationsJson, outboundWebhooksJson, outboundWebhookLogsJson, savedViewsJson }) {
  return {
    contacts: contacts.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      tier: row.tier || 'standard',
      ...(row.company ? { company: row.company } : {}),
      ...(row.notes ? { notes: row.notes } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    inquiries: inquiries.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      subject: row.subject,
      message: row.message,
      channel: row.channel,
      contactId: row.contact_id,
      classification: JSON.parse(row.classification_json),
      draft: row.draft,
      status: row.status,
      ...(row.decision_reason ? { decisionReason: row.decision_reason } : {}),
      ...(row.is_edited ? { isEdited: true } : {}),
      ...(row.sla_target_hours != null ? { slaTargetHours: row.sla_target_hours } : {}),
      ...(row.sla_deadline ? { slaDeadline: row.sla_deadline } : {}),
      ...(row.delivery_json ? { delivery: JSON.parse(row.delivery_json) } : {}),
      ...(row.assignee ? { assignee: row.assignee } : {}),
      notes: row.notes_json ? JSON.parse(row.notes_json) : [],
      ...(row.thread_json ? { thread: JSON.parse(row.thread_json) } : {}),
      ...(row.csat_json ? { csat: JSON.parse(row.csat_json) } : {}),
      tags: row.tags_json ? JSON.parse(row.tags_json) : [],
      ...(row.snooze_json ? { snooze: JSON.parse(row.snooze_json) } : {}),
      checklist: row.checklist_json ? JSON.parse(row.checklist_json) : [],
      ...(row.archived_at ? { archivedAt: row.archived_at } : {}),
      ...(row.sent_at ? { sentAt: row.sent_at } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    audit: auditRows.map((row) => ({
      id: row.id,
      type: row.type,
      entityId: row.entity_id,
      detail: JSON.parse(row.detail_json),
      at: row.at,
    })),
    webhookLogs: webhookRows.map((row) => ({
      id: row.id,
      at: row.at,
      status: row.status,
      outcome: row.outcome,
      ...(row.inquiry_id ? { inquiryId: row.inquiry_id } : {}),
      ...(row.inquiry_status ? { inquiryStatus: row.inquiry_status } : {}),
      channel: row.channel,
      latencyMs: row.latency_ms,
      payload: JSON.parse(row.payload_json),
      ...(row.error ? { error: row.error } : {}),
    })),
    rules: mergeRules(rulesJson),
    webhookSecret: secretJson ? JSON.parse(secretJson) : DEFAULT_WEBHOOK_SECRET,
    alerts: { ...DEFAULT_ALERTS, ...(alertsJson ? JSON.parse(alertsJson) : {}) },
    templates: templatesJson ? JSON.parse(templatesJson) : [...DEFAULT_TEMPLATES],
    knowledge: knowledgeJson ? JSON.parse(knowledgeJson) : [...DEFAULT_KNOWLEDGE],
    playbooks: playbooksJson ? JSON.parse(playbooksJson) : DEFAULT_PLAYBOOKS.map((p) => ({ ...p, actions: { ...p.actions } })),
    macros: macrosJson ? JSON.parse(macrosJson) : DEFAULT_MACROS.map((m) => ({ ...m })),
    users: usersJson ? JSON.parse(usersJson) : createDefaultUsers(),
    sessions: sessionsJson ? JSON.parse(sessionsJson) : [],
    notifications: notificationsJson ? JSON.parse(notificationsJson) : [],
    outboundWebhooks: outboundWebhooksJson ? JSON.parse(outboundWebhooksJson) : [],
    outboundWebhookLogs: outboundWebhookLogsJson ? JSON.parse(outboundWebhookLogsJson) : [],
    savedViewsByUser: savedViewsJson ? JSON.parse(savedViewsJson) : {},
  };
}

// --- SQLite Adapter (Local & Persistent Disk) ---
async function createSqliteAdapter() {
  const { DatabaseSync } = await import('node:sqlite');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA journal_mode = WAL; ${TABLE_SCHEMA_SQL}`);
  const cols = new Set(db.prepare('PRAGMA table_info(inquiries)').all().map((c) => c.name));
  for (const [col, def] of [['delivery_json', 'TEXT'], ['assignee', 'TEXT'], ['notes_json', 'TEXT'], ['thread_json', 'TEXT'], ['csat_json', 'TEXT'], ['tags_json', 'TEXT'], ['snooze_json', 'TEXT'], ['checklist_json', 'TEXT'], ['archived_at', 'TEXT']]) {
    if (!cols.has(col)) db.exec(`ALTER TABLE inquiries ADD COLUMN ${col} ${def};`);
  }

  const contactCols = new Set(db.prepare('PRAGMA table_info(contacts)').all().map((c) => c.name));
  for (const [col, def] of [['tier', "TEXT DEFAULT 'standard'"], ['company', 'TEXT'], ['notes', 'TEXT']]) {
    if (!contactCols.has(col)) db.exec(`ALTER TABLE contacts ADD COLUMN ${col} ${def};`);
  }

  function write(store) {
    db.exec('BEGIN');
    try {
      db.exec('DELETE FROM contacts; DELETE FROM inquiries; DELETE FROM audit_logs; DELETE FROM webhook_logs;');

      const insContact = db.prepare(
        'INSERT INTO contacts (id, name, email, tier, company, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const c of store.contacts) {
        insContact.run(
          c.id, c.name, c.email, c.tier || 'standard', c.company || null, c.notes || null, c.createdAt, c.updatedAt
        );
      }

      const insInquiry = db.prepare(`
        INSERT INTO inquiries (
          id, name, email, subject, message, channel, contact_id,
          classification_json, draft, status, decision_reason, is_edited,
          sla_target_hours, sla_deadline, delivery_json, assignee, notes_json, thread_json, csat_json, tags_json, snooze_json, checklist_json, archived_at, sent_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const item of store.inquiries) {
        insInquiry.run(
          item.id, item.name, item.email, item.subject, item.message,
          item.channel || 'web_form', item.contactId || '', JSON.stringify(item.classification || {}),
          item.draft, item.status, item.decisionReason || null, item.isEdited ? 1 : 0,
          item.slaTargetHours ?? null, item.slaDeadline || null,
          item.delivery ? JSON.stringify(item.delivery) : null,
          item.assignee || null,
          item.notes?.length ? JSON.stringify(item.notes) : null,
          item.thread?.length ? JSON.stringify(item.thread) : null,
          item.csat ? JSON.stringify(item.csat) : null,
          item.tags?.length ? JSON.stringify(item.tags) : null,
          item.snooze ? JSON.stringify(item.snooze) : null,
          item.checklist?.length ? JSON.stringify(item.checklist) : null,
          item.archivedAt || null,
          item.sentAt || null,
          item.createdAt, item.updatedAt || item.createdAt
        );
      }

      const insAudit = db.prepare('INSERT INTO audit_logs (id, type, entity_id, detail_json, at) VALUES (?, ?, ?, ?, ?)');
      for (const a of store.audit) insAudit.run(a.id, a.type, a.entityId, JSON.stringify(a.detail || {}), a.at);

      const insWh = db.prepare(`
        INSERT INTO webhook_logs (
          id, at, status, outcome, inquiry_id, inquiry_status, channel, latency_ms, payload_json, error
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const w of store.webhookLogs || []) {
        insWh.run(
          w.id, w.at, w.status, w.outcome, w.inquiryId || null, w.inquiryStatus || null,
          w.channel || 'unknown', w.latencyMs || 0, JSON.stringify(w.payload || {}), w.error || null
        );
      }

      const upsert = db.prepare(
        'INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json'
      );
      upsert.run('rules', JSON.stringify({ ...DEFAULT_RULES, ...(store.rules || {}) }));
      upsert.run('webhookSecret', JSON.stringify(store.webhookSecret || DEFAULT_WEBHOOK_SECRET));
      upsert.run('alerts', JSON.stringify({ ...DEFAULT_ALERTS, ...(store.alerts || {}) }));
      upsert.run('templates', JSON.stringify(store.templates || DEFAULT_TEMPLATES));
      upsert.run('knowledge', JSON.stringify(store.knowledge || DEFAULT_KNOWLEDGE));
      upsert.run('playbooks', JSON.stringify(store.playbooks || DEFAULT_PLAYBOOKS));
      upsert.run('macros', JSON.stringify(store.macros || DEFAULT_MACROS));
      upsert.run('users', JSON.stringify(store.users || createDefaultUsers()));
      upsert.run('sessions', JSON.stringify((store.sessions || []).slice(0, 100)));
      upsert.run('notifications', JSON.stringify((store.notifications || []).slice(0, 100)));
      upsert.run('outboundWebhooks', JSON.stringify((store.outboundWebhooks || []).slice(0, 30)));
      upsert.run('outboundWebhookLogs', JSON.stringify((store.outboundWebhookLogs || []).slice(0, 30)));
      upsert.run('savedViewsByUser', JSON.stringify(store.savedViewsByUser || {}));
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  const countInq = db.prepare('SELECT COUNT(*) AS count FROM inquiries').get().count;
  const countSet = db.prepare('SELECT COUNT(*) AS count FROM settings').get().count;
  if (countInq === 0 && countSet === 0) {
    const seed = loadSeedData();
    if (seed) write(seed);
  }

  return {
    info: () => ({ engine: 'sqlite', path: path.basename(dbPath) }),
    read: async () => {
      const contacts = db.prepare('SELECT * FROM contacts ORDER BY rowid ASC').all();
      const inquiries = db.prepare('SELECT * FROM inquiries ORDER BY rowid ASC').all();
      const auditRows = db.prepare('SELECT * FROM audit_logs ORDER BY rowid ASC').all();
      const webhookRows = db.prepare('SELECT * FROM webhook_logs ORDER BY rowid ASC').all();
      const rulesRow = db.prepare("SELECT value_json FROM settings WHERE key = 'rules'").get();
      const secretRow = db.prepare("SELECT value_json FROM settings WHERE key = 'webhookSecret'").get();
      const alertsRow = db.prepare("SELECT value_json FROM settings WHERE key = 'alerts'").get();
      const templatesRow = db.prepare("SELECT value_json FROM settings WHERE key = 'templates'").get();
      const knowledgeRow = db.prepare("SELECT value_json FROM settings WHERE key = 'knowledge'").get();
      const playbooksRow = db.prepare("SELECT value_json FROM settings WHERE key = 'playbooks'").get();
      const macrosRow = db.prepare("SELECT value_json FROM settings WHERE key = 'macros'").get();
      const usersRow = db.prepare("SELECT value_json FROM settings WHERE key = 'users'").get();
      const sessionsRow = db.prepare("SELECT value_json FROM settings WHERE key = 'sessions'").get();
      const notificationsRow = db.prepare("SELECT value_json FROM settings WHERE key = 'notifications'").get();
      const outboundWebhooksRow = db.prepare("SELECT value_json FROM settings WHERE key = 'outboundWebhooks'").get();
      const outboundWebhookLogsRow = db.prepare("SELECT value_json FROM settings WHERE key = 'outboundWebhookLogs'").get();
      const savedViewsRow = db.prepare("SELECT value_json FROM settings WHERE key = 'savedViewsByUser'").get();
      return mapRowsToStore({
        contacts,
        inquiries,
        auditRows,
        webhookRows,
        rulesJson: rulesRow?.value_json,
        secretJson: secretRow?.value_json,
        alertsJson: alertsRow?.value_json,
        templatesJson: templatesRow?.value_json,
        knowledgeJson: knowledgeRow?.value_json,
        playbooksJson: playbooksRow?.value_json,
        macrosJson: macrosRow?.value_json,
        usersJson: usersRow?.value_json,
        sessionsJson: sessionsRow?.value_json,
        notificationsJson: notificationsRow?.value_json,
        outboundWebhooksJson: outboundWebhooksRow?.value_json,
        outboundWebhookLogsJson: outboundWebhookLogsRow?.value_json,
        savedViewsJson: savedViewsRow?.value_json,
      });
    },
    write: async (store) => write(store),
  };
}

// --- PostgreSQL Adapter (Render Managed Postgres / External Postgres) ---
async function createPostgresAdapter(connectionString) {
  const isLocal = /localhost|127\.0\.0\.1/i.test(connectionString);
  const pool = new pg.Pool({
    connectionString,
    ssl: process.env.PGSSL === 'false' || isLocal ? false : { rejectUnauthorized: false },
  });

  await pool.query(TABLE_SCHEMA_SQL);

  // Use serial order columns so array ordering matches insertion order reliably across queries
  await pool.query(`
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS seq BIGSERIAL;
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS tier TEXT DEFAULT 'standard';
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS company TEXT;
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS notes TEXT;
    ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS seq BIGSERIAL;
    ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS delivery_json TEXT;
    ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS assignee TEXT;
    ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS notes_json TEXT;
    ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS thread_json TEXT;
    ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS csat_json TEXT;
    ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS tags_json TEXT;
    ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS snooze_json TEXT;
    ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS checklist_json TEXT;
    ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS archived_at TEXT;
    ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS seq BIGSERIAL;
    ALTER TABLE webhook_logs ADD COLUMN IF NOT EXISTS seq BIGSERIAL;
  `);

  async function write(store) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM contacts; DELETE FROM inquiries; DELETE FROM audit_logs; DELETE FROM webhook_logs;');

      for (const c of store.contacts) {
        await client.query(
          'INSERT INTO contacts (id, name, email, tier, company, notes, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
          [c.id, c.name, c.email, c.tier || 'standard', c.company || null, c.notes || null, c.createdAt, c.updatedAt]
        );
      }

      for (const item of store.inquiries) {
        await client.query(
          `INSERT INTO inquiries (
            id, name, email, subject, message, channel, contact_id,
            classification_json, draft, status, decision_reason, is_edited,
            sla_target_hours, sla_deadline, delivery_json, assignee, notes_json, thread_json, csat_json, tags_json, snooze_json, checklist_json, archived_at, sent_at, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
          [
            item.id, item.name, item.email, item.subject, item.message,
            item.channel || 'web_form', item.contactId || '', JSON.stringify(item.classification || {}),
            item.draft, item.status, item.decisionReason || null, item.isEdited ? 1 : 0,
            item.slaTargetHours ?? null, item.slaDeadline || null,
            item.delivery ? JSON.stringify(item.delivery) : null,
            item.assignee || null,
            item.notes?.length ? JSON.stringify(item.notes) : null,
            item.thread?.length ? JSON.stringify(item.thread) : null,
            item.csat ? JSON.stringify(item.csat) : null,
            item.tags?.length ? JSON.stringify(item.tags) : null,
            item.snooze ? JSON.stringify(item.snooze) : null,
            item.checklist?.length ? JSON.stringify(item.checklist) : null,
            item.archivedAt || null,
            item.sentAt || null,
            item.createdAt, item.updatedAt || item.createdAt,
          ]
        );
      }

      for (const a of store.audit) {
        await client.query(
          'INSERT INTO audit_logs (id, type, entity_id, detail_json, at) VALUES ($1, $2, $3, $4, $5)',
          [a.id, a.type, a.entityId, JSON.stringify(a.detail || {}), a.at]
        );
      }

      for (const w of store.webhookLogs || []) {
        await client.query(
          `INSERT INTO webhook_logs (
            id, at, status, outcome, inquiry_id, inquiry_status, channel, latency_ms, payload_json, error
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            w.id, w.at, w.status, w.outcome, w.inquiryId || null, w.inquiryStatus || null,
            w.channel || 'unknown', w.latencyMs || 0, JSON.stringify(w.payload || {}), w.error || null,
          ]
        );
      }

      await client.query(
        'INSERT INTO settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json',
        ['rules', JSON.stringify({ ...DEFAULT_RULES, ...(store.rules || {}) })]
      );
      await client.query(
        'INSERT INTO settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json',
        ['webhookSecret', JSON.stringify(store.webhookSecret || DEFAULT_WEBHOOK_SECRET)]
      );
      await client.query(
        'INSERT INTO settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json',
        ['alerts', JSON.stringify({ ...DEFAULT_ALERTS, ...(store.alerts || {}) })]
      );
      await client.query(
        'INSERT INTO settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json',
        ['templates', JSON.stringify(store.templates || DEFAULT_TEMPLATES)]
      );
      await client.query(
        'INSERT INTO settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json',
        ['knowledge', JSON.stringify(store.knowledge || DEFAULT_KNOWLEDGE)]
      );
      await client.query(
        'INSERT INTO settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json',
        ['playbooks', JSON.stringify(store.playbooks || DEFAULT_PLAYBOOKS)]
      );
      await client.query(
        'INSERT INTO settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json',
        ['macros', JSON.stringify(store.macros || DEFAULT_MACROS)]
      );
      await client.query(
        'INSERT INTO settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json',
        ['users', JSON.stringify(store.users || createDefaultUsers())]
      );
      await client.query(
        'INSERT INTO settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json',
        ['sessions', JSON.stringify((store.sessions || []).slice(0, 100))]
      );
      await client.query(
        'INSERT INTO settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json',
        ['notifications', JSON.stringify((store.notifications || []).slice(0, 100))]
      );
      await client.query(
        'INSERT INTO settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json',
        ['outboundWebhooks', JSON.stringify((store.outboundWebhooks || []).slice(0, 30))]
      );
      await client.query(
        'INSERT INTO settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json',
        ['outboundWebhookLogs', JSON.stringify((store.outboundWebhookLogs || []).slice(0, 30))]
      );
      await client.query(
        'INSERT INTO settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json',
        ['savedViewsByUser', JSON.stringify(store.savedViewsByUser || {})]
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  const { rows: countInq } = await pool.query('SELECT COUNT(*)::int AS count FROM inquiries');
  const { rows: countSet } = await pool.query('SELECT COUNT(*)::int AS count FROM settings');
  if (countInq[0].count === 0 && countSet[0].count === 0) {
    const seed = loadSeedData();
    if (seed) await write(seed);
  }

  return {
    info: () => ({ engine: 'postgresql', path: 'managed-postgres' }),
    read: async () => {
      const [cRes, iRes, aRes, wRes, sRes] = await Promise.all([
        pool.query('SELECT * FROM contacts ORDER BY seq ASC'),
        pool.query('SELECT * FROM inquiries ORDER BY seq ASC'),
        pool.query('SELECT * FROM audit_logs ORDER BY seq ASC'),
        pool.query('SELECT * FROM webhook_logs ORDER BY seq ASC'),
        pool.query('SELECT key, value_json FROM settings'),
      ]);
      const settingsMap = Object.fromEntries(sRes.rows.map((r) => [r.key, r.value_json]));
      return mapRowsToStore({
        contacts: cRes.rows,
        inquiries: iRes.rows,
        auditRows: aRes.rows,
        webhookRows: wRes.rows,
        rulesJson: settingsMap.rules,
        secretJson: settingsMap.webhookSecret,
        alertsJson: settingsMap.alerts,
        templatesJson: settingsMap.templates,
        knowledgeJson: settingsMap.knowledge,
        playbooksJson: settingsMap.playbooks,
        macrosJson: settingsMap.macros,
        usersJson: settingsMap.users,
        sessionsJson: settingsMap.sessions,
        notificationsJson: settingsMap.notifications,
        outboundWebhooksJson: settingsMap.outboundWebhooks,
        outboundWebhookLogsJson: settingsMap.outboundWebhookLogs,
        savedViewsJson: settingsMap.savedViewsByUser,
      });
    },
    write,
  };
}

let adapterPromise = null;

async function getAdapter() {
  if (!adapterPromise) {
    adapterPromise = process.env.DATABASE_URL
      ? createPostgresAdapter(process.env.DATABASE_URL)
      : createSqliteAdapter();
  }
  return adapterPromise;
}

export async function initStore() {
  await getAdapter();
}

export async function getStorageInfo() {
  const adapter = await getAdapter();
  return adapter.info();
}

export async function readStore() {
  const adapter = await getAdapter();
  return adapter.read();
}

export async function writeStore(store) {
  const adapter = await getAdapter();
  return adapter.write(store);
}

export function logAudit(store, type, entityId, detail) {
  store.audit.unshift({ id: crypto.randomUUID(), type, entityId, detail, at: new Date().toISOString() });
}

export function recordWebhookLog(store, entry) {
  store.webhookLogs.unshift({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    ...entry,
  });
  if (store.webhookLogs.length > 25) {
    store.webhookLogs = store.webhookLogs.slice(0, 25);
  }
}

export function pushNotification(store, entry) {
  if (!Array.isArray(store.notifications)) store.notifications = [];
  store.notifications.unshift({
    id: crypto.randomUUID(),
    type: entry.type || 'info',
    severity: entry.severity || 'info',
    title: entry.title,
    body: entry.body || '',
    inquiryId: entry.inquiryId || null,
    assignee: entry.assignee || null,
    audienceRoles: Array.isArray(entry.audienceRoles) ? entry.audienceRoles : null,
    actor: entry.actor || 'system',
    readByUserIds: [],
    at: new Date().toISOString(),
  });
  if (store.notifications.length > 100) {
    store.notifications = store.notifications.slice(0, 100);
  }
}
