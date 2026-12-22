import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import crypto from 'node:crypto';
import { z } from 'zod';
import {
  initStore,
  readStore,
  writeStore,
  logAudit,
  recordWebhookLog,
  pushNotification,
  getStorageInfo,
  DEFAULT_RULES,
  DEFAULT_ALERTS,
} from './services/store.js';
import { analyzeAndDraft, regenerateDraft } from './services/ai.js';
import { sendCustomerEmail, getMailerStatus, verifyMailerConnection, sendTestEmail } from './services/mailer.js';
import { sendAlertNotification, dispatchOutboundEventWebhooks } from './services/alerts.js';
import { evaluatePlaybooks } from './services/playbooks.js';
import { scanSensitiveContent, redactSensitiveContent } from './services/pii.js';
import {
  ROLE_DEFAULT_PERMISSIONS,
  hashPassword,
  verifyPassword,
  sanitizeUser,
  hasPermission,
  canAccessInquiry,
  createSessionRecord,
  isSessionExpired,
} from './services/auth.js';

const app = express();
app.set('trust proxy', 1);
const port = Number(process.env.PORT || 4000);
const frontendOrigin = process.env.FRONTEND_ORIGIN || 'http://localhost:5173';
const allowedOrigins = new Set(
  [
    frontendOrigin,
    process.env.RENDER_EXTERNAL_URL,
    'http://localhost:5173',
    'http://localhost:4000',
    ...(process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()),
  ].filter(Boolean)
);

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", ...allowedOrigins],
      },
    },
  })
);
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.has(origin) || process.env.STRICT_CORS !== 'true') {
        return callback(null, true);
      }
      const corsErr = new Error('Not allowed by CORS policy');
      corsErr.status = 403;
      return callback(corsErr);
    },
    credentials: true,
  })
);
app.use(express.json({ limit: '64kb' }));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Input validation schemas
const inquirySchema = z.object({
  name: z.string().trim().min(2, 'Name is required').max(120),
  email: z.string().trim().email('Invalid email address').max(255),
  subject: z.string().trim().min(3, 'Subject must be at least 3 characters').max(200),
  message: z.string().trim().min(10, 'Message must be at least 10 characters').max(5000),
  channel: z.enum(['web_form', 'email', 'whatsapp', 'stripe_webhook']).default('web_form'),
});

const draftEditSchema = z.object({
  draft: z.string().trim().min(5, 'Draft must be at least 5 characters').max(10000),
  expectedUpdatedAt: z.string().trim().optional(),
});

const presenceSchema = z.object({
  mode: z.enum(['viewing', 'editing']).default('viewing'),
});

const regenerateSchema = z.object({
  tone: z.enum(['professional', 'empathetic', 'concise']).default('professional'),
});

const alertsSchema = z.object({
  enabled: z.boolean(),
  provider: z.enum(['slack', 'discord', 'custom']),
  webhookUrl: z.string().trim().max(500).refine(
    (val) => val === '' || /^https?:\/\/.+/i.test(val),
    'Webhook URL must be blank or start with http:// / https://'
  ),
  notifyOnHighPriority: z.boolean(),
  notifyOnEscalation: z.boolean(),
  notifyOnDispatch: z.boolean(),
  autoDigestEnabled: z.boolean().optional(),
  autoDigestIntervalHours: z.number().int().min(1).max(168).optional(),
  autoDigestPeriodHours: z.number().int().min(1).max(168).optional(),
});

const assignSchema = z.object({
  assignee: z.string().trim().max(80),
});

const noteSchema = z.object({
  text: z.string().trim().min(2, 'Note must be at least 2 characters').max(1000),
});

const checklistItemSchema = z.object({
  text: z.string().trim().min(2, 'Checklist item must be at least 2 characters').max(200),
});

const checklistPatchSchema = z.object({
  done: z.boolean().optional(),
  text: z.string().trim().min(2).max(200).optional(),
});

const templateSchema = z.object({
  name: z.string().trim().min(2, 'Template name is required').max(60),
  category: z.enum(['billing', 'sales', 'support', 'account', 'general']).default('general'),
  text: z.string().trim().min(10, 'Template body must be at least 10 characters').max(4000),
});

const contactUpdateSchema = z.object({
  tier: z.enum(['standard', 'enterprise', 'vip']),
  company: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(500).optional(),
});

const contactCreateSchema = z.object({
  name: z.string().trim().min(2, 'Contact name is required').max(120),
  email: z.string().trim().email('Valid email address is required').max(255),
  tier: z.enum(['standard', 'enterprise', 'vip']).default('standard'),
  company: z.string().trim().max(120).optional().default(''),
  notes: z.string().trim().max(500).optional().default(''),
});

const rulesSchema = z.object({
  confidenceThreshold: z.number().min(0.5).max(0.99),
  autoApproveLowRisk: z.boolean(),
  slaHighPriorityHours: z.number().int().min(1).max(48),
  slaNormalPriorityHours: z.number().int().min(2).max(168),
  alwaysFlagCategories: z.array(z.enum(['billing', 'sales', 'support', 'account', 'general'])),
  autoRouteByCategory: z.boolean().default(true),
  autoSlaMonitorEnabled: z.boolean().default(true),
  slaCheckIntervalMinutes: z.number().int().min(1).max(60).default(5),
  autoEscalateBreachedPriority: z.boolean().default(false),
  enforcePiiGuard: z.boolean().default(true),
  categoryRoutes: z.record(
    z.enum(['billing', 'sales', 'support', 'account', 'general']),
    z.string().trim().max(80)
  ).default(DEFAULT_RULES.categoryRoutes),
});

const verifyMailerSchema = z.object({
  testEmail: z.string().trim().email('Valid email address is required').optional(),
});

const knowledgeSchema = z.object({
  title: z.string().trim().min(2, 'Article title is required').max(120),
  category: z.enum(['billing', 'sales', 'support', 'account', 'general']).default('general'),
  keywords: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  content: z.string().trim().min(10, 'Policy content must be at least 10 characters').max(2000),
});

const playbookSchema = z.object({
  name: z.string().trim().min(2, 'Playbook name is required').max(120),
  enabled: z.boolean().default(true),
  matchField: z.enum(['text', 'category', 'channel', 'email_domain']),
  matchOperator: z.enum(['contains', 'equals']).default('contains'),
  matchValue: z.string().trim().min(1, 'Trigger match value is required').max(120),
  actions: z.object({
    setPriority: z.enum(['', 'high', 'normal']).default(''),
    forceApproval: z.boolean().default(false),
    assignTo: z.string().trim().max(80).default(''),
    upgradeContactTier: z.enum(['', 'enterprise', 'vip']).default(''),
    addNote: z.string().trim().max(400).default(''),
  }),
});

const simulatePlaybooksSchema = z.object({
  name: z.string().trim().max(120).optional().default('Preview Customer'),
  email: z.string().trim().email('Valid email address is required'),
  subject: z.string().trim().min(2, 'Subject is required').max(200),
  message: z.string().trim().min(4, 'Message is required').max(5000),
  channel: z.enum(['web_form', 'email', 'whatsapp', 'stripe_webhook']).default('web_form'),
});

const macroSchema = z.object({
  name: z.string().trim().min(2, 'Macro name is required').max(80),
  description: z.string().trim().max(200).optional().default(''),
  replyTemplate: z.string().trim().max(4000).optional().default(''),
  assignTo: z.string().trim().max(80).optional().default(''),
  addNote: z.string().trim().max(500).optional().default(''),
  action: z.enum(['none', 'approve', 'send', 'send_and_archive', 'archive']).default('none'),
});

const OUTBOUND_WEBHOOK_EVENTS = [
  'inquiry.created',
  'inquiry.approved',
  'inquiry.sent',
  'ticket.merged',
  'csat.submitted',
  'sla.breached',
];

const outboundWebhookSchema = z.object({
  name: z.string().trim().min(2, 'Subscription name is required').max(80),
  url: z
    .string()
    .trim()
    .url('Valid HTTP/HTTPS endpoint URL is required')
    .refine((val) => /^https?:\/\//i.test(val), 'Endpoint URL must start with http:// or https://'),
  events: z.array(z.enum(['inquiry.created', 'inquiry.approved', 'inquiry.sent', 'ticket.merged', 'csat.submitted', 'sla.breached'])).min(1, 'Select at least one event'),
  signingSecret: z.string().trim().max(120).optional().default(''),
});

const bulkSchema = z.object({
  ids: z.array(z.string().min(1)).min(1, 'Select at least one inquiry').max(100),
  action: z.enum(['approve', 'send', 'assign', 'archive', 'restore', 'macro', 'tag', 'snooze', 'unsnooze', 'triage']),
  assignee: z.string().trim().max(80).optional(),
  macroId: z.string().trim().max(80).optional(),
  tag: z.string().trim().max(40).optional(),
  snoozeMinutes: z.number().int().min(1).max(43200).optional(),
  snoozeReason: z.string().trim().max(180).optional(),
  category: z.enum(['billing', 'support', 'sales', 'account', 'general']).optional(),
  priority: z.enum(['high', 'normal']).optional(),
});

const replySchema = z.object({
  message: z.string().trim().min(2, 'Reply message must be at least 2 characters').max(5000),
});

const reopenSchema = z.object({
  reason: z.string().trim().max(300).optional().default(''),
});

const publicPortalLookupSchema = z.object({
  email: z.string().trim().email('Valid email address is required'),
  ref: z.string().trim().min(4, 'Ticket reference is required').max(64),
});

const publicPortalReplySchema = z.object({
  email: z.string().trim().email('Valid email address is required'),
  ref: z.string().trim().min(4, 'Ticket reference is required').max(64),
  message: z.string().trim().min(2, 'Reply message must be at least 2 characters').max(5000),
});

const publicPortalRateSchema = z.object({
  email: z.string().trim().email('Valid email address is required'),
  ref: z.string().trim().min(4, 'Ticket reference is required').max(64),
  rating: z.number().int().min(1, 'Rating must be between 1 and 5').max(5, 'Rating must be between 1 and 5'),
  comment: z.string().trim().max(1000).optional().default(''),
});

const savedViewSchema = z.object({
  name: z.string().trim().min(2, 'View name must be at least 2 characters').max(40),
  activeTab: z.enum(['inquiries', 'approvals', 'archived']).default('inquiries'),
  selectedCategory: z.string().trim().max(40).default('all'),
  selectedStatus: z.string().trim().max(40).default('all'),
  selectedOwner: z.string().trim().max(80).default('all'),
  selectedTag: z.string().trim().max(40).default('all'),
  quickView: z.enum(['all', 'mine', 'sla_risk', 'unassigned', 'low_csat', 'snoozed']).default('all'),
  searchQuery: z.string().trim().max(120).default(''),
});

const snoozeTicketSchema = z.object({
  minutes: z.number().int().min(1).max(43200).optional(),
  until: z.string().trim().optional(),
  reason: z.string().trim().max(180).optional().default(''),
});

const triageOverrideSchema = z
  .object({
    category: z.enum(['billing', 'support', 'sales', 'account', 'general']).optional(),
    priority: z.enum(['high', 'normal']).optional(),
  })
  .refine((v) => v.category !== undefined || v.priority !== undefined, {
    message: 'Provide category or priority to re-triage this ticket.',
  });

const loginSchema = z.object({
  email: z.string().trim().email('Valid email is required'),
  password: z.string().min(1, 'Password is required'),
});

const createUserSchema = z.object({
  name: z.string().trim().min(2, 'Name is required').max(80),
  email: z.string().trim().email('Valid email is required').max(160),
  password: z.string().min(6, 'Password must be at least 6 characters').max(120),
  role: z.enum(['admin', 'manager', 'employee', 'auditor']),
  title: z.string().trim().max(80).optional(),
});

const updatePermissionsSchema = z.object({
  role: z.enum(['admin', 'manager', 'employee', 'auditor']).optional(),
  active: z.boolean().optional(),
  resetToRoleDefaults: z.boolean().optional(),
  permissions: z.record(z.boolean()).optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(6, 'New password must be at least 6 characters').max(120),
});

const adminResetPasswordSchema = z.object({
  newPassword: z.string().min(6, 'New password must be at least 6 characters').max(120),
});

// Login Brute-Force Rate Limiting (per IP + email)
const LOGIN_MAX_ATTEMPTS = Math.max(1, Number(process.env.LOGIN_MAX_ATTEMPTS || 5));
const LOGIN_WINDOW_MS = Math.max(1000, Number(process.env.LOGIN_WINDOW_MS || 15 * 60 * 1000));
const loginFailures = new Map();

function getLoginAttemptKey(req, email = '') {
  let ip = req.ip || req.socket?.remoteAddress || 'unknown';
  if (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') {
    ip = 'loopback';
  }
  return `${ip}:${String(email).toLowerCase().trim()}`;
}

function getRateLimitStatus(key) {
  const entry = loginFailures.get(key);
  if (!entry) return { blocked: false, retryAfterSec: 0 };
  if (Date.now() - entry.firstFailedAt > LOGIN_WINDOW_MS) {
    loginFailures.delete(key);
    return { blocked: false, retryAfterSec: 0 };
  }
  if (entry.count >= LOGIN_MAX_ATTEMPTS) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.firstFailedAt + LOGIN_WINDOW_MS - Date.now()) / 1000));
    return { blocked: true, retryAfterSec };
  }
  return { blocked: false, retryAfterSec: 0 };
}

function recordFailedLoginAttempt(key) {
  const now = Date.now();
  const prev = loginFailures.get(key);
  if (!prev || now - prev.firstFailedAt > LOGIN_WINDOW_MS) {
    loginFailures.set(key, { count: 1, firstFailedAt: now });
    return 1;
  }
  prev.count += 1;
  return prev.count;
}

// Authentication & Authorization Helpers & Live Presence Tracker
const sseClients = new Set();
const PRESENCE_TTL_MS = 45 * 1000;
const ticketPresenceMap = new Map();

function pruneExpiredPresence(nowMs = Date.now()) {
  for (const [inquiryId, userMap] of ticketPresenceMap.entries()) {
    for (const [uid, rec] of userMap.entries()) {
      if (rec.expiresAt <= nowMs) userMap.delete(uid);
    }
    if (userMap.size === 0) ticketPresenceMap.delete(inquiryId);
  }
}

function getScopedPresenceSnapshot(store, user) {
  pruneExpiredPresence();
  const snapshot = {};
  for (const [inquiryId, userMap] of ticketPresenceMap.entries()) {
    const inquiry = store.inquiries.find((i) => i.id === inquiryId);
    if (!inquiry || !canAccessInquiry(user, inquiry)) continue;
    snapshot[inquiryId] = Array.from(userMap.values()).map(({ userId, userName, role, mode, at }) => ({
      userId,
      userName,
      role,
      mode,
      at,
    }));
  }
  return snapshot;
}

function clearUserPresence(userId) {
  let removed = false;
  for (const [inquiryId, userMap] of ticketPresenceMap.entries()) {
    if (userMap.delete(userId)) {
      removed = true;
      if (userMap.size === 0) ticketPresenceMap.delete(inquiryId);
    }
  }
  return removed;
}

function sendSseEvent(res, eventName, payload) {
  try {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
  } catch {
    // Disconnected client cleanup handled via request close event
  }
}

function broadcastSync(reason, { targetUserId = null, actor = '' } = {}) {
  const payload = {
    reason,
    at: new Date().toISOString(),
    ...(targetUserId ? { targetUserId } : {}),
    ...(actor ? { actor } : {}),
  };
  const targetedSecurity = ['permissions_updated', 'user_deactivated', 'user_password_reset'].includes(reason);
  for (const client of sseClients) {
    if (targetedSecurity && targetUserId) {
      if (client.userId === targetUserId || client.role === 'admin') {
        sendSseEvent(client.res, 'sync', payload);
      }
    } else {
      sendSseEvent(client.res, 'sync', payload);
    }
  }
}

function disconnectUserStreams(userId) {
  if (clearUserPresence(userId)) {
    broadcastSync('presence_updated', { targetUserId: userId });
  }
  for (const client of Array.from(sseClients)) {
    if (client.userId === userId) {
      sseClients.delete(client);
      try {
        client.res.end();
      } catch {
        // ignore close errors
      }
    }
  }
}

async function authenticate(req, res) {
  const header = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  const queryToken = req.path === '/api/events' && typeof req.query?.token === 'string' ? req.query.token.trim() : '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : queryToken;
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return null;
  }

  const store = await readStore();
  const session = (store.sessions || []).find((s) => s.token === token);
  if (session && isSessionExpired(session)) {
    store.sessions = (store.sessions || []).filter((s) => !isSessionExpired(s));
    await writeStore(store);
    res.status(401).json({ error: 'Session expired. Please sign in again.' });
    return null;
  }

  const user = session ? (store.users || []).find((u) => u.id === session.userId && u.active) : null;
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired session. Please sign in again.' });
    return null;
  }
  return { store, user, token, session };
}

function denyIfMissingPerm(user, perm, res, customMessage) {
  if (hasPermission(user, perm)) return false;
  res.status(403).json({ error: customMessage || `Permission "${perm}" is required for this action.` });
  return true;
}

// Public Auth Routes
app.post('/api/auth/login', wrap(async (req, res) => {
  const parsed = loginSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid login credentials', issues: parsed.error.flatten() });
  }

  const attemptKey = getLoginAttemptKey(req, parsed.data.email);
  const limitStatus = getRateLimitStatus(attemptKey);
  if (limitStatus.blocked) {
    res.setHeader('Retry-After', String(limitStatus.retryAfterSec));
    return res.status(429).json({
      error: `Too many failed login attempts. Try again in ${limitStatus.retryAfterSec} seconds.`,
      retryAfterSec: limitStatus.retryAfterSec,
    });
  }

  const store = await readStore();
  const user = (store.users || []).find(
    (u) => u.email.toLowerCase() === parsed.data.email.toLowerCase()
  );

  if (!user || !user.active || !verifyPassword(parsed.data.password, user.passwordHash)) {
    const count = recordFailedLoginAttempt(attemptKey);
    if (count >= LOGIN_MAX_ATTEMPTS) {
      const locked = getRateLimitStatus(attemptKey);
      res.setHeader('Retry-After', String(locked.retryAfterSec));
      return res.status(429).json({
        error: `Too many failed login attempts. Account sign-in temporarily locked for ${locked.retryAfterSec} seconds.`,
        retryAfterSec: locked.retryAfterSec,
      });
    }
    return res.status(401).json({ error: 'Invalid email or password (or account disabled).' });
  }

  loginFailures.delete(attemptKey);
  const activeSessions = (store.sessions || []).filter((s) => !isSessionExpired(s));
  const newSession = createSessionRecord(user.id);
  store.sessions = [newSession, ...activeSessions].slice(0, 100);
  logAudit(store, 'user_login', user.id, { email: user.email, actor: user.name, role: user.role });
  await writeStore(store);

  res.json({ token: newSession.token, expiresAt: newSession.expiresAt, user: sanitizeUser(user) });
}));

app.post('/api/auth/logout', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user, token } = auth;
  store.sessions = (store.sessions || []).filter((s) => s.token !== token);
  if (clearUserPresence(user.id)) {
    broadcastSync('presence_updated', { actor: user.name });
  }
  logAudit(store, 'user_logout', user.id, { email: user.email, actor: user.name, role: user.role });
  await writeStore(store);
  res.json({ ok: true });
}));

app.get('/api/auth/me', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  res.json({ user: sanitizeUser(auth.user), expiresAt: auth.session?.expiresAt || null });
}));

app.post('/api/auth/change-password', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;

  const parsed = changePasswordSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid password payload', issues: parsed.error.flatten() });
  }

  const { store, user, token } = auth;
  if (!verifyPassword(parsed.data.currentPassword, user.passwordHash)) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }
  if (parsed.data.currentPassword === parsed.data.newPassword) {
    return res.status(400).json({ error: 'New password must be different from your current password.' });
  }

  user.passwordHash = hashPassword(parsed.data.newPassword);
  // Revoke other active sessions for this user while keeping the current session signed in
  store.sessions = (store.sessions || []).filter((s) => s.userId !== user.id || s.token === token);
  logAudit(store, 'user_password_changed', user.id, { email: user.email, actor: user.name, role: user.role });
  await writeStore(store);

  res.json({ ok: true, message: 'Password updated successfully.' });
}));

// Active Operator Roster (for ticket assignment dropdowns & @mentions)
function buildMentionHandle(user) {
  if (user?.email && user.email.includes('@')) {
    return user.email.split('@')[0].trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
  }
  return String(user?.name || '').trim().split(/\s+/)[0].toLowerCase().replace(/[^a-z0-9_-]/g, '');
}

function extractMentionedUsers(text, users, excludeUserName = '') {
  const tokens = new Set();
  for (const m of String(text || '').matchAll(/(?:^|[\s(])@([a-z0-9._-]{2,40})/gi)) {
    tokens.add(m[1].toLowerCase());
  }
  if (tokens.size === 0) return [];
  const matched = [];
  const seen = new Set();
  for (const u of users || []) {
    if (u.active === false) continue;
    if (excludeUserName && u.name === excludeUserName) continue;
    const emailLocal = u.email && u.email.includes('@') ? u.email.split('@')[0].trim().toLowerCase() : '';
    const firstWord = String(u.name || '').trim().split(/\s+/)[0].toLowerCase().replace(/[^a-z0-9]/g, '');
    const collapsed = String(u.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if ((emailLocal && tokens.has(emailLocal)) || (firstWord && tokens.has(firstWord)) || (collapsed && tokens.has(collapsed))) {
      const key = u.id || u.name;
      if (!seen.has(key)) {
        seen.add(key);
        matched.push(u);
      }
    }
  }
  return matched;
}

app.get('/api/team', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const team = (auth.store.users || [])
    .filter((u) => u.active && u.role !== 'auditor')
    .map((u) => ({ id: u.id, name: u.name, role: u.role, mentionHandle: buildMentionHandle(u) }));
  res.json(team);
}));

// Admin Team & Permission Management
function countActiveUserSessions(store, userId) {
  const nowMs = Date.now();
  return (store.sessions || []).filter((s) => s.userId === userId && !isSessionExpired(s, nowMs)).length;
}

function formatManagedUser(store, u) {
  const openTicketCount = (store.inquiries || []).filter(
    (item) =>
      !item.archivedAt &&
      item.status !== 'sent' &&
      item.status !== 'rejected' &&
      item.assignee === u.name,
  ).length;
  return {
    ...sanitizeUser(u),
    activeSessions: countActiveUserSessions(store, u.id),
    openTicketCount,
  };
}

app.get('/api/users', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageUsers', res, 'Admin access is required to view team accounts.')) return;
  res.json((auth.store.users || []).map((u) => formatManagedUser(auth.store, u)));
}));

app.post('/api/users', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageUsers', res, 'Admin access is required to create staff accounts.')) return;

  const parsed = createUserSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid user details', issues: parsed.error.flatten() });
  }

  const { store, user } = auth;
  const emailLower = parsed.data.email.toLowerCase();
  if ((store.users || []).some((u) => u.email.toLowerCase() === emailLower)) {
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }

  const newUser = {
    id: crypto.randomUUID(),
    name: parsed.data.name,
    email: parsed.data.email,
    role: parsed.data.role,
    ...(parsed.data.title ? { title: parsed.data.title } : {}),
    active: true,
    passwordHash: hashPassword(parsed.data.password),
    permissions: { ...ROLE_DEFAULT_PERMISSIONS[parsed.data.role] },
    createdAt: new Date().toISOString(),
  };

  store.users.push(newUser);
  logAudit(store, 'user_created', newUser.id, {
    targetEmail: newUser.email,
    targetRole: newUser.role,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('user_created', { targetUserId: newUser.id, actor: user.name });
  res.status(201).json(formatManagedUser(store, newUser));
}));

app.patch('/api/users/:id/permissions', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageUsers', res, 'Admin access is required to change permissions.')) return;

  const parsed = updatePermissionsSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid permission payload', issues: parsed.error.flatten() });
  }

  const { store, user } = auth;
  const target = (store.users || []).find((u) => u.id === req.params.id);
  if (!target) return res.status(404).json({ error: 'Staff user not found' });

  if (target.id === user.id && parsed.data.active === false) {
    return res.status(400).json({ error: 'You cannot deactivate your own active Admin account.' });
  }

  if (parsed.data.role && parsed.data.role !== target.role) {
    target.role = parsed.data.role;
    target.permissions = { ...ROLE_DEFAULT_PERMISSIONS[parsed.data.role] };
  }
  if (parsed.data.resetToRoleDefaults) {
    target.permissions = { ...ROLE_DEFAULT_PERMISSIONS[target.role] };
  }
  if (parsed.data.permissions) {
    target.permissions = { ...(target.permissions || {}), ...parsed.data.permissions };
  }
  if (parsed.data.active !== undefined) {
    target.active = parsed.data.active;
    if (!target.active) {
      store.sessions = (store.sessions || []).filter((s) => s.userId !== target.id);
    }
  }

  logAudit(store, 'user_permissions_updated', target.id, {
    targetEmail: target.email,
    targetRole: target.role,
    active: target.active,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync(target.active ? 'permissions_updated' : 'user_deactivated', {
    targetUserId: target.id,
    actor: user.name,
  });
  if (!target.active) disconnectUserStreams(target.id);
  res.json(formatManagedUser(store, target));
}));

app.post('/api/users/:id/revoke-sessions', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageUsers', res, 'Admin access is required to revoke active sessions.')) return;

  const { store, user } = auth;
  const target = (store.users || []).find((u) => u.id === req.params.id);
  if (!target) return res.status(404).json({ error: 'Staff user not found' });
  if (target.id === user.id) {
    return res.status(400).json({ error: 'Use Sign Out to end your own active session.' });
  }

  const beforeCount = (store.sessions || []).length;
  store.sessions = (store.sessions || []).filter((s) => s.userId !== target.id);
  const revokedCount = beforeCount - store.sessions.length;

  logAudit(store, 'user_sessions_revoked', target.id, {
    targetEmail: target.email,
    revokedCount,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('user_sessions_revoked', { targetUserId: target.id, actor: user.name });
  disconnectUserStreams(target.id);
  res.json({ ...formatManagedUser(store, target), revokedCount });
}));

app.post('/api/users/:id/reassign-open', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageUsers', res, 'Admin access is required to hand off operator queues.')) return;

  const { store, user } = auth;
  const target = (store.users || []).find((u) => u.id === req.params.id);
  if (!target) return res.status(404).json({ error: 'Staff user not found' });

  const targetAssignee = typeof req.body?.targetAssignee === 'string' ? req.body.targetAssignee.trim() : '';
  if (targetAssignee) {
    const destUser = (store.users || []).find((u) => u.name === targetAssignee);
    if (destUser && !destUser.active) {
      return res.status(400).json({ error: 'Cannot transfer open tickets to a suspended user.' });
    }
  }

  const now = new Date().toISOString();
  const ticketIds = [];
  for (const item of store.inquiries || []) {
    if (item.archivedAt || item.status === 'sent' || item.status === 'rejected') continue;
    if (item.assignee !== target.name) continue;
    if (targetAssignee) {
      item.assignee = targetAssignee;
    } else {
      delete item.assignee;
    }
    item.updatedAt = now;
    ticketIds.push(item.id);
  }

  if (ticketIds.length > 0) {
    logAudit(store, 'user_queue_reassigned', target.id, {
      fromAssignee: target.name,
      toAssignee: targetAssignee || 'Unassigned',
      count: ticketIds.length,
      ticketIds,
      actor: user.name,
      role: user.role,
    });
    if (targetAssignee) {
      pushNotification(store, {
        type: 'ticket_assigned',
        severity: 'info',
        title: `Queue handoff: ${ticketIds.length} open ticket(s) assigned`,
        body: `Transferred from ${target.name} by ${user.name}`,
        inquiryId: ticketIds[0],
        assignee: targetAssignee,
        actor: user.name,
      });
    }
    await writeStore(store);
    broadcastSync('inquiries_updated', { actor: user.name });
  }

  res.json({
    reassignedCount: ticketIds.length,
    ticketIds,
    targetAssignee: targetAssignee || 'Unassigned',
    user: formatManagedUser(store, target),
  });
}));

app.post('/api/users/:id/reset-password', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageUsers', res, 'Admin access is required to reset user passwords.')) return;

  const parsed = adminResetPasswordSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid password payload', issues: parsed.error.flatten() });
  }

  const { store, user } = auth;
  const target = (store.users || []).find((u) => u.id === req.params.id);
  if (!target) return res.status(404).json({ error: 'Staff user not found' });

  target.passwordHash = hashPassword(parsed.data.newPassword);
  // Revoke active sessions for the target user so the new password takes effect immediately
  store.sessions = (store.sessions || []).filter((s) => s.userId !== target.id);
  logAudit(store, 'user_password_reset', target.id, {
    targetEmail: target.email,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('user_password_reset', { targetUserId: target.id, actor: user.name });
  disconnectUserStreams(target.id);
  res.json({ ok: true, id: target.id, email: target.email });
}));

// Live Real-Time Sync Stream (Server-Sent Events)
app.get('/api/events', async (req, res, next) => {
  try {
    const auth = await authenticate(req, res);
    if (!auth) return;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const client = {
      res,
      token: auth.token,
      userId: auth.user.id,
      role: auth.user.role,
    };
    sseClients.add(client);
    sendSseEvent(res, 'connected', { userId: auth.user.id, at: new Date().toISOString() });

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(client);
      if (clearUserPresence(client.userId)) {
        broadcastSync('presence_updated', { targetUserId: client.userId });
      }
    });
  } catch (err) {
    next(err);
  }
});

// System & Metrics
app.get('/api/health', wrap(async (_req, res) => {
  res.json({
    ok: true,
    mode: process.env.GEMINI_API_KEY ? 'gemini-ai' : process.env.OPENAI_API_KEY ? 'openai' : 'smart-rules',
    storage: await getStorageInfo(),
    mailer: getMailerStatus(),
    timestamp: new Date().toISOString(),
  });
}));

// Public Customer Support Portal (Strictly Redacted: Never Exposes Drafts or Internal Notes)
function sanitizePublicTicket(inquiry) {
  const thread = ensureInquiryThread(inquiry).map((msg) => ({
    id: msg.id,
    sender: msg.sender,
    author: msg.sender === 'customer' ? msg.author : 'Customer Operations Team',
    body: msg.body,
    at: msg.at,
  }));
  const canRate = inquiry.status === 'sent' || thread.some((msg) => msg.sender === 'agent');
  return {
    id: inquiry.id,
    refId: inquiry.id.slice(0, 8),
    name: inquiry.name,
    subject: inquiry.subject,
    category: inquiry.classification?.category || 'general',
    status: inquiry.status,
    slaTargetHours: inquiry.slaTargetHours,
    canRate,
    ...(inquiry.csat ? { csat: inquiry.csat } : {}),
    createdAt: inquiry.createdAt,
    updatedAt: inquiry.updatedAt,
    thread,
  };
}

function csvEscapeCell(value) {
  let str = String(value ?? '').replace(/\r?\n/g, ' ');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsvDocument(headers, rows) {
  const lines = [headers.map(csvEscapeCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(csvEscapeCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

function parseAuditBoundaryMs(raw, isEnd = false) {
  const s = String(raw || '').trim();
  if (!s) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return Date.parse(`${s}T${isEnd ? '23:59:59.999Z' : '00:00:00.000Z'}`);
  }
  return Date.parse(s);
}

function filterAuditEntries(entries, query = {}) {
  const typeFilter = typeof query.type === 'string' ? query.type.trim().toLowerCase() : '';
  const roleFilter = typeof query.role === 'string' ? query.role.trim().toLowerCase() : '';
  const q = typeof query.q === 'string' ? query.q.trim().toLowerCase() : '';
  const fromMs = parseAuditBoundaryMs(query.from, false);
  const toMs = parseAuditBoundaryMs(query.to, true);

  return (entries || []).filter((entry) => {
    if (typeFilter && typeFilter !== 'all' && !entry.type.toLowerCase().includes(typeFilter)) return false;
    if (roleFilter && roleFilter !== 'all') {
      const entryRole = String(entry.detail?.role || '').toLowerCase();
      if (entryRole !== roleFilter) return false;
    }
    const atMs = Date.parse(entry.at);
    if (Number.isFinite(fromMs) && (!Number.isFinite(atMs) || atMs < fromMs)) return false;
    if (Number.isFinite(toMs) && (!Number.isFinite(atMs) || atMs > toMs)) return false;

    if (q) {
      const haystack = `${entry.type} ${entry.entityId} ${JSON.stringify(entry.detail || {})}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

function findTicketForPortal(store, email, ref) {
  const emailLower = String(email || '').trim().toLowerCase();
  const cleanRef = String(ref || '').replace(/^#/, '').trim().toLowerCase();
  if (!emailLower || !cleanRef) return null;
  let match =
    (store.inquiries || []).find(
      (item) =>
        item.email.toLowerCase() === emailLower &&
        (item.id.toLowerCase() === cleanRef || item.id.slice(0, 8).toLowerCase() === cleanRef)
    ) || null;

  // Transparently follow merged duplicate tickets to their canonical thread
  for (let hop = 0; hop < 3 && match; hop++) {
    const mergedMatch = String(match.decisionReason || '').match(/^Merged into #[a-f0-9]+ \(([a-f0-9-]+)\)$/i);
    const nextId = match.mergedIntoId || (mergedMatch ? mergedMatch[1] : null);
    if (!nextId) break;
    const canonical = (store.inquiries || []).find(
      (item) => item.id === nextId && item.email.toLowerCase() === emailLower
    );
    if (!canonical || canonical.id === match.id) break;
    match = canonical;
  }

  return match;
}

app.get('/api/public/knowledge', wrap(async (req, res) => {
  const store = await readStore();
  const q = String(req.query?.q || '').trim().toLowerCase();
  const cat = String(req.query?.category || 'all').trim().toLowerCase();

  let list = (store.knowledge || []).map((k) => ({
    id: k.id,
    title: k.title,
    category: k.category || 'general',
    keywords: Array.isArray(k.keywords) ? k.keywords : [],
    content: k.content,
  }));

  if (cat && cat !== 'all') {
    list = list.filter((k) => k.category.toLowerCase() === cat);
  }
  if (q) {
    const words = q.split(/[^a-z0-9-]+/).map((w) => w.trim()).filter((w) => w.length >= 2);
    if (words.length > 0) {
      list = list
        .map((k) => {
          const titleL = k.title.toLowerCase();
          const bodyL = k.content.toLowerCase();
          const kws = k.keywords.map((x) => x.toLowerCase());
          let score = titleL.includes(q) ? 6 : 0;
          for (const w of words) {
            if (kws.some((kw) => kw === w || kw.includes(w))) score += 4;
            if (titleL.includes(w)) score += 3;
            if (bodyL.includes(w)) score += 1;
          }
          return { k, score };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((x) => x.k);
    }
  }

  res.json(list);
}));

app.post('/api/public/inquiries', wrap(async (req, res) => {
  const parsed = inquirySchema.safeParse({ ...(req.body || {}), channel: 'web_form' });
  if (!parsed.success) {
    return res.status(400).json({ error: 'Validation failed', issues: parsed.error.flatten() });
  }

  const store = await readStore();
  const inquiry = await ingestInquiry(store, parsed.data, 'portal');
  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: 'portal' });
  res.status(201).json(sanitizePublicTicket(inquiry));
}));

app.get('/api/public/tickets/lookup', wrap(async (req, res) => {
  const parsed = publicPortalLookupSchema.safeParse({
    email: req.query?.email || '',
    ref: req.query?.ref || '',
  });
  if (!parsed.success) {
    return res.status(400).json({ error: 'Valid email and ticket reference ID are required' });
  }

  const store = await readStore();
  const inquiry = findTicketForPortal(store, parsed.data.email, parsed.data.ref);
  if (!inquiry) {
    return res.status(404).json({ error: 'No ticket found matching that email and reference ID.' });
  }
  res.json(sanitizePublicTicket(inquiry));
}));

app.post('/api/public/tickets/reply', wrap(async (req, res) => {
  const parsed = publicPortalReplySchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid reply request', issues: parsed.error.flatten() });
  }

  const store = await readStore();
  const inquiry = findTicketForPortal(store, parsed.data.email, parsed.data.ref);
  if (!inquiry) {
    return res.status(404).json({ error: 'No ticket found matching that email and reference ID.' });
  }

  await appendCustomerReply(store, inquiry, parsed.data.message, 'portal', { actor: inquiry.name, role: 'customer' });
  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: 'portal' });
  res.status(201).json(sanitizePublicTicket(inquiry));
}));

app.post('/api/public/tickets/rate', wrap(async (req, res) => {
  const parsed = publicPortalRateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid rating submission', issues: parsed.error.flatten() });
  }

  const store = await readStore();
  const inquiry = findTicketForPortal(store, parsed.data.email, parsed.data.ref);
  if (!inquiry) {
    return res.status(404).json({ error: 'No ticket found matching that email and reference ID.' });
  }

  const hasAgentReply = inquiry.status === 'sent' || ensureInquiryThread(inquiry).some((msg) => msg.sender === 'agent');
  if (!hasAgentReply) {
    return res.status(400).json({ error: 'Feedback is available once our team has responded to your ticket.' });
  }

  const ratedAt = new Date().toISOString();
  inquiry.csat = {
    rating: parsed.data.rating,
    comment: parsed.data.comment || '',
    ratedAt,
  };
  inquiry.updatedAt = ratedAt;

  logAudit(store, 'ticket_rated', inquiry.id, {
    rating: inquiry.csat.rating,
    comment: inquiry.csat.comment,
    actor: inquiry.name,
    role: 'customer',
  });

  if (inquiry.csat.rating <= 2) {
    pushNotification(store, {
      type: 'low_csat',
      severity: 'urgent',
      title: `Low CSAT (${inquiry.csat.rating}/5 ★) on #${inquiry.id.slice(0, 8)}`,
      body: inquiry.csat.comment || inquiry.subject,
      inquiryId: inquiry.id,
      assignee: inquiry.assignee || null,
      actor: inquiry.name,
    });
    await fireRuleAlert(store, 'low_csat_alert', {
      ...inquiry,
      status: `${inquiry.csat.rating}/5 ★ (${inquiry.status})`,
    });
  }
  await dispatchOutboundEventWebhooks(store, 'csat.submitted', {
    id: inquiry.id,
    refId: inquiry.id.slice(0, 8),
    rating: inquiry.csat.rating,
    comment: inquiry.csat.comment,
    subject: inquiry.subject,
  });

  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: 'portal' });
  res.json(sanitizePublicTicket(inquiry));
}));

function canSeeNotification(user, notification) {
  if (!user || !user.active) return false;
  if (user.role === 'admin' || user.role === 'manager' || hasPermission(user, 'viewAllTickets')) {
    return true;
  }
  return Boolean(notification.assignee && notification.assignee === user.name);
}

function buildUserNotificationsPayload(store, user) {
  const visible = (store.notifications || [])
    .filter((n) => canSeeNotification(user, n))
    .slice(0, 40)
    .map((n) => {
      const read = Array.isArray(n.readByUserIds) && n.readByUserIds.includes(user.id);
      return {
        id: n.id,
        type: n.type,
        severity: n.severity || 'info',
        title: n.title,
        body: n.body,
        inquiryId: n.inquiryId,
        assignee: n.assignee,
        actor: n.actor,
        at: n.at,
        read,
      };
    });
  return {
    items: visible,
    unreadCount: visible.filter((n) => !n.read).length,
  };
}

app.get('/api/notifications', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  res.json(buildUserNotificationsPayload(auth.store, auth.user));
}));

app.post('/api/notifications/read', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  const markAll = req.body?.all === true;
  const ids = Array.isArray(req.body?.ids) ? new Set(req.body.ids) : null;

  let changed = false;
  for (const n of store.notifications || []) {
    if (!canSeeNotification(user, n)) continue;
    if (markAll || (ids && ids.has(n.id))) {
      if (!Array.isArray(n.readByUserIds)) n.readByUserIds = [];
      if (!n.readByUserIds.includes(user.id)) {
        n.readByUserIds.push(user.id);
        changed = true;
      }
    }
  }
  if (changed) {
    await writeStore(store);
  }
  res.json(buildUserNotificationsPayload(store, user));
}));

// Per-User Saved Custom Inbox Views
app.get('/api/views', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const views = auth.store.savedViewsByUser?.[auth.user.id] || [];
  res.json(views);
}));

app.post('/api/views', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const parsed = savedViewSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid saved view configuration', issues: parsed.error.flatten() });
  }

  const { store, user } = auth;
  if (!store.savedViewsByUser || typeof store.savedViewsByUser !== 'object') {
    store.savedViewsByUser = {};
  }
  const current = Array.isArray(store.savedViewsByUser[user.id]) ? store.savedViewsByUser[user.id] : [];
  const view = {
    id: `view-${crypto.randomUUID().slice(0, 8)}`,
    ...parsed.data,
    createdAt: new Date().toISOString(),
  };
  store.savedViewsByUser[user.id] = [view, ...current].slice(0, 15);
  logAudit(store, 'saved_view_created', view.id, { name: view.name, actor: user.name, role: user.role });
  await writeStore(store);
  res.status(201).json(store.savedViewsByUser[user.id]);
}));

app.delete('/api/views/:id', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  const current = Array.isArray(store.savedViewsByUser?.[user.id]) ? store.savedViewsByUser[user.id] : [];
  const exists = current.some((v) => v.id === req.params.id);
  if (!exists) return res.status(404).json({ error: 'Saved view not found' });

  store.savedViewsByUser[user.id] = current.filter((v) => v.id !== req.params.id);
  await writeStore(store);
  res.json(store.savedViewsByUser[user.id]);
}));

app.get('/api/dashboard', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  const visible = store.inquiries.filter((item) => canAccessInquiry(user, item));
  const active = visible.filter((item) => !item.archivedAt);
  const pending = active.filter((item) => item.status === 'pending_approval').length;
  const approved = active.filter((item) => item.status === 'approved').length;
  const sent = active.filter((item) => item.status === 'sent').length;
  const rated = visible.filter((item) => typeof item.csat?.rating === 'number');
  res.json({
    total: active.length,
    pending,
    approved,
    sent,
    archived: visible.length - active.length,
    contacts: hasPermission(user, 'viewContacts') ? store.contacts.length : 0,
    csat: {
      count: rated.length,
      average: rated.length ? Number((rated.reduce((sum, x) => sum + x.csat.rating, 0) / rated.length).toFixed(2)) : null,
      positiveRate: rated.length
        ? Math.round((rated.filter((x) => x.csat.rating >= 4).length / rated.length) * 100)
        : null,
    },
  });
}));

function buildOperationsDigest(store, user, rawHours = 24) {
  const periodHours = Math.max(1, Math.min(168, Number(rawHours) || 24));
  const nowMs = Date.now();
  const cutoffMs = nowMs - periodHours * 3600 * 1000;
  const visible = store.inquiries.filter((item) => canAccessInquiry(user, item));
  const active = visible.filter((item) => !item.archivedAt);
  const receivedInWindow = visible.filter((item) => Date.parse(item.createdAt) >= cutoffMs).length;
  const sentInWindow = visible.filter((item) => item.sentAt && Date.parse(item.sentAt) >= cutoffMs).length;
  const pendingApprovalCount = active.filter((item) => item.status === 'pending_approval').length;
  const unassignedOpenCount = active.filter(
    (item) => !item.assignee && item.status !== 'sent' && item.status !== 'rejected'
  ).length;
  const sla = computeSlaSnapshot({ ...store, inquiries: visible });
  const rated = visible.filter((item) => typeof item.csat?.rating === 'number');
  const avgCsat = rated.length
    ? Number((rated.reduce((sum, x) => sum + x.csat.rating, 0) / rated.length).toFixed(2))
    : null;
  let resolvedCount = 0;
  let resolvedHrsSum = 0;
  for (const item of visible) {
    if (!item.sentAt || !item.createdAt) continue;
    const sMs = Date.parse(item.createdAt);
    const eMs = Date.parse(item.sentAt);
    if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs >= sMs) {
      resolvedHrsSum += (eMs - sMs) / (3600 * 1000);
      resolvedCount++;
    }
  }
  const avgResolutionHours = resolvedCount > 0 ? Number((resolvedHrsSum / resolvedCount).toFixed(2)) : null;

  const catCounts = new Map();
  const tagCounts = new Map();
  for (const item of active) {
    const cat = String(item.classification?.category || 'general').toLowerCase();
    catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
    for (const tag of item.tags || []) {
      const clean = String(tag).trim().toLowerCase();
      if (clean) tagCounts.set(clean, (tagCounts.get(clean) || 0) + 1);
    }
  }
  const topCategories = Array.from(catCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([name, count]) => ({ name, count }));
  const topTags = Array.from(tagCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([name, count]) => ({ name, count }));

  const generatedAt = new Date(nowMs).toISOString();
  const digest = {
    periodHours,
    generatedAt,
    generatedBy: user.name,
    receivedInWindow,
    sentInWindow,
    pendingApprovalCount,
    unassignedOpenCount,
    slaBreachedCount: sla.breachedCount,
    slaAtRiskCount: sla.atRiskCount,
    csatCount: rated.length,
    avgCsat,
    avgResolutionHours,
    topCategories,
    topTags,
  };

  const catText = topCategories.length ? topCategories.map((c) => `${c.name} (${c.count})`).join(', ') : 'None';
  const tagText = topTags.length ? topTags.map((t) => `#${t.name} (${t.count})`).join(', ') : 'None';
  const csatText = avgCsat != null ? `${avgCsat}/5 across ${rated.length} response(s)` : 'No ratings recorded yet';
  const resText = avgResolutionHours != null ? `${avgResolutionHours}h average` : 'No dispatched tickets yet';
  digest.markdownSummary = [
    `# FlowPilot Operations Digest (Last ${periodHours}h)`,
    `Generated: ${generatedAt} by ${user.name}`,
    '',
    `- **Tickets Received (${periodHours}h):** ${receivedInWindow}`,
    `- **Responses Sent (${periodHours}h):** ${sentInWindow}`,
    `- **Pending Manager Approval:** ${pendingApprovalCount}`,
    `- **Unassigned Open Queue:** ${unassignedOpenCount}`,
    `- **SLA Status:** ${sla.breachedCount} breached · ${sla.atRiskCount} at risk`,
    `- **CSAT Score:** ${csatText}`,
    `- **Avg Resolution Speed:** ${resText}`,
    `- **Top Categories:** ${catText}`,
    `- **Top Tags:** ${tagText}`,
  ].join('\n');

  return digest;
}

app.get('/api/reports/digest', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'viewAnalytics', res, 'Analytics permission is required for operations digests.')) {
    return;
  }
  res.json(buildOperationsDigest(auth.store, auth.user, req.query?.hours));
}));

app.post('/api/reports/digest/send', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'viewAnalytics', res, 'Analytics permission is required.')) return;
  if (denyIfMissingPerm(user, 'manageRules', res, 'Dispatching operations digests requires rules permission.')) return;

  const digest = buildOperationsDigest(store, user, req.body?.hours);
  const alerts = store.alerts || DEFAULT_ALERTS;
  let alertDispatched = false;
  let error = null;

  if (alerts.webhookUrl) {
    const result = await sendAlertNotification(alerts, 'operations_digest', {
      message: digest.markdownSummary,
      periodHours: digest.periodHours,
    }, true);
    alertDispatched = Boolean(result.sent);
    error = result.error || null;
  } else {
    error = 'No Slack/Discord alert webhook URL configured.';
  }

  logAudit(store, 'operations_digest_generated', 'operations-digest', {
    periodHours: digest.periodHours,
    alertDispatched,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  res.json({ digest, alertDispatched, ...(error ? { error } : {}) });
}));

async function maybeDispatchScheduledDigest(store, nowMs = Date.now(), actor = 'Scheduled Digest Monitor') {
  const alerts = store.alerts || DEFAULT_ALERTS;
  if (!alerts.enabled || !alerts.autoDigestEnabled || !alerts.webhookUrl) {
    return { dispatched: false, reason: 'disabled_or_unconfigured', nextDueAt: null };
  }

  const intervalHours = Math.max(1, Math.min(168, Number(alerts.autoDigestIntervalHours || 24)));
  const intervalMs = intervalHours * 3600 * 1000;
  const lastMs = alerts.lastDigestDispatchedAt ? Date.parse(alerts.lastDigestDispatchedAt) : 0;
  const nextDueMs = lastMs > 0 ? lastMs + intervalMs : nowMs;
  if (lastMs > 0 && nowMs < nextDueMs) {
    return {
      dispatched: false,
      reason: 'not_due_yet',
      nextDueAt: new Date(nextDueMs).toISOString(),
    };
  }

  const systemUser = { id: 'system-digest', name: actor, role: 'admin', active: true, permissions: { viewAllTickets: true } };
  const digest = buildOperationsDigest(store, systemUser, alerts.autoDigestPeriodHours || 24);
  const result = await sendAlertNotification(alerts, 'operations_digest', {
    message: digest.markdownSummary,
    periodHours: digest.periodHours,
  }, true);

  if (!result.sent) {
    return {
      dispatched: false,
      reason: result.error || 'webhook_failed',
      nextDueAt: new Date(nextDueMs).toISOString(),
      digest,
    };
  }

  const nowIso = new Date(nowMs).toISOString();
  store.alerts = { ...alerts, lastDigestDispatchedAt: nowIso };
  pushNotification(store, {
    type: 'digest_dispatched',
    severity: 'info',
    title: `Scheduled ${digest.periodHours}h Operations Digest sent`,
    body: `Delivered automated team briefing to ${alerts.provider}`,
    assignee: null,
    actor,
  });
  logAudit(store, 'operations_digest_auto_dispatched', 'operations-digest', {
    periodHours: digest.periodHours,
    intervalHours,
    provider: alerts.provider,
    actor,
    role: 'system',
  });

  return {
    dispatched: true,
    reason: 'sent',
    nextDueAt: new Date(nowMs + intervalMs).toISOString(),
    digest,
  };
}

app.post('/api/reports/digest/sweep', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'manageRules', res, 'Rule management permission is required to trigger digest sweeps.')) return;
  if (denyIfMissingPerm(user, 'viewAnalytics', res, 'Analytics permission is required for operations digests.')) return;

  const nowMs = Date.now();
  const result = await maybeDispatchScheduledDigest(store, nowMs, `${user.name} (Digest Sweep)`);
  if (result.dispatched) {
    await writeStore(store);
    broadcastSync('settings_updated', { actor: user.name });
  }
  res.json({ checkedAt: new Date(nowMs).toISOString(), ...result });
}));

// Inquiries & Contacts & Audit (Protected & Scoped by Permissions)
app.get('/api/inquiries', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  res.json(auth.store.inquiries.filter((item) => canAccessInquiry(auth.user, item)));
}));

app.get('/api/contacts', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'viewContacts', res, 'CRM directory access is restricted for your account.')) return;
  const { store } = auth;
  const enriched = (store.contacts || []).map((contact) => {
    const emailLower = contact.email.trim().toLowerCase();
    const matched = (store.inquiries || []).filter((i) => i.email.trim().toLowerCase() === emailLower);
    const openTickets = matched.filter((i) => !i.archivedAt && i.status !== 'sent' && i.status !== 'rejected').length;
    const rated = matched.filter((i) => typeof i.csat?.rating === 'number');
    const avgCsat = rated.length
      ? Number((rated.reduce((sum, x) => sum + x.csat.rating, 0) / rated.length).toFixed(2))
      : null;
    const lastTicketAt = matched.reduce(
      (latest, item) => (!latest || Date.parse(item.createdAt) > Date.parse(latest) ? item.createdAt : latest),
      null,
    );
    return {
      ...contact,
      metrics: {
        totalTickets: matched.length,
        openTickets,
        csatCount: rated.length,
        avgCsat,
        lastTicketAt,
      },
    };
  });
  res.json(enriched);
}));

app.post('/api/contacts', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'editContacts', res, 'Creating CRM contacts requires edit permission.')) return;

  const parsed = contactCreateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid contact profile', issues: parsed.error.flatten() });
  }

  const { store, user } = auth;
  const emailLower = parsed.data.email.toLowerCase();
  if ((store.contacts || []).some((c) => c.email.trim().toLowerCase() === emailLower)) {
    return res.status(409).json({ error: 'A CRM contact with that email already exists.' });
  }

  const now = new Date().toISOString();
  const created = {
    id: crypto.randomUUID(),
    name: parsed.data.name,
    email: parsed.data.email,
    tier: parsed.data.tier,
    ...(parsed.data.company ? { company: parsed.data.company } : {}),
    ...(parsed.data.notes ? { notes: parsed.data.notes } : {}),
    createdAt: now,
    updatedAt: now,
  };
  store.contacts.unshift(created);
  logAudit(store, 'contact_created', created.id, {
    email: created.email,
    tier: created.tier,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('contacts_updated', { actor: user.name });
  res.status(201).json({
    ...created,
    metrics: { totalTickets: 0, openTickets: 0, csatCount: 0, avgCsat: null, lastTicketAt: null },
  });
}));

// Update CRM Contact Tier, Company & Notes
app.patch('/api/contacts/:id', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'editContacts', res, 'Editing CRM contacts requires permission.')) return;

  const parsed = contactUpdateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid contact profile', issues: parsed.error.flatten() });
  }
  const { store, user } = auth;
  const contact = store.contacts.find((c) => c.id === req.params.id);
  if (!contact) return res.status(404).json({ error: 'Contact not found' });

  contact.tier = parsed.data.tier;
  if (parsed.data.company !== undefined) {
    if (parsed.data.company) contact.company = parsed.data.company;
    else delete contact.company;
  }
  if (parsed.data.notes !== undefined) {
    if (parsed.data.notes) contact.notes = parsed.data.notes;
    else delete contact.notes;
  }
  contact.updatedAt = new Date().toISOString();

  logAudit(store, 'contact_updated', contact.id, {
    email: contact.email,
    tier: contact.tier,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('contacts_updated', { actor: user.name });
  res.json(contact);
}));

app.get('/api/approvals', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  res.json(
    auth.store.inquiries.filter((item) => !item.archivedAt && item.status === 'pending_approval' && canAccessInquiry(auth.user, item))
  );
}));

app.get('/api/audit', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'viewAudit', res, 'Compliance audit logs require audit view permission.')) return;

  res.json(filterAuditEntries(auth.store.audit, req.query));
}));

app.get('/api/export/inquiries.csv', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'exportCsv', res, 'CSV export access is restricted for your account.')) return;

  const { store, user } = auth;
  const includeArchived = String(req.query?.includeArchived || '').toLowerCase() === 'true';
  const statusFilter = typeof req.query?.status === 'string' ? req.query.status.trim().toLowerCase() : '';
  const categoryFilter = typeof req.query?.category === 'string' ? req.query.category.trim().toLowerCase() : '';
  const ownerFilter = typeof req.query?.owner === 'string' ? req.query.owner.trim() : '';
  const tagFilter = typeof req.query?.tag === 'string' ? req.query.tag.trim().toLowerCase().replace(/^#+/, '') : '';
  const q = typeof req.query?.q === 'string' ? req.query.q.trim().toLowerCase() : '';

  const rows = store.inquiries.filter((item) => {
    if (!canAccessInquiry(user, item)) return false;
    if (!includeArchived && item.archivedAt) return false;
    if (statusFilter && statusFilter !== 'all' && item.status.toLowerCase() !== statusFilter) return false;
    if (categoryFilter && categoryFilter !== 'all' && (item.classification?.category || 'general').toLowerCase() !== categoryFilter) {
      return false;
    }
    if (ownerFilter && ownerFilter !== 'all') {
      if (ownerFilter === 'unassigned') {
        if (item.assignee) return false;
      } else if ((item.assignee || '').toLowerCase() !== ownerFilter.toLowerCase()) {
        return false;
      }
    }
    if (tagFilter && tagFilter !== 'all' && !(item.tags || []).some((t) => t.toLowerCase() === tagFilter)) {
      return false;
    }
    if (q) {
      const hay = `${item.name} ${item.email} ${item.subject} ${item.assignee || ''} ${item.classification?.category || ''} ${(item.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const csv = buildCsvDocument(
    [
      'ID', 'Reference', 'Created At', 'Updated At', 'Name', 'Email', 'Channel',
      'Category', 'Priority', 'Status', 'Assignee', 'SLA Target Hours', 'CSAT Rating', 'CSAT Comment', 'Tags', 'Subject',
    ],
    rows.map((item) => [
      item.id,
      item.id.slice(0, 8),
      item.createdAt,
      item.updatedAt,
      item.name,
      item.email,
      item.channel || 'web_form',
      item.classification?.category || 'general',
      item.classification?.priority || 'medium',
      item.status,
      item.assignee || 'Unassigned',
      item.slaTargetHours ?? '',
      item.csat?.rating ?? '',
      item.csat?.comment ?? '',
      (item.tags || []).join('; '),
      item.subject,
    ]),
  );

  logAudit(store, 'export_downloaded', 'inquiries_csv', {
    format: 'csv',
    scope: 'inquiries',
    count: rows.length,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="flowpilot-inquiries.csv"');
  res.send(csv);
}));

app.get('/api/export/audit.csv', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'exportCsv', res, 'CSV export access is restricted for your account.')) return;
  if (denyIfMissingPerm(auth.user, 'viewAudit', res, 'Compliance audit logs require audit view permission.')) return;

  const { store, user } = auth;
  const entries = filterAuditEntries(store.audit, req.query);
  const csv = buildCsvDocument(
    ['ID', 'Timestamp', 'Event Type', 'Entity ID', 'Actor', 'Role', 'Detail'],
    entries.map((entry) => [
      entry.id,
      entry.at,
      entry.type,
      entry.entityId,
      entry.detail?.actor || '',
      entry.detail?.role || '',
      JSON.stringify(entry.detail || {}),
    ]),
  );

  logAudit(store, 'export_downloaded', 'audit_csv', {
    format: 'csv',
    scope: 'audit',
    count: entries.length,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="flowpilot-audit.csv"');
  res.send(csv);
}));

app.get('/api/rules', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  res.json(auth.store.rules);
}));

app.get('/api/templates', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  res.json(auth.store.templates);
}));

app.get('/api/knowledge', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  res.json(auth.store.knowledge || []);
}));

app.post('/api/knowledge', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'editDrafts', res, 'Creating knowledge base articles requires draft permission.')) {
    return;
  }

  const parsed = knowledgeSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid knowledge article', issues: parsed.error.flatten() });
  }

  const { store, user } = auth;
  const created = { id: `kb-${crypto.randomUUID().slice(0, 8)}`, ...parsed.data };
  store.knowledge = [created, ...(store.knowledge || [])];
  logAudit(store, 'knowledge_created', created.id, {
    title: created.title,
    category: created.category,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('settings_updated', { actor: user.name });
  res.status(201).json(store.knowledge);
}));

app.patch('/api/knowledge/:id', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'editDrafts', res, 'Editing knowledge base policies requires draft permission.')) {
    return;
  }

  const parsed = knowledgeSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid knowledge article', issues: parsed.error.flatten() });
  }

  const { store, user } = auth;
  const article = (store.knowledge || []).find((k) => k.id === req.params.id);
  if (!article) return res.status(404).json({ error: 'Knowledge article not found' });

  article.title = parsed.data.title;
  article.category = parsed.data.category;
  article.keywords = parsed.data.keywords;
  article.content = parsed.data.content;

  logAudit(store, 'knowledge_updated', article.id, {
    title: article.title,
    category: article.category,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('settings_updated', { actor: user.name });
  res.json(store.knowledge);
}));

app.delete('/api/knowledge/:id', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageRules', res, 'Deleting knowledge base articles requires rules permission.')) {
    return;
  }

  const { store, user } = auth;
  const exists = (store.knowledge || []).some((k) => k.id === req.params.id);
  if (!exists) return res.status(404).json({ error: 'Knowledge article not found' });

  store.knowledge = (store.knowledge || []).filter((k) => k.id !== req.params.id);
  logAudit(store, 'knowledge_deleted', req.params.id, { actor: user.name, role: user.role });
  await writeStore(store);
  broadcastSync('settings_updated', { actor: user.name });
  res.json(store.knowledge);
}));

// Conditional Automation Playbooks Engine (If -> Then)
app.get('/api/playbooks', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  res.json(auth.store.playbooks || []);
}));

app.post('/api/playbooks', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageRules', res, 'Creating automation playbooks requires rules permission.')) {
    return;
  }

  const parsed = playbookSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid playbook configuration', issues: parsed.error.flatten() });
  }

  const { store, user } = auth;
  const created = {
    id: `pb-${crypto.randomUUID().slice(0, 8)}`,
    ...parsed.data,
    hitCount: 0,
    lastTriggeredAt: null,
  };
  store.playbooks = [created, ...(store.playbooks || [])];
  logAudit(store, 'playbook_created', created.id, { name: created.name, actor: user.name, role: user.role });
  await writeStore(store);
  broadcastSync('settings_updated', { actor: user.name });
  res.status(201).json(store.playbooks);
}));

app.patch('/api/playbooks/:id', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageRules', res, 'Updating automation playbooks requires rules permission.')) {
    return;
  }

  const { store, user } = auth;
  const pb = (store.playbooks || []).find((p) => p.id === req.params.id);
  if (!pb) return res.status(404).json({ error: 'Playbook not found' });

  const parsed = playbookSchema.partial().safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid playbook update', issues: parsed.error.flatten() });
  }
  const d = parsed.data;
  if (d.name !== undefined) pb.name = d.name;
  if (d.enabled !== undefined) pb.enabled = d.enabled;
  if (d.matchField !== undefined) pb.matchField = d.matchField;
  if (d.matchOperator !== undefined) pb.matchOperator = d.matchOperator;
  if (d.matchValue !== undefined) pb.matchValue = d.matchValue;
  if (d.actions !== undefined) pb.actions = { ...(pb.actions || {}), ...d.actions };

  logAudit(store, 'playbook_updated', pb.id, {
    name: pb.name,
    enabled: pb.enabled,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('settings_updated', { actor: user.name });
  res.json(store.playbooks);
}));

app.delete('/api/playbooks/:id', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageRules', res, 'Deleting automation playbooks requires rules permission.')) {
    return;
  }

  const { store, user } = auth;
  const exists = (store.playbooks || []).some((p) => p.id === req.params.id);
  if (!exists) return res.status(404).json({ error: 'Playbook not found' });

  store.playbooks = (store.playbooks || []).filter((p) => p.id !== req.params.id);
  logAudit(store, 'playbook_deleted', req.params.id, { actor: user.name, role: user.role });
  await writeStore(store);
  broadcastSync('settings_updated', { actor: user.name });
  res.json(store.playbooks);
}));

app.post('/api/playbooks/simulate', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageRules', res, 'Simulating playbooks requires rules permission.')) {
    return;
  }

  const parsed = simulatePlaybooksSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid simulation payload', issues: parsed.error.flatten() });
  }

  const { store } = auth;
  const data = parsed.data;
  const existingContact = (store.contacts || []).find((c) => c.email.toLowerCase() === data.email.toLowerCase());
  const aiResult = await analyzeAndDraft(data.name, data.subject, data.message, store.knowledge || []);
  const pbResult = evaluatePlaybooks({
    inquiryData: data,
    category: aiResult.category,
    playbooks: store.playbooks || [],
  });

  const decision = computeIntakeRoutingDecision({
    store,
    existingTier: existingContact?.tier || 'standard',
    aiResult,
    pbResult,
  });

  res.json({
    dryRun: true,
    classification: {
      category: aiResult.category,
      priority: decision.effectivePriority,
      requiresApproval: decision.requiresApproval,
      confidence: aiResult.confidence,
      method: aiResult.method,
      sentiment: aiResult.sentiment,
      matchedArticles: aiResult.matchedArticles || [],
      matchedPlaybooks: pbResult.matchedPlaybooks,
    },
    status: decision.status,
    assignee: decision.autoAssignee,
    slaTargetHours: decision.slaTargetHours,
    effectiveContactTier: decision.effectiveTier,
    upgradeContactTier: pbResult.upgradeContactTier || '',
    approvalReasons: decision.approvalReasons,
    autoNotes: pbResult.autoNotes,
    previewDraft: aiResult.draft,
  });
}));

// One-Click Support Action Macros
app.get('/api/macros', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  res.json(auth.store.macros || []);
}));

app.post('/api/macros', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageRules', res, 'Creating support macros requires rules permission.')) {
    return;
  }

  const parsed = macroSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid macro configuration', issues: parsed.error.flatten() });
  }
  const d = parsed.data;
  if (!d.replyTemplate && !d.assignTo && !d.addNote && d.action === 'none') {
    return res.status(400).json({ error: 'Macro must include at least one action (draft, assignment, note, or status).' });
  }

  const { store, user } = auth;
  const created = {
    id: `macro-${crypto.randomUUID().slice(0, 8)}`,
    ...d,
    hitCount: 0,
  };
  store.macros = [created, ...(store.macros || [])];
  logAudit(store, 'macro_created', created.id, { name: created.name, actor: user.name, role: user.role });
  await writeStore(store);
  broadcastSync('settings_updated', { actor: user.name });
  res.status(201).json(store.macros);
}));

app.patch('/api/macros/:id', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageRules', res, 'Editing support macros requires rules permission.')) {
    return;
  }

  const parsed = macroSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid macro configuration', issues: parsed.error.flatten() });
  }
  const d = parsed.data;
  if (!d.replyTemplate && !d.assignTo && !d.addNote && d.action === 'none') {
    return res.status(400).json({ error: 'Macro must include at least one action (draft, assignment, note, or status).' });
  }

  const { store, user } = auth;
  const macro = (store.macros || []).find((m) => m.id === req.params.id);
  if (!macro) return res.status(404).json({ error: 'Macro not found' });

  macro.name = d.name;
  macro.description = d.description;
  macro.replyTemplate = d.replyTemplate;
  macro.assignTo = d.assignTo;
  macro.addNote = d.addNote;
  macro.action = d.action;

  logAudit(store, 'macro_updated', macro.id, { name: macro.name, actor: user.name, role: user.role });
  await writeStore(store);
  broadcastSync('settings_updated', { actor: user.name });
  res.json(store.macros);
}));

app.delete('/api/macros/:id', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageRules', res, 'Deleting support macros requires rules permission.')) {
    return;
  }

  const { store, user } = auth;
  const exists = (store.macros || []).some((m) => m.id === req.params.id);
  if (!exists) return res.status(404).json({ error: 'Macro not found' });

  store.macros = (store.macros || []).filter((m) => m.id !== req.params.id);
  logAudit(store, 'macro_deleted', req.params.id, { actor: user.name, role: user.role });
  await writeStore(store);
  broadcastSync('settings_updated', { actor: user.name });
  res.json(store.macros);
}));

// Quick Response Templates Manager
app.post('/api/templates', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'editDrafts', res, 'Creating response templates requires draft permission.')) return;

  const parsed = templateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid template fields', issues: parsed.error.flatten() });
  }
  const { store, user } = auth;
  const created = { id: crypto.randomUUID(), ...parsed.data };
  store.templates = [created, ...(store.templates || [])];
  logAudit(store, 'template_created', created.id, { name: created.name, category: created.category, actor: user.name, role: user.role });
  await writeStore(store);
  broadcastSync('settings_updated', { actor: user.name });
  res.status(201).json(store.templates);
}));

app.patch('/api/templates/:id', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'editDrafts', res, 'Editing response templates requires draft permission.')) return;

  const parsed = templateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid template fields', issues: parsed.error.flatten() });
  }
  const { store, user } = auth;
  const tpl = (store.templates || []).find((t) => t.id === req.params.id);
  if (!tpl) return res.status(404).json({ error: 'Template not found' });

  tpl.name = parsed.data.name;
  tpl.category = parsed.data.category;
  tpl.text = parsed.data.text;

  logAudit(store, 'template_updated', tpl.id, { name: tpl.name, category: tpl.category, actor: user.name, role: user.role });
  await writeStore(store);
  broadcastSync('settings_updated', { actor: user.name });
  res.json(store.templates);
}));

app.delete('/api/templates/:id', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageRules', res, 'Deleting team templates requires rules management permission.')) return;

  const { store, user } = auth;
  const exists = (store.templates || []).some((t) => t.id === req.params.id);
  if (!exists) return res.status(404).json({ error: 'Template not found' });

  store.templates = store.templates.filter((t) => t.id !== req.params.id);
  logAudit(store, 'template_deleted', req.params.id, { actor: user.name, role: user.role });
  await writeStore(store);
  broadcastSync('settings_updated', { actor: user.name });
  res.json(store.templates);
}));

// Update Automation Rules & SLA Thresholds
app.patch('/api/rules', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  if (denyIfMissingPerm(auth.user, 'manageRules', res, 'Updating automation rules requires rules permission.')) return;

  const body = req.body?.reset ? DEFAULT_RULES : req.body;
  const parsed = rulesSchema.safeParse(body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid rule configuration', issues: parsed.error.flatten() });
  }

  const { store, user } = auth;
  store.rules = parsed.data;
  logAudit(store, 'rules_updated', 'automation-rules', {
    ...parsed.data,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  scheduleAutoSlaMonitor(store.rules);
  broadcastSync('settings_updated', { actor: user.name });
  res.json(store.rules);
}));

app.post('/api/mailer/verify', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'manageRules', res, 'Rule management permission is required to verify outbound email.')) {
    return;
  }

  const parsed = verifyMailerSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid test email address', issues: parsed.error.flatten() });
  }

  try {
    const check = await verifyMailerConnection();
    let testDelivery = null;
    if (parsed.data.testEmail) {
      const sent = await sendTestEmail(parsed.data.testEmail, user.name);
      testDelivery = {
        recipient: parsed.data.testEmail,
        provider: sent.provider,
        messageId: sent.messageId,
      };
    }

    logAudit(store, 'mailer_verified', 'mailer-config', {
      provider: check.provider,
      ...(testDelivery ? { testRecipient: testDelivery.recipient, messageId: testDelivery.messageId } : {}),
      actor: user.name,
      role: user.role,
    });
    await writeStore(store);
    res.json({ ...check, ...(testDelivery ? { testDelivery } : {}) });
  } catch (err) {
    res.status(502).json({ ok: false, error: err?.message || 'Mailer verification failed.' });
  }
}));

// Outbound Team Alerts (Slack / Discord / Custom Webhook)
function maskWebhookUrl(url) {
  if (!url) return '';
  if (url.length <= 24) return '••••••••';
  return `${url.slice(0, 20)}••••••••${url.slice(-6)}`;
}

async function fireRuleAlert(store, eventType, inquiry) {
  const alerts = store.alerts || DEFAULT_ALERTS;
  if (!alerts.enabled || !alerts.webhookUrl) return;
  const result = await sendAlertNotification(alerts, eventType, {
    inquiryId: inquiry.id,
    name: inquiry.name,
    email: inquiry.email,
    subject: inquiry.subject,
    category: inquiry.classification?.category,
    priority: inquiry.classification?.priority,
    status: inquiry.status,
  });
  if (!result.skipped) {
    logAudit(store, result.sent ? 'alert_dispatched' : 'alert_failed', inquiry.id, {
      eventType,
      provider: alerts.provider,
      ...(result.error ? { error: result.error } : {}),
    });
  }
}

app.get('/api/alerts', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  const alerts = store.alerts || DEFAULT_ALERTS;
  const canManage = hasPermission(user, 'manageRules');
  res.json({
    ...alerts,
    webhookUrl: canManage ? alerts.webhookUrl : maskWebhookUrl(alerts.webhookUrl),
    isMasked: !canManage,
  });
}));

app.patch('/api/alerts', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'manageRules', res, 'Rule management permission is required to configure team alerts.')) {
    return;
  }
  const parsed = alertsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid alert configuration', issues: parsed.error.flatten() });
  }
  const existingLastDigest = store.alerts?.lastDigestDispatchedAt || null;
  store.alerts = {
    ...DEFAULT_ALERTS,
    ...parsed.data,
    lastDigestDispatchedAt: existingLastDigest,
  };
  logAudit(store, 'alerts_updated', 'alerts-config', {
    enabled: store.alerts.enabled,
    provider: store.alerts.provider,
    autoDigestEnabled: Boolean(store.alerts.autoDigestEnabled),
    autoDigestIntervalHours: store.alerts.autoDigestIntervalHours,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('settings_updated', { actor: user.name });
  res.json({ ...store.alerts, isMasked: false });
}));

app.post('/api/alerts/test', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'manageRules', res, 'Rule management permission is required to send test alerts.')) {
    return;
  }
  const config = req.body?.webhookUrl ? { ...store.alerts, ...req.body } : store.alerts;
  if (!config?.webhookUrl) {
    return res.status(400).json({ error: 'Enter a webhook URL before testing alert delivery.' });
  }
  const result = await sendAlertNotification(config, 'test_alert', {
    message: `Test notification triggered by ${user.name}`,
  }, true);
  if (!result.sent) {
    return res.status(502).json({ error: result.error || 'Alert destination rejected test notification.' });
  }
  logAudit(store, 'alert_test_sent', 'alerts-config', { provider: config.provider, actor: user.name });
  await writeStore(store);
  res.json({ ok: true, status: result.status });
}));

function wakeDueSnoozedInquiries(store, nowMs = Date.now(), actor = 'Scheduled Monitor', filterFn = null) {
  const wokenIds = [];
  const nowIso = new Date(nowMs).toISOString();
  for (const item of store.inquiries || []) {
    if (filterFn && !filterFn(item)) continue;
    if (item.archivedAt || !item.snooze?.until) continue;
    const dueMs = Date.parse(item.snooze.until);
    if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;

    const reason = item.snooze.reason || '';
    delete item.snooze;
    item.updatedAt = nowIso;
    wokenIds.push(item.id);

    logAudit(store, 'ticket_snooze_woken', item.id, {
      reason,
      actor,
      role: 'system',
    });
    pushNotification(store, {
      type: 'ticket_woken',
      severity: 'info',
      title: `Follow-up due: "${item.subject}"`,
      body: reason ? `Snooze reason: ${reason}` : 'Snoozed follow-up timer expired — ticket returned to active queue.',
      inquiryId: item.id,
      assignee: item.assignee || null,
      actor,
    });
  }
  return { wokenCount: wokenIds.length, wokenIds };
}

// SLA Breach Detection & On-Demand Sweep
function computeSlaSnapshot(store) {
  const rules = store.rules || DEFAULT_RULES;
  const nowMs = Date.now();
  const breachedInquiries = [];
  let atRiskCount = 0;

  for (const item of store.inquiries) {
    if (item.archivedAt || item.status === 'sent' || item.status === 'rejected') continue;
    if (item.snooze?.until && Date.parse(item.snooze.until) > nowMs) continue;
    const targetHours =
      item.slaTargetHours ||
      (item.classification?.priority === 'high' ? rules.slaHighPriorityHours : rules.slaNormalPriorityHours);
    const createdMs = new Date(item.createdAt).getTime();
    const deadlineMs = item.slaDeadline ? new Date(item.slaDeadline).getTime() : createdMs + targetHours * 3600 * 1000;
    const remainingMs = deadlineMs - nowMs;

    if (remainingMs <= 0) {
      const overdueHours = Math.max(1, Math.ceil(Math.abs(remainingMs) / (3600 * 1000)));
      breachedInquiries.push({
        id: item.id,
        name: item.name,
        email: item.email,
        subject: item.subject,
        category: item.classification?.category || 'general',
        priority: item.classification?.priority || 'normal',
        status: item.status,
        assignee: item.assignee || 'Unassigned',
        overdueHours,
      });
    } else if (remainingMs <= targetHours * 3600 * 1000 * 0.25) {
      atRiskCount++;
    }
  }

  return {
    breachedCount: breachedInquiries.length,
    atRiskCount,
    breachedInquiries,
    checkedAt: new Date(nowMs).toISOString(),
  };
}

function applySlaBreachAutoEscalation(store, snapshot, actor = 'Scheduled SLA Monitor', filterFn = null) {
  const rules = store.rules || DEFAULT_RULES;
  if (!rules.autoEscalateBreachedPriority) {
    return { escalatedCount: 0, escalatedIds: [] };
  }

  const now = new Date().toISOString();
  const escalatedIds = [];

  for (const breached of snapshot.breachedInquiries || []) {
    const inquiry = (store.inquiries || []).find((item) => item.id === breached.id);
    if (!inquiry || inquiry.archivedAt || inquiry.status === 'sent' || inquiry.status === 'rejected') continue;
    if (filterFn && !filterFn(inquiry)) continue;
    if ((inquiry.classification?.priority || 'normal') !== 'normal') continue;

    inquiry.classification = {
      ...(inquiry.classification || {}),
      priority: 'high',
    };
    const tags = Array.isArray(inquiry.tags) ? [...inquiry.tags] : [];
    if (!tags.includes('sla-escalated')) {
      tags.push('sla-escalated');
    }
    inquiry.tags = tags.slice(0, 12);
    inquiry.updatedAt = now;
    breached.priority = 'high';

    escalatedIds.push(inquiry.id);
    logAudit(store, 'sla_priority_escalated', inquiry.id, {
      fromPriority: 'normal',
      toPriority: 'high',
      overdueHours: breached.overdueHours,
      actor,
      role: actor === 'Scheduled SLA Monitor' ? 'system' : 'operator',
    });
    pushNotification(store, {
      type: 'sla_breach',
      severity: 'urgent',
      title: `SLA auto-escalated #${inquiry.id.slice(0, 8)} to HIGH`,
      body: `"${inquiry.subject}" overdue by ${breached.overdueHours}h — tagged #sla-escalated.`,
      inquiryId: inquiry.id,
      assignee: inquiry.assignee || null,
      actor,
    });
  }

  return { escalatedCount: escalatedIds.length, escalatedIds };
}

const SLA_ALERT_COOLDOWN_MS = 60 * 60 * 1000;
const slaAlertCooldown = new Map();
let slaMonitorTimer = null;
const slaMonitorState = {
  lastRunAt: null,
  lastBreachedCount: 0,
  lastAlertedCount: 0,
  running: false,
};

async function runAutoSlaMonitorSweep() {
  if (slaMonitorState.running) return;
  slaMonitorState.running = true;
  try {
    const store = await readStore();
    const rules = store.rules || DEFAULT_RULES;
    if (rules.autoSlaMonitorEnabled === false) return;

    const nowMs = Date.now();
    const { wokenCount } = wakeDueSnoozedInquiries(store, nowMs, 'Scheduled SLA Monitor');
    const snapshot = computeSlaSnapshot(store);
    const { escalatedCount } = applySlaBreachAutoEscalation(store, snapshot, 'Scheduled SLA Monitor');
    slaMonitorState.lastRunAt = snapshot.checkedAt;
    slaMonitorState.lastBreachedCount = snapshot.breachedCount;

    const newlyBreached = snapshot.breachedInquiries.filter(
      (b) => nowMs - (slaAlertCooldown.get(b.id) || 0) >= SLA_ALERT_COOLDOWN_MS
    );

    if (newlyBreached.length > 0) {
      for (const b of newlyBreached) {
        slaAlertCooldown.set(b.id, nowMs);
      }
      slaMonitorState.lastAlertedCount = newlyBreached.length;

      const alerts = store.alerts || DEFAULT_ALERTS;
      let alertDispatched = false;
      const top = newlyBreached[0];
      pushNotification(store, {
        type: 'sla_breach',
        severity: 'warning',
        title: `${newlyBreached.length} SLA breach(es) detected`,
        body: `Oldest: "${top.subject}" (${top.overdueHours}h overdue)`,
        inquiryId: top.id,
        assignee: top.assignee && top.assignee !== 'Unassigned' ? top.assignee : null,
        actor: 'Scheduled SLA Monitor',
      });
      if (alerts.enabled && alerts.webhookUrl) {
        const result = await sendAlertNotification(alerts, 'sla_breach_alert', {
          message: `Scheduled SLA Monitor: ${newlyBreached.length} newly breached ticket(s) (${snapshot.atRiskCount} at risk). Oldest: "${top.subject}" (${top.overdueHours}h overdue, owner: ${top.assignee}).`,
          breachedCount: newlyBreached.length,
          atRiskCount: snapshot.atRiskCount,
        });
        alertDispatched = Boolean(result.sent);
      }
      await dispatchOutboundEventWebhooks(store, 'sla.breached', {
        breachedCount: newlyBreached.length,
        atRiskCount: snapshot.atRiskCount,
        oldestId: top.id,
        oldestSubject: top.subject,
      });

      logAudit(store, 'sla_auto_scan', 'sla-monitor', {
        breachedCount: snapshot.breachedCount,
        newlyAlertedCount: newlyBreached.length,
        atRiskCount: snapshot.atRiskCount,
        alertDispatched,
        actor: 'Scheduled SLA Monitor',
        role: 'system',
      });
    }
    const digestSweep = await maybeDispatchScheduledDigest(store, nowMs, 'Scheduled Digest Monitor');
    if (wokenCount > 0 || newlyBreached.length > 0 || escalatedCount > 0 || digestSweep.dispatched) {
      await writeStore(store);
      broadcastSync(wokenCount > 0 || escalatedCount > 0 ? 'inquiries_updated' : 'settings_updated', {
        actor: 'sla-monitor',
      });
    }
  } catch (err) {
    console.warn('Scheduled SLA Monitor sweep failed:', err?.message || err);
  } finally {
    slaMonitorState.running = false;
  }
}

function scheduleAutoSlaMonitor(rules = DEFAULT_RULES) {
  if (slaMonitorTimer) {
    clearInterval(slaMonitorTimer);
    slaMonitorTimer = null;
  }
  if (rules.autoSlaMonitorEnabled === false) return;

  const envMs = Number(process.env.SLA_SCAN_INTERVAL_MS);
  const intervalMs = Number.isFinite(envMs) && envMs > 0
    ? envMs
    : Math.max(1, Math.min(60, Number(rules.slaCheckIntervalMinutes || 5))) * 60 * 1000;

  slaMonitorTimer = setInterval(() => {
    void runAutoSlaMonitorSweep();
  }, intervalMs);
  slaMonitorTimer.unref?.();
}

app.get('/api/sla/breaches', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  const rules = store.rules || DEFAULT_RULES;
  const scopedStore = hasPermission(user, 'viewAllTickets')
    ? store
    : { ...store, inquiries: store.inquiries.filter((item) => canAccessInquiry(user, item)) };
  res.json({
    ...computeSlaSnapshot(scopedStore),
    monitor: {
      enabled: rules.autoSlaMonitorEnabled !== false,
      intervalMinutes: rules.slaCheckIntervalMinutes || 5,
      lastRunAt: slaMonitorState.lastRunAt,
      lastBreachedCount: slaMonitorState.lastBreachedCount,
      lastAlertedCount: slaMonitorState.lastAlertedCount,
    },
  });
}));

app.post('/api/sla/scan', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Operator permission is required to trigger SLA sweeps.')) {
    return;
  }

  const { wokenCount } = wakeDueSnoozedInquiries(store, Date.now(), user.name, (item) =>
    hasPermission(user, 'viewAllTickets') ? true : canAccessInquiry(user, item)
  );
  const scopedStore = hasPermission(user, 'viewAllTickets')
    ? store
    : { ...store, inquiries: store.inquiries.filter((item) => canAccessInquiry(user, item)) };
  const snapshot = computeSlaSnapshot(scopedStore);
  const { escalatedCount, escalatedIds } = applySlaBreachAutoEscalation(
    store,
    snapshot,
    user.name,
    (item) => (hasPermission(user, 'viewAllTickets') ? true : canAccessInquiry(user, item)),
  );
  const alerts = store.alerts || DEFAULT_ALERTS;
  let alertDispatched = false;
  let alertError = null;

  if (snapshot.breachedCount > 0 && alerts.enabled && alerts.webhookUrl) {
    const top = snapshot.breachedInquiries[0];
    const result = await sendAlertNotification(alerts, 'sla_breach_alert', {
      message: `${snapshot.breachedCount} active ticket(s) breached SLA (${snapshot.atRiskCount} at risk). Oldest: "${top.subject}" (${top.overdueHours}h overdue, owner: ${top.assignee}).`,
      breachedCount: snapshot.breachedCount,
      atRiskCount: snapshot.atRiskCount,
    });
    alertDispatched = Boolean(result.sent);
    if (result.error) alertError = result.error;
  }

  logAudit(store, 'sla_breach_scan', 'sla-monitor', {
    breachedCount: snapshot.breachedCount,
    atRiskCount: snapshot.atRiskCount,
    escalatedCount,
    alertDispatched,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync(wokenCount > 0 || escalatedCount > 0 ? 'inquiries_updated' : 'settings_updated', { actor: user.name });

  res.json({ ...snapshot, wokenCount, escalatedCount, escalatedIds, alertDispatched, ...(alertError ? { alertError } : {}) });
}));

// Shared Routing & Approval Evaluator (Live Intake + Playbook Dry-Run Simulator)
function computeIntakeRoutingDecision({ store, existingTier = 'standard', aiResult, pbResult }) {
  const rules = store.rules || DEFAULT_RULES;
  const tierRank = { standard: 1, enterprise: 2, vip: 3 };
  let effectiveTier = existingTier || 'standard';
  if (pbResult.upgradeContactTier && (tierRank[pbResult.upgradeContactTier] || 0) > (tierRank[effectiveTier] || 1)) {
    effectiveTier = pbResult.upgradeContactTier;
  }

  const isVip = effectiveTier === 'vip';
  const flaggedByCategory = rules.alwaysFlagCategories.includes(aiResult.category);
  const belowConfidence = (aiResult.confidence || 0) < rules.confidenceThreshold;
  const effectivePriority = pbResult.setPriority || (isVip ? 'high' : aiResult.priority);

  const approvalReasons = [];
  if (aiResult.requiresApproval) approvalReasons.push('AI risk/sensitivity check');
  if (flaggedByCategory) approvalReasons.push(`Always-flag category (${aiResult.category})`);
  if (belowConfidence) approvalReasons.push(`Confidence below ${Math.round(rules.confidenceThreshold * 100)}%`);
  if (isVip) approvalReasons.push('VIP contact SLA');
  if (pbResult.forceApproval) approvalReasons.push('Playbook force-approval');

  const requiresApproval = approvalReasons.length > 0;
  let status = 'draft_ready';
  if (requiresApproval) {
    status = 'pending_approval';
  } else if (rules.autoApproveLowRisk) {
    status = 'approved';
  }

  const slaTargetHours = effectivePriority === 'high' ? rules.slaHighPriorityHours : rules.slaNormalPriorityHours;
  let autoAssignee = pbResult.assignTo || (rules.autoRouteByCategory ? (rules.categoryRoutes?.[aiResult.category] || '') : '');
  if (autoAssignee) {
    const matchedAssigneeUser = (store.users || []).find((u) => u.name === autoAssignee);
    if (matchedAssigneeUser && !matchedAssigneeUser.active) {
      autoAssignee = '';
    }
  }

  return {
    effectiveTier,
    isVip,
    effectivePriority,
    requiresApproval,
    approvalReasons,
    status,
    slaTargetHours,
    autoAssignee,
  };
}

// Shared Inquiry Intake Pipeline (UI + Webhooks)
async function ingestInquiry(store, data, source = 'ui') {
  const now = new Date().toISOString();

  let contact = store.contacts.find((c) => c.email.toLowerCase() === data.email.toLowerCase());
  if (!contact) {
    contact = {
      id: crypto.randomUUID(),
      name: data.name,
      email: data.email,
      tier: 'standard',
      createdAt: now,
      updatedAt: now,
    };
    store.contacts.unshift(contact);
  } else {
    contact.name = data.name;
    contact.updatedAt = now;
  }

  const aiResult = await analyzeAndDraft(data.name, data.subject, data.message, store.knowledge || []);
  const rules = store.rules || DEFAULT_RULES;
  const pbResult = evaluatePlaybooks({
    inquiryData: data,
    category: aiResult.category,
    playbooks: store.playbooks || [],
  });

  const decision = computeIntakeRoutingDecision({
    store,
    existingTier: contact.tier || 'standard',
    aiResult,
    pbResult,
  });

  if (decision.effectiveTier !== contact.tier) {
    contact.tier = decision.effectiveTier;
    contact.updatedAt = now;
  }

  const effectivePriority = decision.effectivePriority;
  const isVip = decision.isVip;
  const requiresApproval = decision.requiresApproval;
  const status = decision.status;
  const slaTargetHours = decision.slaTargetHours;
  const slaDeadline = new Date(Date.now() + slaTargetHours * 3600 * 1000).toISOString();
  const autoAssignee = decision.autoAssignee;
  const autoNotes = pbResult.autoNotes.map((n) => ({
    id: crypto.randomUUID(),
    author: `Playbook: ${n.playbookName}`,
    role: 'automation',
    text: n.text,
    at: now,
  }));

  if (pbResult.matchedPlaybooks.length > 0 && Array.isArray(store.playbooks)) {
    const hitIds = new Set(pbResult.matchedPlaybooks.map((m) => m.id));
    for (const pb of store.playbooks) {
      if (hitIds.has(pb.id)) {
        pb.hitCount = (pb.hitCount || 0) + 1;
        pb.lastTriggeredAt = now;
      }
    }
  }

  const inquiry = {
    id: crypto.randomUUID(),
    ...data,
    contactId: contact.id,
    classification: {
      category: aiResult.category,
      priority: effectivePriority,
      requiresApproval,
      sentiment: aiResult.sentiment,
      confidence: aiResult.confidence,
      method: aiResult.method,
      ...(aiResult.matchedArticles?.length ? { matchedArticles: aiResult.matchedArticles } : {}),
      ...(pbResult.matchedPlaybooks.length > 0 ? { matchedPlaybooks: pbResult.matchedPlaybooks } : {}),
    },
    draft: aiResult.draft,
    status,
    ...(autoAssignee ? { assignee: autoAssignee } : {}),
    notes: autoNotes,
    thread: [
      {
        id: crypto.randomUUID(),
        sender: 'customer',
        author: data.name,
        body: data.message,
        channel: data.channel || 'web_form',
        at: now,
      },
    ],
    slaTargetHours,
    slaDeadline,
    createdAt: now,
    updatedAt: now,
  };

  store.inquiries.unshift(inquiry);

  logAudit(store, 'inquiry_created', inquiry.id, {
    category: aiResult.category,
    priority: effectivePriority,
    channel: inquiry.channel,
    method: aiResult.method,
    status: inquiry.status,
    ...(autoAssignee ? { autoAssignee } : {}),
    ...(isVip ? { vipContact: true } : {}),
    ...(pbResult.matchedPlaybooks.length > 0
      ? { playbooks: pbResult.matchedPlaybooks.map((p) => p.name) }
      : {}),
    source,
  });

  const alerts = store.alerts || DEFAULT_ALERTS;
  if (alerts.notifyOnEscalation && inquiry.status === 'pending_approval') {
    await fireRuleAlert(store, 'escalation_required', inquiry);
  } else if (alerts.notifyOnHighPriority && inquiry.classification.priority === 'high') {
    await fireRuleAlert(store, 'high_priority_inquiry', inquiry);
  }
  await dispatchOutboundEventWebhooks(store, 'inquiry.created', {
    id: inquiry.id,
    refId: inquiry.id.slice(0, 8),
    name: inquiry.name,
    email: inquiry.email,
    subject: inquiry.subject,
    category: inquiry.classification.category,
    priority: inquiry.classification.priority,
    status: inquiry.status,
  });

  return inquiry;
}

// Create Inquiry (Intake -> AI Analyze & Draft -> Local CRM Upsert)
app.post('/api/inquiries', async (req, res, next) => {
  try {
    const auth = await authenticate(req, res);
    if (!auth) return;
    const { store, user } = auth;
    if (denyIfMissingPerm(user, 'createInquiries', res, 'Permission to create inquiries is required.')) {
      return;
    }

    const parsed = inquirySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed', issues: parsed.error.flatten() });
    }

    const inquiry = await ingestInquiry(store, parsed.data, 'ui');
    if (!inquiry.assignee && !hasPermission(user, 'viewAllTickets')) {
      inquiry.assignee = user.name;
    }
    await writeStore(store);
    broadcastSync('inquiries_updated', { actor: user.name });
    res.status(201).json(inquiry);
  } catch (err) {
    next(err);
  }
});

// Edit Draft Before Approval
app.patch('/api/inquiries/:id/draft', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Draft editing permission is required.')) {
    return;
  }

  const parsed = draftEditSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid draft content', issues: parsed.error.flatten() });
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);

  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }
  if (inquiry.status === 'approved' || inquiry.status === 'sent') {
    return res.status(400).json({ error: 'Cannot edit an already approved or sent response' });
  }
  if (parsed.data.expectedUpdatedAt && inquiry.updatedAt && parsed.data.expectedUpdatedAt !== inquiry.updatedAt) {
    return res.status(409).json({
      error: 'Another teammate updated this draft. Reload latest changes before saving.',
      code: 'DRAFT_CONFLICT',
      currentUpdatedAt: inquiry.updatedAt,
    });
  }

  inquiry.draft = parsed.data.draft;
  inquiry.updatedAt = new Date().toISOString();
  inquiry.isEdited = true;

  const pMap = ticketPresenceMap.get(inquiry.id);
  if (pMap?.has(user.id)) {
    pMap.set(user.id, { ...pMap.get(user.id), mode: 'viewing', at: inquiry.updatedAt, expiresAt: Date.now() + PRESENCE_TTL_MS });
  }

  logAudit(store, 'draft_edited', inquiry.id, { actor: user.name, role: user.role });
  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.json(inquiry);
}));

// Real-Time Agent Ticket Presence & Collision Detection
app.get('/api/presence', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  res.json(getScopedPresenceSnapshot(auth.store, auth.user));
}));

app.post('/api/inquiries/:id/presence', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;

  const parsed = presenceSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid presence mode', issues: parsed.error.flatten() });
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }

  pruneExpiredPresence();
  // Remove previous ticket presence locks for this user so an operator focuses one ticket at a time
  clearUserPresence(user.id);
  const nowIso = new Date().toISOString();
  const userMap = ticketPresenceMap.get(inquiry.id) || new Map();
  userMap.set(user.id, {
    userId: user.id,
    userName: user.name,
    role: user.role,
    mode: parsed.data.mode,
    at: nowIso,
    expiresAt: Date.now() + PRESENCE_TTL_MS,
  });
  ticketPresenceMap.set(inquiry.id, userMap);

  broadcastSync('presence_updated', { actor: user.name });
  res.json({
    inquiryId: inquiry.id,
    activePeers: Array.from(userMap.values()).map(({ userId, userName, role, mode, at }) => ({
      userId,
      userName,
      role,
      mode,
      at,
    })),
  });
}));

app.delete('/api/inquiries/:id/presence', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const userMap = ticketPresenceMap.get(req.params.id);
  if (userMap && userMap.delete(auth.user.id)) {
    if (userMap.size === 0) ticketPresenceMap.delete(req.params.id);
    broadcastSync('presence_updated', { actor: auth.user.name });
  }
  res.json({ ok: true });
}));

// Redact Sensitive Data (Cards / SSN / API Secrets) in Draft
app.post('/api/inquiries/:id/redact', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Draft editing permission is required to redact sensitive data.')) {
    return;
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }
  if (inquiry.status === 'sent') {
    return res.status(400).json({ error: 'Cannot redact an already sent response.' });
  }

  const { text, redactedCount } = redactSensitiveContent(inquiry.draft);
  if (redactedCount > 0) {
    inquiry.draft = text;
    inquiry.isEdited = true;
    inquiry.updatedAt = new Date().toISOString();
    logAudit(store, 'draft_redacted', inquiry.id, {
      redactedCount,
      actor: user.name,
      role: user.role,
    });
    await writeStore(store);
    broadcastSync('inquiries_updated', { actor: user.name });
  }

  res.json({ inquiry, redactedCount });
}));

function normalizeTagSlug(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^#+/, '')
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

app.patch('/api/inquiries/:id/tags', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Editing permission is required to update ticket tags.')) {
    return;
  }

  const rawTags = Array.isArray(req.body?.tags) ? req.body.tags : null;
  if (!rawTags) return res.status(400).json({ error: 'tags array is required.' });

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }

  const cleaned = Array.from(new Set(rawTags.map(normalizeTagSlug).filter((t) => t.length >= 2))).slice(0, 10);
  inquiry.tags = cleaned;
  inquiry.updatedAt = new Date().toISOString();

  logAudit(store, 'ticket_tags_updated', inquiry.id, {
    tags: cleaned,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.json(inquiry);
}));

app.post('/api/inquiries/:id/snooze', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Editing permission is required to snooze tickets.')) {
    return;
  }

  const parsed = snoozeTicketSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid snooze schedule', issues: parsed.error.flatten() });
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }
  if (inquiry.archivedAt) {
    return res.status(400).json({ error: 'Archived tickets cannot be snoozed.' });
  }

  const nowMs = Date.now();
  let untilMs = NaN;
  if (typeof parsed.data.minutes === 'number') {
    untilMs = nowMs + parsed.data.minutes * 60 * 1000;
  } else if (parsed.data.until) {
    untilMs = Date.parse(parsed.data.until);
  }
  if (!Number.isFinite(untilMs) || untilMs <= nowMs) {
    return res.status(400).json({ error: 'Snooze time must be a valid future timestamp or duration in minutes.' });
  }
  if (untilMs - nowMs > 90 * 24 * 60 * 60 * 1000) {
    return res.status(400).json({ error: 'Tickets can be snoozed for up to 90 days.' });
  }

  const nowIso = new Date(nowMs).toISOString();
  inquiry.snooze = {
    until: new Date(untilMs).toISOString(),
    reason: parsed.data.reason || '',
    snoozedBy: user.name,
    snoozedAt: nowIso,
  };
  inquiry.updatedAt = nowIso;

  logAudit(store, 'ticket_snoozed', inquiry.id, {
    until: inquiry.snooze.until,
    reason: inquiry.snooze.reason,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.json(inquiry);
}));

app.delete('/api/inquiries/:id/snooze', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Editing permission is required to wake snoozed tickets.')) {
    return;
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }

  if (inquiry.snooze) {
    delete inquiry.snooze;
    inquiry.updatedAt = new Date().toISOString();
    logAudit(store, 'ticket_unsnoozed', inquiry.id, {
      actor: user.name,
      role: user.role,
    });
    await writeStore(store);
    broadcastSync('inquiries_updated', { actor: user.name });
  }
  res.json(inquiry);
}));

app.post('/api/snooze/sweep', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Operator permission is required to wake due snoozed tickets.')) {
    return;
  }
  const result = wakeDueSnoozedInquiries(store, Date.now(), user.name, (item) =>
    hasPermission(user, 'viewAllTickets') ? true : canAccessInquiry(user, item)
  );
  if (result.wokenCount > 0) {
    await writeStore(store);
    broadcastSync('inquiries_updated', { actor: user.name });
  }
  res.json(result);
}));
// Regenerate Draft with Chosen Tone
app.post('/api/inquiries/:id/regenerate', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Draft editing permission is required.')) {
    return;
  }

  const parsed = regenerateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid tone option', issues: parsed.error.flatten() });
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);

  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }
  if (inquiry.status === 'approved' || inquiry.status === 'sent') {
    return res.status(400).json({ error: 'Cannot regenerate an already approved or sent response' });
  }

  const result = await regenerateDraft(inquiry, parsed.data.tone, store.knowledge || []);
  inquiry.draft = result.draft;
  inquiry.classification.method = result.method;
  if (result.matchedArticles?.length) {
    inquiry.classification.matchedArticles = result.matchedArticles;
  }
  inquiry.updatedAt = new Date().toISOString();

  logAudit(store, 'draft_regenerated', inquiry.id, {
    tone: parsed.data.tone,
    method: result.method,
    actor: user.name,
    role: user.role,
  });

  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.json(inquiry);
}));

// Assign Ticket Owner
app.patch('/api/inquiries/:id/assign', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'assignTickets', res, 'Ticket assignment permission is required.')) {
    return;
  }

  const parsed = assignSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid assignee', issues: parsed.error.flatten() });
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }

  const nextAssignee = parsed.data.assignee || '';
  if (nextAssignee) {
    inquiry.assignee = nextAssignee;
  } else {
    delete inquiry.assignee;
  }
  inquiry.updatedAt = new Date().toISOString();

  logAudit(store, 'ticket_assigned', inquiry.id, {
    assignee: nextAssignee || 'unassigned',
    actor: user.name,
    role: user.role,
  });
  if (nextAssignee && nextAssignee !== user.name) {
    pushNotification(store, {
      type: 'ticket_assigned',
      severity: 'info',
      title: `Ticket assigned: ${inquiry.subject}`,
      body: `#${inquiry.id.slice(0, 8)} assigned to ${nextAssignee} by ${user.name}`,
      inquiryId: inquiry.id,
      assignee: nextAssignee,
      actor: user.name,
    });
  }

  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.json(inquiry);
}));

// Scoped Per-Ticket Audit Activity Timeline
app.get('/api/inquiries/:id/activity', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }

  const events = (store.audit || [])
    .filter((a) => a.entityId === inquiry.id)
    .slice(0, 80);

  res.json({ inquiryId: inquiry.id, events });
}));

// Structured Case Briefing JSON Snapshot (RBAC-scoped)
app.get('/api/inquiries/:id/summary.json', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }

  res.json({
    exportedAt: new Date().toISOString(),
    exportedBy: user.name,
    inquiry: {
      id: inquiry.id,
      refId: inquiry.id.slice(0, 8),
      name: inquiry.name,
      email: inquiry.email,
      subject: inquiry.subject,
      channel: inquiry.channel || 'web_form',
      status: inquiry.status,
      assignee: inquiry.assignee || 'Unassigned',
      classification: inquiry.classification,
      slaTargetHours: inquiry.slaTargetHours ?? null,
      slaDeadline: inquiry.slaDeadline || null,
      tags: inquiry.tags || [],
      checklist: inquiry.checklist || [],
      snooze: inquiry.snooze || null,
      csat: inquiry.csat || null,
      notes: inquiry.notes || [],
      thread: inquiry.thread || [],
      draft: inquiry.draft,
      createdAt: inquiry.createdAt,
      updatedAt: inquiry.updatedAt,
    },
  });
}));

function applyTriageUpdate(store, inquiry, { category, priority }, now = new Date().toISOString()) {
  const prevCategory = inquiry.classification?.category || 'general';
  const prevPriority = inquiry.classification?.priority || 'normal';
  const nextCategory = category || prevCategory;
  const nextPriority = priority || prevPriority;

  const rules = store.rules || DEFAULT_RULES;
  const slaTargetHours = nextPriority === 'high' ? rules.slaHighPriorityHours : rules.slaNormalPriorityHours;
  const createdMs = Date.parse(inquiry.createdAt) || Date.now();
  const flaggedByCategory = Array.isArray(rules.alwaysFlagCategories) && rules.alwaysFlagCategories.includes(nextCategory);
  const requiresApproval = Boolean(inquiry.classification?.requiresApproval || flaggedByCategory || nextPriority === 'high');

  inquiry.classification = {
    ...(inquiry.classification || {}),
    category: nextCategory,
    priority: nextPriority,
    requiresApproval,
    method: 'human-override',
  };
  if (requiresApproval && inquiry.status === 'draft_ready') {
    inquiry.status = 'pending_approval';
  }
  inquiry.slaTargetHours = slaTargetHours;
  inquiry.slaDeadline = new Date(createdMs + slaTargetHours * 3600 * 1000).toISOString();
  inquiry.updatedAt = now;

  return { prevCategory, prevPriority, nextCategory, nextPriority, slaTargetHours };
}

// Human-in-the-Loop Ticket Category & Priority Override
app.patch('/api/inquiries/:id/triage', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Editing permission is required to re-triage tickets.')) {
    return;
  }

  const parsed = triageOverrideSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid triage update', issues: parsed.error.flatten() });
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }
  if (inquiry.archivedAt || inquiry.status === 'sent') {
    return res.status(400).json({ error: 'Archived or dispatched tickets cannot be re-triaged.' });
  }

  const { prevCategory, prevPriority, nextCategory, nextPriority, slaTargetHours } = applyTriageUpdate(
    store,
    inquiry,
    parsed.data,
  );

  logAudit(store, 'ticket_triaged', inquiry.id, {
    from: { category: prevCategory, priority: prevPriority },
    to: { category: nextCategory, priority: nextPriority },
    slaTargetHours,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.json(inquiry);
}));

// Add Internal Team Note (Private to operators, never dispatched to customers)
app.post('/api/inquiries/:id/notes', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Operator permission is required to post notes.')) {
    return;
  }

  const parsed = noteSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid note content', issues: parsed.error.flatten() });
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }

  const mentionedUsers = extractMentionedUsers(parsed.data.text, store.users || [], user.name);
  const note = {
    id: crypto.randomUUID(),
    author: user.name,
    role: user.role,
    text: parsed.data.text,
    ...(mentionedUsers.length > 0 ? { mentions: mentionedUsers.map((m) => m.name) } : {}),
    at: new Date().toISOString(),
  };

  inquiry.notes = [note, ...(inquiry.notes || [])];
  inquiry.updatedAt = note.at;

  for (const targetUser of mentionedUsers) {
    pushNotification(store, {
      type: 'note_mention',
      severity: 'warning',
      title: `@${user.name.split(' ')[0]} mentioned you on #${inquiry.id.slice(0, 8)}`,
      body: `"${inquiry.subject}": ${parsed.data.text.slice(0, 100)}`,
      inquiryId: inquiry.id,
      assignee: targetUser.name,
      actor: user.name,
    });
  }

  logAudit(store, 'internal_note_added', inquiry.id, {
    noteId: note.id,
    mentions: note.mentions || [],
    actor: user.name,
    role: user.role,
  });

  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.status(201).json(inquiry);
}));

// Ticket Resolution Verification Checklists
app.post('/api/inquiries/:id/checklist', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Operator permission is required to manage checklists.')) {
    return;
  }

  const parsed = checklistItemSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid checklist item' });
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }

  if (!Array.isArray(inquiry.checklist)) inquiry.checklist = [];
  if (inquiry.checklist.length >= 20) {
    return res.status(400).json({ error: 'Maximum of 20 checklist items per ticket reached.' });
  }

  const now = new Date().toISOString();
  const entry = {
    id: crypto.randomUUID(),
    text: parsed.data.text,
    done: false,
    updatedBy: user.name,
    at: now,
  };
  inquiry.checklist.push(entry);
  inquiry.updatedAt = now;

  logAudit(store, 'checklist_item_added', inquiry.id, {
    itemId: entry.id,
    text: entry.text,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.status(201).json(inquiry);
}));

app.patch('/api/inquiries/:id/checklist/:itemId', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Operator permission is required to update checklists.')) {
    return;
  }

  const parsed = checklistPatchSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid checklist update' });
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }

  const target = (inquiry.checklist || []).find((c) => c.id === req.params.itemId);
  if (!target) return res.status(404).json({ error: 'Checklist item not found' });

  const now = new Date().toISOString();
  if (parsed.data.done !== undefined) target.done = parsed.data.done;
  if (parsed.data.text !== undefined) target.text = parsed.data.text;
  target.updatedBy = user.name;
  target.at = now;
  inquiry.updatedAt = now;

  logAudit(store, 'checklist_item_updated', inquiry.id, {
    itemId: target.id,
    text: target.text,
    done: target.done,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.json(inquiry);
}));

app.delete('/api/inquiries/:id/checklist/:itemId', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Operator permission is required to delete checklist items.')) {
    return;
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }

  const exists = (inquiry.checklist || []).some((c) => c.id === req.params.itemId);
  if (!exists) return res.status(404).json({ error: 'Checklist item not found' });

  inquiry.checklist = (inquiry.checklist || []).filter((c) => c.id !== req.params.itemId);
  inquiry.updatedAt = new Date().toISOString();

  logAudit(store, 'checklist_item_removed', inquiry.id, {
    itemId: req.params.itemId,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.json(inquiry);
}));

// Archive or Restore Ticket
app.patch('/api/inquiries/:id/archive', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'archiveTickets', res, 'Archive permission is required to archive or restore tickets.')) {
    return;
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }

  const shouldArchive = req.body?.archived !== false;
  const now = new Date().toISOString();
  if (shouldArchive) {
    inquiry.archivedAt = now;
    delete inquiry.snooze;
  } else {
    delete inquiry.archivedAt;
  }
  inquiry.updatedAt = now;

  logAudit(store, shouldArchive ? 'ticket_archived' : 'ticket_restored', inquiry.id, {
    actor: user.name,
    role: user.role,
  });

  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.json(inquiry);
}));

// Merge a duplicate/related inquiry into a primary ticket
app.post('/api/inquiries/:id/merge', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Editing permission is required to merge tickets.')) {
    return;
  }

  const sourceId = typeof req.body?.sourceId === 'string' ? req.body.sourceId.trim() : '';
  if (!sourceId) {
    return res.status(400).json({ error: 'sourceId is required.' });
  }
  if (sourceId === req.params.id) {
    return res.status(400).json({ error: 'Cannot merge a ticket into itself.' });
  }

  const target = store.inquiries.find((item) => item.id === req.params.id);
  const source = store.inquiries.find((item) => item.id === sourceId);
  if (!target || !source) {
    return res.status(404).json({ error: 'Target or source inquiry not found.' });
  }
  if (!canAccessInquiry(user, target) || !canAccessInquiry(user, source)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }
  if (source.archivedAt) {
    return res.status(400).json({ error: 'Source ticket is already archived or merged.' });
  }

  const now = new Date().toISOString();
  const targetThread = ensureInquiryThread(target);
  const sourceThread = ensureInquiryThread(source);
  const existingThreadIds = new Set(targetThread.map((m) => m.id));
  sourceThread.forEach((msg, index) => {
    if (!existingThreadIds.has(msg.id)) {
      targetThread.push({
        ...msg,
        body: index === 0 ? `[Merged #${source.id.slice(0, 8)}: ${source.subject}]\n${msg.body}` : msg.body,
      });
    }
  });
  targetThread.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  target.thread = targetThread;

  const existingNotes = Array.isArray(target.notes) ? [...target.notes] : [];
  const existingNoteIds = new Set(existingNotes.map((n) => n.id));
  for (const note of source.notes || []) {
    if (!existingNoteIds.has(note.id)) existingNotes.push(note);
  }
  existingNotes.push({
    id: crypto.randomUUID(),
    author: user.name,
    role: user.role,
    text: `Merged duplicate ticket #${source.id.slice(0, 8)} ("${source.subject}").`,
    at: now,
  });
  target.notes = existingNotes;

  if (source.slaDeadline && (!target.slaDeadline || Date.parse(source.slaDeadline) < Date.parse(target.slaDeadline))) {
    target.slaDeadline = source.slaDeadline;
    if (typeof source.slaTargetHours === 'number') target.slaTargetHours = source.slaTargetHours;
  }
  if (target.status === 'sent' || target.status === 'rejected') {
    target.status = target.classification?.requiresApproval ? 'pending_approval' : 'draft_ready';
  }
  target.updatedAt = now;

  source.status = 'rejected';
  source.mergedIntoId = target.id;
  source.decisionReason = `Merged into #${target.id.slice(0, 8)} (${target.id})`;
  source.archivedAt = now;
  source.updatedAt = now;

  logAudit(store, 'ticket_merged', target.id, {
    sourceId: source.id,
    sourceRefId: source.id.slice(0, 8),
    sourceSubject: source.subject,
    actor: user.name,
    role: user.role,
  });
  await dispatchOutboundEventWebhooks(store, 'ticket.merged', {
    targetId: target.id,
    sourceId: source.id,
    subject: target.subject,
  });

  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.json({ target, source });
}));

function interpolateMacroText(text, inquiry) {
  const vars = {
    name: inquiry.name || 'Customer',
    email: inquiry.email || '',
    subject: inquiry.subject || '',
    category: inquiry.classification?.category || 'general',
    refid: inquiry.id.slice(0, 8),
  };
  return String(text || '').replace(/\{\{\s*(name|email|subject|category|refId)\s*\}\}/gi, (_m, k) => vars[k.toLowerCase()] ?? '');
}

function validateMacroPermissions(user, macro, targetInquiries, res) {
  if (macro.assignTo && denyIfMissingPerm(user, 'assignTickets', res, 'This macro requires ticket assignment permission.')) {
    return false;
  }
  if (macro.action === 'approve' && denyIfMissingPerm(user, 'approveDrafts', res, 'This macro requires approval permission.')) {
    return false;
  }
  if (
    (macro.action === 'send' || macro.action === 'send_and_archive') &&
    denyIfMissingPerm(user, 'dispatchEmails', res, 'This macro requires email dispatch permission.')
  ) {
    return false;
  }
  if (
    (macro.action === 'send' || macro.action === 'send_and_archive') &&
    targetInquiries.some((inq) => inq.status === 'pending_approval') &&
    denyIfMissingPerm(user, 'approveDrafts', res, 'Pending-approval tickets require approval permission to send via macro.')
  ) {
    return false;
  }
  if (
    (macro.action === 'archive' || macro.action === 'send_and_archive') &&
    denyIfMissingPerm(user, 'archiveTickets', res, 'This macro requires archive permission.')
  ) {
    return false;
  }
  return true;
}

async function applyMacroToInquiry(store, user, inquiry, macro, now) {
  if (macro.replyTemplate) {
    inquiry.draft = interpolateMacroText(macro.replyTemplate, inquiry);
    inquiry.isEdited = true;
  }
  if (macro.assignTo) {
    const prevAssignee = inquiry.assignee;
    inquiry.assignee = macro.assignTo;
    if (macro.assignTo !== prevAssignee && macro.assignTo !== user.name) {
      pushNotification(store, {
        type: 'ticket_assigned',
        severity: 'info',
        title: `Ticket assigned: ${inquiry.subject}`,
        body: `#${inquiry.id.slice(0, 8)} assigned to ${macro.assignTo} via macro "${macro.name}"`,
        inquiryId: inquiry.id,
        assignee: macro.assignTo,
        actor: user.name,
      });
    }
  }
  if (macro.addNote) {
    if (!Array.isArray(inquiry.notes)) inquiry.notes = [];
    inquiry.notes.push({
      id: crypto.randomUUID(),
      author: user.name,
      role: user.role,
      text: macro.addNote,
      at: now,
    });
  }

  if (macro.action === 'approve' && ['pending_approval', 'draft_ready', 'rejected'].includes(inquiry.status)) {
    inquiry.status = 'approved';
  } else if (macro.action === 'send' || macro.action === 'send_and_archive') {
    await dispatchInquiry(inquiry, now, store, user.name);
    if (macro.action === 'send_and_archive') {
      inquiry.archivedAt = now;
    }
  } else if (macro.action === 'archive') {
    inquiry.archivedAt = now;
  }
  inquiry.updatedAt = now;
}

app.post('/api/inquiries/:id/run-macro', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Editing permission is required to execute macros.')) {
    return;
  }

  const macroId = typeof req.body?.macroId === 'string' ? req.body.macroId.trim() : '';
  if (!macroId) return res.status(400).json({ error: 'macroId is required.' });

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }

  const macro = (store.macros || []).find((m) => m.id === macroId);
  if (!macro) return res.status(404).json({ error: 'Macro not found' });

  if (!validateMacroPermissions(user, macro, [inquiry], res)) return;

  const now = new Date().toISOString();
  await applyMacroToInquiry(store, user, inquiry, macro, now);
  macro.hitCount = (macro.hitCount || 0) + 1;

  logAudit(store, 'macro_executed', inquiry.id, {
    macroId: macro.id,
    macroName: macro.name,
    action: macro.action,
    actor: user.name,
    role: user.role,
  });

  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  broadcastSync('settings_updated', { actor: user.name });
  res.json({ inquiry, macro });
}));

function ensureInquiryThread(inquiry) {
  if (Array.isArray(inquiry.thread) && inquiry.thread.length > 0) return inquiry.thread;
  const seed = [
    {
      id: crypto.randomUUID(),
      sender: 'customer',
      author: inquiry.name,
      body: inquiry.message,
      channel: inquiry.channel || 'web_form',
      at: inquiry.createdAt || new Date().toISOString(),
    },
  ];
  if (inquiry.sentAt && inquiry.draft) {
    seed.push({
      id: crypto.randomUUID(),
      sender: 'agent',
      author: inquiry.assignee || 'Customer Operations Team',
      body: inquiry.draft,
      ...(inquiry.delivery || {}),
      at: inquiry.sentAt,
    });
  }
  inquiry.thread = seed;
  return inquiry.thread;
}

async function appendCustomerReply(store, inquiry, replyMessage, source = 'ui', actorMeta = {}) {
  const now = new Date().toISOString();
  const thread = ensureInquiryThread(inquiry);
  thread.push({
    id: crypto.randomUUID(),
    sender: 'customer',
    author: inquiry.name,
    body: replyMessage,
    channel: inquiry.channel || 'web_form',
    at: now,
  });

  const aiResult = await analyzeAndDraft(inquiry.name, inquiry.subject, replyMessage, store.knowledge || []);
  const rules = store.rules || DEFAULT_RULES;
  const contact = (store.contacts || []).find((c) => c.id === inquiry.contactId);
  const isVip = contact?.tier === 'vip';
  const effectivePriority = isVip || aiResult.priority === 'high' ? 'high' : 'normal';
  const flaggedByCategory = rules.alwaysFlagCategories.includes(aiResult.category);
  const belowConfidence = (aiResult.confidence || 0) < rules.confidenceThreshold;
  const requiresApproval = Boolean(aiResult.requiresApproval || flaggedByCategory || belowConfidence || isVip);

  let nextStatus = 'draft_ready';
  if (requiresApproval) nextStatus = 'pending_approval';
  else if (rules.autoApproveLowRisk) nextStatus = 'approved';

  const slaTargetHours = effectivePriority === 'high' ? rules.slaHighPriorityHours : rules.slaNormalPriorityHours;
  inquiry.classification = {
    category: aiResult.category,
    priority: effectivePriority,
    requiresApproval,
    sentiment: aiResult.sentiment,
    confidence: aiResult.confidence,
    method: aiResult.method,
    ...(aiResult.matchedArticles?.length ? { matchedArticles: aiResult.matchedArticles } : {}),
  };
  inquiry.draft = aiResult.draft;
  inquiry.isEdited = false;
  inquiry.status = nextStatus;
  inquiry.slaTargetHours = slaTargetHours;
  inquiry.slaDeadline = new Date(Date.now() + slaTargetHours * 3600 * 1000).toISOString();
  delete inquiry.archivedAt;
  delete inquiry.snooze;
  inquiry.updatedAt = now;

  logAudit(store, 'customer_reply_received', inquiry.id, {
    turnCount: thread.length,
    status: nextStatus,
    priority: effectivePriority,
    source,
    ...actorMeta,
  });
  pushNotification(store, {
    type: 'customer_reply',
    severity: 'info',
    title: `Customer reply on #${inquiry.id.slice(0, 8)}`,
    body: `${inquiry.name}: ${replyMessage.slice(0, 90)}`,
    inquiryId: inquiry.id,
    assignee: inquiry.assignee || null,
    actor: inquiry.name,
  });

  const alerts = store.alerts || DEFAULT_ALERTS;
  if (alerts.notifyOnEscalation && inquiry.status === 'pending_approval') {
    await fireRuleAlert(store, 'escalation_required', inquiry);
  } else if (alerts.notifyOnHighPriority && inquiry.classification.priority === 'high') {
    await fireRuleAlert(store, 'high_priority_inquiry', inquiry);
  }

  return inquiry;
}

// Log / Simulate Customer Follow-Up Reply on Existing Thread
app.post('/api/inquiries/:id/reply', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'createInquiries', res, 'Permission to log follow-up customer replies is required.')) {
    return;
  }

  const parsed = replySchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid follow-up reply', issues: parsed.error.flatten() });
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }

  await appendCustomerReply(store, inquiry, parsed.data.message, 'ui', { actor: user.name, role: user.role });
  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.status(201).json(inquiry);
}));

// Human Decisions (Approve / Reject)
async function handleDecision(req, res, decision) {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'approveDrafts', res, 'Approval permission is required to approve or reject drafts.')) {
    return;
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);

  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }
  if (!['pending_approval', 'draft_ready'].includes(inquiry.status)) {
    return res.status(409).json({ error: 'Only draft-ready or pending inquiries can be reviewed' });
  }

  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
  if (decision === 'rejected' && !reason) {
    return res.status(400).json({ error: 'Rejection reason is required' });
  }

  inquiry.status = decision;
  inquiry.updatedAt = new Date().toISOString();
  if (reason) inquiry.decisionReason = reason;

  logAudit(store, `draft_${decision}`, inquiry.id, { reason, actor: user.name, role: user.role });
  if (decision === 'rejected') {
    pushNotification(store, {
      type: 'draft_rejected',
      severity: 'warning',
      title: `Draft rejected on #${inquiry.id.slice(0, 8)}`,
      body: `${user.name} rejected "${inquiry.subject}": ${reason}`,
      inquiryId: inquiry.id,
      assignee: inquiry.assignee || null,
      actor: user.name,
    });
  }
  if (decision === 'approved') {
    await dispatchOutboundEventWebhooks(store, 'inquiry.approved', {
      id: inquiry.id,
      refId: inquiry.id.slice(0, 8),
      subject: inquiry.subject,
      category: inquiry.classification?.category,
      actor: user.name,
    });
  }
  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.json(inquiry);
}

app.post('/api/approvals/:id/approve', wrap((req, res) => handleDecision(req, res, 'approved')));
app.post('/api/approvals/:id/reject', wrap((req, res) => handleDecision(req, res, 'rejected')));

// Reopen Approved/Sent Ticket or Resubmit Rejected Draft for Manager Review
app.post('/api/inquiries/:id/reopen', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'editDrafts', res, 'Draft editing permission is required to reopen or resubmit drafts.')) {
    return;
  }

  const parsed = reopenSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid reopen payload', issues: parsed.error.flatten() });
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);
  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }
  if (inquiry.archivedAt) {
    return res.status(400).json({ error: 'Restore this archived ticket before reopening.' });
  }
  if (!['rejected', 'approved', 'sent'].includes(inquiry.status)) {
    return res.status(400).json({ error: 'Only rejected, approved, or sent tickets can be reopened.' });
  }

  const previousStatus = inquiry.status;
  const previousDecisionReason = inquiry.decisionReason || '';
  const now = new Date().toISOString();

  inquiry.status = 'pending_approval';
  delete inquiry.decisionReason;
  inquiry.updatedAt = now;

  logAudit(store, 'ticket_reopened', inquiry.id, {
    fromStatus: previousStatus,
    toStatus: inquiry.status,
    ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
    ...(previousDecisionReason ? { previousDecisionReason } : {}),
    actor: user.name,
    role: user.role,
  });

  if (previousStatus === 'rejected') {
    pushNotification(store, {
      type: 'draft_resubmitted',
      severity: 'info',
      title: `Revised draft resubmitted on #${inquiry.id.slice(0, 8)}`,
      body: `${user.name} resubmitted "${inquiry.subject}" for approval review.`,
      inquiryId: inquiry.id,
      assignee: inquiry.assignee || null,
      actor: user.name,
    });
  }

  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.json(inquiry);
}));

async function dispatchInquiry(inquiry, now = new Date().toISOString(), store = null, actorName = 'Customer Operations Team') {
  if (store?.rules?.enforcePiiGuard !== false) {
    const piiFindings = scanSensitiveContent(inquiry.draft);
    if (piiFindings.length > 0) {
      const guardErr = new Error(
        `Pre-send compliance guard blocked delivery (${piiFindings.map((f) => f.label).join(', ')}). Redact sensitive data first.`,
      );
      guardErr.status = 422;
      guardErr.code = 'SENSITIVE_DATA_DETECTED';
      guardErr.findings = piiFindings;
      throw guardErr;
    }
  }
  const thread = ensureInquiryThread(inquiry);
  const delivery = await sendCustomerEmail(inquiry);
  inquiry.draft = delivery.renderedBody;
  inquiry.delivery = { provider: delivery.provider, messageId: delivery.messageId };
  inquiry.status = 'sent';
  inquiry.sentAt = now;
  delete inquiry.snooze;
  inquiry.updatedAt = now;
  thread.push({
    id: crypto.randomUUID(),
    sender: 'agent',
    author: actorName,
    body: delivery.renderedBody,
    provider: delivery.provider,
    messageId: delivery.messageId,
    at: now,
  });
  if (store && (store.alerts || DEFAULT_ALERTS).notifyOnDispatch) {
    await fireRuleAlert(store, 'response_dispatched', inquiry);
  }
  if (store) {
    await dispatchOutboundEventWebhooks(store, 'inquiry.sent', {
      id: inquiry.id,
      refId: inquiry.id.slice(0, 8),
      email: inquiry.email,
      subject: inquiry.subject,
      provider: delivery.provider,
      messageId: delivery.messageId,
    });
  }
  return delivery;
}

// Send Approved Draft to Customer
app.post('/api/inquiries/:id/send', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'dispatchEmails', res, 'Dispatch permission is required to send responses to customers.')) {
    return;
  }

  const inquiry = store.inquiries.find((item) => item.id === req.params.id);

  if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
  if (!canAccessInquiry(user, inquiry)) {
    return res.status(403).json({ error: 'You only have access to tickets assigned to you.' });
  }
  if (inquiry.status !== 'approved') {
    return res.status(400).json({ error: 'Only approved drafts can be delivered to customer' });
  }

  const delivery = await dispatchInquiry(inquiry, new Date().toISOString(), store, user.name);

  logAudit(store, 'response_sent', inquiry.id, {
    recipient: inquiry.email,
    provider: delivery.provider,
    messageId: delivery.messageId,
    actor: user.name,
    role: user.role,
  });

  await writeStore(store);
  broadcastSync('inquiries_updated', { actor: user.name });
  res.json(inquiry);
}));

// Bulk Batch Actions (Approve or Send multiple inquiries atomically)
app.post('/api/inquiries/bulk', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;

  const parsed = bulkSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid bulk request', issues: parsed.error.flatten() });
  }

  const {
    ids,
    action,
    assignee = '',
    macroId = '',
    tag = '',
    snoozeMinutes = 60,
    snoozeReason = '',
    category,
    priority,
  } = parsed.data;
  const bulkPermMap = {
    approve: 'approveDrafts',
    send: 'dispatchEmails',
    assign: 'assignTickets',
    archive: 'archiveTickets',
    restore: 'archiveTickets',
    macro: 'editDrafts',
    tag: 'editDrafts',
    snooze: 'editDrafts',
    unsnooze: 'editDrafts',
    triage: 'editDrafts',
  };
  if (denyIfMissingPerm(user, bulkPermMap[action], res, `Missing permission (${bulkPermMap[action]}) for bulk ${action}.`)) {
    return;
  }

  const targetIds = new Set(ids);
  const accessibleTargets = store.inquiries.filter((inq) => targetIds.has(inq.id) && canAccessInquiry(user, inq));
  let selectedMacro = null;
  let normalizedBulkTag = '';
  if (action === 'macro') {
    if (!macroId) return res.status(400).json({ error: 'macroId is required for bulk macro execution.' });
    selectedMacro = (store.macros || []).find((m) => m.id === macroId);
    if (!selectedMacro) return res.status(404).json({ error: 'Macro not found' });
    if (!validateMacroPermissions(user, selectedMacro, accessibleTargets, res)) return;
  } else if (action === 'tag') {
    normalizedBulkTag = normalizeTagSlug(tag);
    if (normalizedBulkTag.length < 2) {
      return res.status(400).json({ error: 'Valid tag (min 2 characters) is required for bulk tagging.' });
    }
  } else if (action === 'triage' && !category && !priority) {
    return res.status(400).json({ error: 'Provide category or priority for bulk triage.' });
  }

  const now = new Date().toISOString();
  const updatedIds = [];

  for (const inquiry of accessibleTargets) {
    if (action === 'approve' && ['pending_approval', 'draft_ready'].includes(inquiry.status)) {
      inquiry.status = 'approved';
      inquiry.updatedAt = now;
      updatedIds.push(inquiry.id);
    } else if (action === 'send' && inquiry.status === 'approved') {
      try {
        await dispatchInquiry(inquiry, now, store, user.name);
        updatedIds.push(inquiry.id);
      } catch (err) {
        if (err?.code !== 'SENSITIVE_DATA_DETECTED') throw err;
      }
    } else if (action === 'assign') {
      if (assignee) {
        inquiry.assignee = assignee;
      } else {
        delete inquiry.assignee;
      }
      inquiry.updatedAt = now;
      updatedIds.push(inquiry.id);
    } else if (action === 'archive' && !inquiry.archivedAt) {
      inquiry.archivedAt = now;
      delete inquiry.snooze;
      inquiry.updatedAt = now;
      updatedIds.push(inquiry.id);
    } else if (action === 'restore' && inquiry.archivedAt) {
      delete inquiry.archivedAt;
      inquiry.updatedAt = now;
      updatedIds.push(inquiry.id);
    } else if (action === 'macro' && selectedMacro) {
      await applyMacroToInquiry(store, user, inquiry, selectedMacro, now);
      updatedIds.push(inquiry.id);
    } else if (action === 'tag' && normalizedBulkTag) {
      const prevTags = Array.isArray(inquiry.tags) ? inquiry.tags : [];
      if (!prevTags.includes(normalizedBulkTag) && prevTags.length < 10) {
        inquiry.tags = [...prevTags, normalizedBulkTag];
        inquiry.updatedAt = now;
        updatedIds.push(inquiry.id);
      }
    } else if (action === 'snooze' && !inquiry.archivedAt) {
      inquiry.snooze = {
        until: new Date(Date.now() + snoozeMinutes * 60000).toISOString(),
        reason: snoozeReason,
        snoozedBy: user.name,
        snoozedAt: now,
      };
      inquiry.updatedAt = now;
      updatedIds.push(inquiry.id);
    } else if (action === 'unsnooze' && inquiry.snooze) {
      delete inquiry.snooze;
      inquiry.updatedAt = now;
      updatedIds.push(inquiry.id);
    } else if (action === 'triage' && !inquiry.archivedAt && inquiry.status !== 'sent') {
      applyTriageUpdate(store, inquiry, { category, priority }, now);
      updatedIds.push(inquiry.id);
    }
  }

  if (updatedIds.length > 0) {
    if (selectedMacro) {
      selectedMacro.hitCount = (selectedMacro.hitCount || 0) + updatedIds.length;
    }
    const auditMap = {
      approve: 'bulk_approved',
      send: 'bulk_sent',
      assign: 'bulk_assigned',
      archive: 'bulk_archived',
      restore: 'bulk_restored',
      macro: 'bulk_macro_executed',
      tag: 'bulk_tagged',
      snooze: 'bulk_snoozed',
      unsnooze: 'bulk_unsnoozed',
      triage: 'bulk_triaged',
    };
    logAudit(store, auditMap[action], 'bulk-batch', {
      count: updatedIds.length,
      ids: updatedIds,
      ...(action === 'assign' ? { assignee: assignee || 'unassigned' } : {}),
      ...(selectedMacro ? { macroId: selectedMacro.id, macroName: selectedMacro.name } : {}),
      ...(normalizedBulkTag ? { tag: normalizedBulkTag } : {}),
      ...(action === 'snooze' ? { snoozeMinutes } : {}),
      ...(action === 'triage' ? { category, priority } : {}),
      actor: user.name,
      role: user.role,
    });
    await writeStore(store);
    broadcastSync('inquiries_updated', { actor: user.name });
    if (selectedMacro) broadcastSync('settings_updated', { actor: user.name });
  }

  res.json({
    action,
    processedCount: updatedIds.length,
    skippedCount: ids.length - updatedIds.length,
    updatedIds,
  });
}));

// Least-Loaded Auto-Rebalance for Unassigned Open Inquiries
app.post('/api/inquiries/rebalance', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;

  if (denyIfMissingPerm(user, 'assignTickets', res, 'Ticket assignment permission is required.')) return;
  if (denyIfMissingPerm(user, 'viewAllTickets', res, 'Rebalancing unassigned tickets requires workspace-wide ticket access.')) {
    return;
  }

  let operators = (store.users || []).filter((u) => u.active && (u.role === 'employee' || u.role === 'manager'));
  if (operators.length === 0) {
    operators = (store.users || []).filter((u) => u.active && u.role !== 'auditor');
  }
  if (operators.length === 0) {
    return res.status(400).json({ error: 'No active support operators available for assignment.' });
  }

  const openLoads = new Map();
  for (const op of operators) openLoads.set(op.name, 0);
  for (const item of store.inquiries) {
    if (item.archivedAt || item.status === 'sent' || item.status === 'rejected') continue;
    if (item.assignee && openLoads.has(item.assignee)) {
      openLoads.set(item.assignee, openLoads.get(item.assignee) + 1);
    }
  }

  const unassignedOpen = store.inquiries.filter(
    (item) => !item.archivedAt && !item.assignee && item.status !== 'sent' && item.status !== 'rejected'
  );
  const now = new Date().toISOString();
  const assignments = [];

  for (const inquiry of unassignedOpen) {
    let bestOp = operators[0];
    let minLoad = openLoads.get(bestOp.name) ?? 0;
    for (const op of operators.slice(1)) {
      const load = openLoads.get(op.name) ?? 0;
      if (load < minLoad) {
        bestOp = op;
        minLoad = load;
      }
    }
    inquiry.assignee = bestOp.name;
    inquiry.updatedAt = now;
    openLoads.set(bestOp.name, minLoad + 1);
    assignments.push({ id: inquiry.id, assignee: bestOp.name });
  }

  if (assignments.length > 0) {
    logAudit(store, 'bulk_rebalanced', 'workload-balancer', {
      count: assignments.length,
      assignments,
      actor: user.name,
      role: user.role,
    });
    await writeStore(store);
    broadcastSync('inquiries_updated', { actor: user.name });
  }

  res.json({
    assignedCount: assignments.length,
    assignments,
  });
}));

// Webhook Config & Live Payload Debugger
function maskToken(token) {
  if (!token || token.length < 10) return '••••••••';
  return `${token.slice(0, 8)}••••••••${token.slice(-4)}`;
}

function isValidWebhookToken(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

app.get('/api/webhooks', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (!hasPermission(user, 'manageWebhooks') && !hasPermission(user, 'viewAudit')) {
    return res.status(403).json({ error: 'Webhook or audit view permission is required.' });
  }
  const canManage = hasPermission(user, 'manageWebhooks');
  res.json({
    endpoint: '/api/webhooks/incoming',
    token: canManage ? store.webhookSecret : maskToken(store.webhookSecret),
    isMasked: !canManage,
    recentLogs: store.webhookLogs,
  });
}));

app.post('/api/webhooks/rotate', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'manageWebhooks', res, 'Webhook management permission is required to rotate webhook tokens.')) {
    return;
  }
  store.webhookSecret = `fp_wh_${crypto.randomBytes(12).toString('hex')}`;
  logAudit(store, 'webhook_token_rotated', 'webhook-config', { actor: user.name, role: user.role });
  await writeStore(store);
  broadcastSync('webhooks_updated', { actor: user.name });
  res.json({ token: store.webhookSecret });
}));

function maskOutboundSubscription(sub) {
  return {
    id: sub.id,
    name: sub.name,
    url: sub.url,
    events: sub.events || [],
    enabled: Boolean(sub.enabled),
    hasSigningSecret: Boolean(sub.signingSecret),
    signingSecretPreview: sub.signingSecret ? maskToken(sub.signingSecret) : '',
    createdAt: sub.createdAt,
  };
}

app.get('/api/outbound-webhooks', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (!hasPermission(user, 'manageWebhooks') && !hasPermission(user, 'viewAudit')) {
    return res.status(403).json({ error: 'Webhook or audit view permission is required.' });
  }
  res.json({
    availableEvents: OUTBOUND_WEBHOOK_EVENTS,
    subscriptions: (store.outboundWebhooks || []).map(maskOutboundSubscription),
    recentDeliveries: store.outboundWebhookLogs || [],
  });
}));

app.post('/api/outbound-webhooks', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'manageWebhooks', res, 'Webhook management permission is required.')) return;

  const parsed = outboundWebhookSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid webhook subscription', issues: parsed.error.flatten() });
  }

  const secret = parsed.data.signingSecret || `whsec_${crypto.randomBytes(16).toString('hex')}`;
  const sub = {
    id: `owh-${crypto.randomUUID().slice(0, 8)}`,
    name: parsed.data.name,
    url: parsed.data.url,
    events: parsed.data.events,
    signingSecret: secret,
    enabled: true,
    createdAt: new Date().toISOString(),
  };
  store.outboundWebhooks = [sub, ...(store.outboundWebhooks || [])].slice(0, 30);
  logAudit(store, 'outbound_webhook_created', sub.id, {
    name: sub.name,
    url: sub.url,
    events: sub.events,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('webhooks_updated', { actor: user.name });
  res.status(201).json({
    created: { ...maskOutboundSubscription(sub), signingSecret: secret },
    subscriptions: store.outboundWebhooks.map(maskOutboundSubscription),
  });
}));

app.patch('/api/outbound-webhooks/:id', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'manageWebhooks', res, 'Webhook management permission is required.')) return;

  const sub = (store.outboundWebhooks || []).find((s) => s.id === req.params.id);
  if (!sub) return res.status(404).json({ error: 'Webhook subscription not found' });

  const updateSchema = outboundWebhookSchema
    .omit({ signingSecret: true })
    .extend({ enabled: z.boolean() })
    .partial();
  const parsed = updateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid webhook update', issues: parsed.error.flatten() });
  }
  const d = parsed.data;
  if (d.name !== undefined) sub.name = d.name;
  if (d.url !== undefined) sub.url = d.url;
  if (d.events !== undefined) sub.events = d.events;
  if (d.enabled !== undefined) sub.enabled = d.enabled;

  logAudit(store, 'outbound_webhook_updated', sub.id, {
    name: sub.name,
    url: sub.url,
    events: sub.events,
    enabled: sub.enabled,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('webhooks_updated', { actor: user.name });
  res.json((store.outboundWebhooks || []).map(maskOutboundSubscription));
}));

app.post('/api/outbound-webhooks/:id/rotate-secret', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'manageWebhooks', res, 'Webhook management permission is required.')) return;

  const sub = (store.outboundWebhooks || []).find((s) => s.id === req.params.id);
  if (!sub) return res.status(404).json({ error: 'Webhook subscription not found' });

  const newSecret = `whsec_${crypto.randomBytes(16).toString('hex')}`;
  sub.signingSecret = newSecret;

  logAudit(store, 'outbound_webhook_secret_rotated', sub.id, {
    name: sub.name,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('webhooks_updated', { actor: user.name });
  res.json({
    subscriptions: (store.outboundWebhooks || []).map(maskOutboundSubscription),
    signingSecret: newSecret,
  });
}));

app.post('/api/outbound-webhooks/deliveries/:logId/retry', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'manageWebhooks', res, 'Webhook management permission is required.')) return;

  const logEntry = (store.outboundWebhookLogs || []).find((d) => d.id === req.params.logId);
  if (!logEntry) return res.status(404).json({ error: 'Delivery log entry not found' });

  const sub = (store.outboundWebhooks || []).find((s) => s.id === logEntry.subscriptionId);
  if (!sub) return res.status(404).json({ error: 'Target webhook subscription no longer exists' });

  const deliveries = await dispatchOutboundEventWebhooks(
    store,
    logEntry.event,
    logEntry.payloadData || { retriedFromDeliveryId: logEntry.id },
    { targetId: sub.id, force: true },
  );
  const delivery = deliveries[0];
  logAudit(store, 'outbound_webhook_retried', sub.id, {
    originalDeliveryId: logEntry.id,
    retryDeliveryId: delivery?.id,
    event: logEntry.event,
    ok: Boolean(delivery?.ok),
    status: delivery?.status || 0,
    actor: user.name,
    role: user.role,
  });
  await writeStore(store);
  broadcastSync('webhooks_updated', { actor: user.name });
  res.json({ delivery, recentDeliveries: store.outboundWebhookLogs || [] });
}));

app.delete('/api/outbound-webhooks/:id', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'manageWebhooks', res, 'Webhook management permission is required.')) return;

  const exists = (store.outboundWebhooks || []).some((s) => s.id === req.params.id);
  if (!exists) return res.status(404).json({ error: 'Webhook subscription not found' });

  store.outboundWebhooks = (store.outboundWebhooks || []).filter((s) => s.id !== req.params.id);
  logAudit(store, 'outbound_webhook_deleted', req.params.id, { actor: user.name, role: user.role });
  await writeStore(store);
  broadcastSync('webhooks_updated', { actor: user.name });
  res.json((store.outboundWebhooks || []).map(maskOutboundSubscription));
}));

app.post('/api/outbound-webhooks/:id/test', wrap(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { store, user } = auth;
  if (denyIfMissingPerm(user, 'manageWebhooks', res, 'Webhook management permission is required.')) return;

  const sub = (store.outboundWebhooks || []).find((s) => s.id === req.params.id);
  if (!sub) return res.status(404).json({ error: 'Webhook subscription not found' });

  const deliveries = await dispatchOutboundEventWebhooks(
    store,
    'webhook.test',
    { test: true, triggeredBy: user.name, message: 'FlowPilot outbound HMAC webhook verification ping' },
    { targetId: sub.id, force: true },
  );
  const delivery = deliveries[0];
  await writeStore(store);
  broadcastSync('webhooks_updated', { actor: user.name });
  res.json({ delivery, recentDeliveries: store.outboundWebhookLogs || [] });
}));

app.post('/api/webhooks/incoming', async (req, res, next) => {
  const startedAt = Date.now();
  try {
    const store = await readStore();
    const bearer = typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : '';
    const token = typeof req.headers['x-webhook-token'] === 'string' ? req.headers['x-webhook-token'].trim() : bearer;

    if (!isValidWebhookToken(token, store.webhookSecret)) {
      recordWebhookLog(store, {
        status: 401,
        outcome: 'unauthorized',
        channel: req.body?.channel || 'unknown',
        latencyMs: Date.now() - startedAt,
        payload: req.body || {},
        error: 'Invalid or missing x-webhook-token header',
      });
      await writeStore(store);
      return res.status(401).json({ error: 'Invalid or missing webhook token' });
    }

    const raw = req.body || {};
    const existingTarget =
      typeof raw.inquiryId === 'string' && raw.inquiryId.trim()
        ? store.inquiries.find((item) => item.id === raw.inquiryId.trim())
        : null;

    if (existingTarget) {
      const replyParsed = replySchema.safeParse({
        message: raw.message || raw.body || raw.text || '',
      });
      if (!replyParsed.success) {
        recordWebhookLog(store, {
          status: 400,
          outcome: 'validation_failed',
          channel: existingTarget.channel || 'webhook',
          latencyMs: Date.now() - startedAt,
          payload: raw,
          error: 'Follow-up webhook reply validation failed',
        });
        await writeStore(store);
        return res.status(400).json({ error: 'Webhook reply validation failed', issues: replyParsed.error.flatten() });
      }
      await appendCustomerReply(store, existingTarget, replyParsed.data.message, 'webhook');
      recordWebhookLog(store, {
        status: 201,
        outcome: 'threaded_reply',
        inquiryId: existingTarget.id,
        inquiryStatus: existingTarget.status,
        channel: existingTarget.channel || 'webhook',
        latencyMs: Date.now() - startedAt,
        payload: raw,
      });
      await writeStore(store);
      broadcastSync('inquiries_updated', { actor: 'webhook' });
      return res.status(201).json({
        ok: true,
        threaded: true,
        inquiryId: existingTarget.id,
        turnCount: existingTarget.thread.length,
        status: existingTarget.status,
        category: existingTarget.classification.category,
        slaTargetHours: existingTarget.slaTargetHours,
      });
    }

    const normalized = {
      name: raw.name || raw.senderName || 'External Webhook Contact',
      email: raw.email || raw.from || '',
      subject: raw.subject || raw.topic || 'Inbound Webhook Event',
      message: raw.message || raw.body || raw.text || '',
      channel: ['web_form', 'email', 'whatsapp', 'stripe_webhook'].includes(raw.channel) ? raw.channel : 'stripe_webhook',
    };

    const parsed = inquirySchema.safeParse(normalized);
    if (!parsed.success) {
      recordWebhookLog(store, {
        status: 400,
        outcome: 'validation_failed',
        channel: normalized.channel,
        latencyMs: Date.now() - startedAt,
        payload: raw,
        error: 'Payload failed inquiry validation',
      });
      await writeStore(store);
      return res.status(400).json({ error: 'Webhook payload validation failed', issues: parsed.error.flatten() });
    }

    const inquiry = await ingestInquiry(store, parsed.data, 'webhook');
    recordWebhookLog(store, {
      status: 201,
      outcome: 'ingested',
      inquiryId: inquiry.id,
      inquiryStatus: inquiry.status,
      channel: inquiry.channel,
      latencyMs: Date.now() - startedAt,
      payload: raw,
    });
    await writeStore(store);
    broadcastSync('inquiries_updated', { actor: 'webhook' });

    res.status(201).json({
      ok: true,
      inquiryId: inquiry.id,
      status: inquiry.status,
      category: inquiry.classification.category,
      slaTargetHours: inquiry.slaTargetHours,
    });
  } catch (err) {
    next(err);
  }
});

// Structured JSON 404 for unknown API endpoints
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API route not found' });
});

// Serve built frontend static bundle in production (Render single-service deploy)
const frontendDistDir = path.resolve(import.meta.dirname, '../../frontend/dist');
if (fs.existsSync(path.join(frontendDistDir, 'index.html'))) {
  app.use(express.static(frontendDistDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(frontendDistDir, 'index.html'));
  });
}

// Error handling
app.use((err, _req, res, _next) => {
  if (err?.type === 'entity.parse.failed' || err?.status === 400) {
    return res.status(400).json({ error: 'Invalid JSON request body' });
  }
  if (err?.status === 403) {
    return res.status(403).json({ error: err.message || 'Forbidden' });
  }
  if (err?.status === 422) {
    return res.status(422).json({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
      ...(err.findings ? { findings: err.findings } : {}),
    });
  }
  console.error('API Error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

initStore()
  .then(async () => {
    const initialStore = await readStore();
    scheduleAutoSlaMonitor(initialStore.rules || DEFAULT_RULES);
    const server = app.listen(port, () => {
      console.log(`FlowPilot API active at http://localhost:${port}`);
    });
    const shutdown = () => {
      if (slaMonitorTimer) clearInterval(slaMonitorTimer);
      server.close(() => process.exit(0));
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  })
  .catch((err) => {
    console.error('Failed to initialize storage:', err);
    process.exit(1);
  });
