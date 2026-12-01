import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

const file = path.resolve(process.env.DATA_FILE || './src/data/store.json');

export const DEFAULT_RULES = {
  confidenceThreshold: 0.85,
  autoApproveLowRisk: true,
  slaHighPriorityHours: 2,
  slaNormalPriorityHours: 24,
  alwaysFlagCategories: ['billing'],
};

export const DEFAULT_WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'fp_wh_dev_2026_flowpilot';

export function readStore() {
  if (!fs.existsSync(file)) {
    return {
      inquiries: [],
      contacts: [],
      audit: [],
      rules: { ...DEFAULT_RULES },
      webhookSecret: DEFAULT_WEBHOOK_SECRET,
      webhookLogs: [],
    };
  }
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    inquiries: parsed.inquiries || [],
    contacts: parsed.contacts || [],
    audit: parsed.audit || [],
    rules: { ...DEFAULT_RULES, ...(parsed.rules || {}) },
    webhookSecret: parsed.webhookSecret || DEFAULT_WEBHOOK_SECRET,
    webhookLogs: parsed.webhookLogs || [],
  };
}
export function writeStore(store) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(store, null, 2));
  fs.renameSync(temp, file);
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
