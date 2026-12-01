import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const jsonSeedPath = path.resolve(process.env.DATA_FILE || './src/data/store.json');
const dbPath = process.env.DB_FILE
  ? path.resolve(process.env.DB_FILE)
  : process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE.replace(/\.json$/i, '.db'))
  : path.resolve('./src/data/flowpilot.db');

export const DEFAULT_RULES = {
  confidenceThreshold: 0.85,
  autoApproveLowRisk: true,
  slaHighPriorityHours: 2,
  slaNormalPriorityHours: 24,
  alwaysFlagCategories: ['billing'],
};

export const DEFAULT_WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'fp_wh_dev_2026_flowpilot';

let dbInstance = null;

function getDb() {
  if (dbInstance) return dbInstance;

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS contacts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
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
  `);

  migrateFromJsonSeed(db);
  dbInstance = db;
  return db;
}

function migrateFromJsonSeed(db) {
  const existingCount = db.prepare('SELECT COUNT(*) AS count FROM inquiries').get().count;
  const hasSettings = db.prepare('SELECT COUNT(*) AS count FROM settings').get().count;
  if (existingCount > 0 || hasSettings > 0 || !fs.existsSync(jsonSeedPath)) return;

  const raw = JSON.parse(fs.readFileSync(jsonSeedPath, 'utf8'));
  const seed = {
    inquiries: raw.inquiries || [],
    contacts: raw.contacts || [],
    audit: raw.audit || [],
    rules: { ...DEFAULT_RULES, ...(raw.rules || {}) },
    webhookSecret: raw.webhookSecret || DEFAULT_WEBHOOK_SECRET,
    webhookLogs: raw.webhookLogs || [],
  };
  saveSnapshot(db, seed);
}

function saveSnapshot(db, store) {
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM contacts; DELETE FROM inquiries; DELETE FROM audit_logs; DELETE FROM webhook_logs;');

    const insertContact = db.prepare(
      'INSERT INTO contacts (id, name, email, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    );
    for (const c of store.contacts) {
      insertContact.run(c.id, c.name, c.email, c.createdAt, c.updatedAt);
    }

    const insertInquiry = db.prepare(`
      INSERT INTO inquiries (
        id, name, email, subject, message, channel, contact_id,
        classification_json, draft, status, decision_reason, is_edited,
        sla_target_hours, sla_deadline, sent_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const item of store.inquiries) {
      insertInquiry.run(
        item.id,
        item.name,
        item.email,
        item.subject,
        item.message,
        item.channel || 'web_form',
        item.contactId || '',
        JSON.stringify(item.classification || {}),
        item.draft,
        item.status,
        item.decisionReason || null,
        item.isEdited ? 1 : 0,
        item.slaTargetHours ?? null,
        item.slaDeadline || null,
        item.sentAt || null,
        item.createdAt,
        item.updatedAt || item.createdAt
      );
    }

    const insertAudit = db.prepare(
      'INSERT INTO audit_logs (id, type, entity_id, detail_json, at) VALUES (?, ?, ?, ?, ?)'
    );
    for (const entry of store.audit) {
      insertAudit.run(entry.id, entry.type, entry.entityId, JSON.stringify(entry.detail || {}), entry.at);
    }

    const insertWebhook = db.prepare(`
      INSERT INTO webhook_logs (
        id, at, status, outcome, inquiry_id, inquiry_status, channel, latency_ms, payload_json, error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const wh of store.webhookLogs || []) {
      insertWebhook.run(
        wh.id,
        wh.at,
        wh.status,
        wh.outcome,
        wh.inquiryId || null,
        wh.inquiryStatus || null,
        wh.channel || 'unknown',
        wh.latencyMs || 0,
        JSON.stringify(wh.payload || {}),
        wh.error || null
      );
    }

    const upsertSetting = db.prepare(
      'INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json'
    );
    upsertSetting.run('rules', JSON.stringify({ ...DEFAULT_RULES, ...(store.rules || {}) }));
    upsertSetting.run('webhookSecret', JSON.stringify(store.webhookSecret || DEFAULT_WEBHOOK_SECRET));

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getStorageInfo() {
  getDb();
  return { engine: 'sqlite', path: path.basename(dbPath) };
}

export function readStore() {
  const db = getDb();

  const contacts = db
    .prepare('SELECT id, name, email, created_at AS createdAt, updated_at AS updatedAt FROM contacts ORDER BY rowid ASC')
    .all();

  const inquiries = db
    .prepare('SELECT * FROM inquiries ORDER BY rowid ASC')
    .all()
    .map((row) => ({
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
      ...(row.sent_at ? { sentAt: row.sent_at } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));

  const audit = db
    .prepare('SELECT id, type, entity_id AS entityId, detail_json, at FROM audit_logs ORDER BY rowid ASC')
    .all()
    .map((row) => ({
      id: row.id,
      type: row.type,
      entityId: row.entityId,
      detail: JSON.parse(row.detail_json),
      at: row.at,
    }));

  const webhookLogs = db
    .prepare('SELECT * FROM webhook_logs ORDER BY rowid ASC')
    .all()
    .map((row) => ({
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
    }));

  const rulesRow = db.prepare("SELECT value_json FROM settings WHERE key = 'rules'").get();
  const secretRow = db.prepare("SELECT value_json FROM settings WHERE key = 'webhookSecret'").get();

  return {
    inquiries,
    contacts,
    audit,
    webhookLogs,
    rules: { ...DEFAULT_RULES, ...(rulesRow ? JSON.parse(rulesRow.value_json) : {}) },
    webhookSecret: secretRow ? JSON.parse(secretRow.value_json) : DEFAULT_WEBHOOK_SECRET,
  };
}

export function writeStore(store) {
  const db = getDb();
  saveSnapshot(db, store);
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
