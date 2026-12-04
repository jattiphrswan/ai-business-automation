import crypto from 'node:crypto';

export const ALL_PERMISSIONS = [
  'viewAllTickets',
  'createInquiries',
  'editDrafts',
  'approveDrafts',
  'dispatchEmails',
  'assignTickets',
  'archiveTickets',
  'viewContacts',
  'editContacts',
  'viewAnalytics',
  'viewAudit',
  'manageRules',
  'manageWebhooks',
  'exportCsv',
  'manageUsers',
];

export const ROLE_DEFAULT_PERMISSIONS = {
  admin: {
    viewAllTickets: true,
    createInquiries: true,
    editDrafts: true,
    approveDrafts: true,
    dispatchEmails: true,
    assignTickets: true,
    archiveTickets: true,
    viewContacts: true,
    editContacts: true,
    viewAnalytics: true,
    viewAudit: true,
    manageRules: true,
    manageWebhooks: true,
    exportCsv: true,
    manageUsers: true,
  },
  manager: {
    viewAllTickets: true,
    createInquiries: true,
    editDrafts: true,
    approveDrafts: true,
    dispatchEmails: true,
    assignTickets: true,
    archiveTickets: true,
    viewContacts: true,
    editContacts: true,
    viewAnalytics: true,
    viewAudit: true,
    manageRules: true,
    manageWebhooks: true,
    exportCsv: true,
    manageUsers: false,
  },
  employee: {
    viewAllTickets: false,
    createInquiries: true,
    editDrafts: true,
    approveDrafts: false,
    dispatchEmails: false,
    assignTickets: false,
    archiveTickets: false,
    viewContacts: false,
    editContacts: false,
    viewAnalytics: false,
    viewAudit: false,
    manageRules: false,
    manageWebhooks: false,
    exportCsv: false,
    manageUsers: false,
  },
  auditor: {
    viewAllTickets: true,
    createInquiries: false,
    editDrafts: false,
    approveDrafts: false,
    dispatchEmails: false,
    assignTickets: false,
    archiveTickets: false,
    viewContacts: true,
    editContacts: false,
    viewAnalytics: true,
    viewAudit: true,
    manageRules: false,
    manageWebhooks: false,
    exportCsv: true,
    manageUsers: false,
  },
};

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, storedHash) {
  const [salt, expectedHex] = String(storedHash || '').split(':');
  if (!salt || !expectedHex) return false;
  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  return actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function sanitizeUser(user) {
  if (!user) return null;
  const { passwordHash: _ignored, ...safe } = user;
  return {
    ...safe,
    permissions: {
      ...(ROLE_DEFAULT_PERMISSIONS[user.role] || ROLE_DEFAULT_PERMISSIONS.employee),
      ...(user.permissions || {}),
    },
  };
}

export function hasPermission(user, perm) {
  if (!user || !user.active) return false;
  if (user.role === 'admin') return true;
  return Boolean(user.permissions?.[perm]);
}

export function canAccessInquiry(user, inquiry) {
  if (!user || !user.active) return false;
  if (hasPermission(user, 'viewAllTickets')) return true;
  return inquiry.assignee === user.name;
}

export function getSessionTtlMs() {
  const overrideMs = Number(process.env.SESSION_TTL_MS);
  if (Number.isFinite(overrideMs) && overrideMs > 0) return overrideMs;
  const hours = Number(process.env.SESSION_TTL_HOURS || 24);
  return (Number.isFinite(hours) && hours > 0 ? hours : 24) * 3600 * 1000;
}

export function isSessionExpired(session, nowMs = Date.now()) {
  if (!session) return true;
  if (!session.expiresAt) return false;
  const expiresMs = Date.parse(session.expiresAt);
  return Number.isFinite(expiresMs) && expiresMs <= nowMs;
}

export function createSessionRecord(userId) {
  const nowMs = Date.now();
  return {
    token: `fp_sess_${crypto.randomBytes(24).toString('hex')}`,
    userId,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + getSessionTtlMs()).toISOString(),
  };
}

export function createDefaultUsers() {
  const now = new Date().toISOString();
  return [
    {
      id: 'usr-admin-1',
      name: 'Lead Admin',
      email: 'admin@flowpilot.ai',
      role: 'admin',
      active: true,
      passwordHash: hashPassword('Admin@123'),
      permissions: { ...ROLE_DEFAULT_PERMISSIONS.admin },
      createdAt: now,
    },
    {
      id: 'usr-manager-1',
      name: 'Operations Manager',
      email: 'manager@flowpilot.ai',
      role: 'manager',
      active: true,
      passwordHash: hashPassword('Manager@123'),
      permissions: { ...ROLE_DEFAULT_PERMISSIONS.manager },
      createdAt: now,
    },
    {
      id: 'usr-emp-sarah',
      name: 'Sarah Chen (Billing)',
      email: 'sarah@flowpilot.ai',
      role: 'employee',
      active: true,
      passwordHash: hashPassword('Staff@123'),
      permissions: { ...ROLE_DEFAULT_PERMISSIONS.employee },
      createdAt: now,
    },
    {
      id: 'usr-emp-marcus',
      name: 'Marcus Vance (Tech Ops)',
      email: 'marcus@flowpilot.ai',
      role: 'employee',
      active: true,
      passwordHash: hashPassword('Staff@123'),
      permissions: { ...ROLE_DEFAULT_PERMISSIONS.employee },
      createdAt: now,
    },
    {
      id: 'usr-emp-priya',
      name: 'Priya Patel (Support)',
      email: 'priya@flowpilot.ai',
      role: 'employee',
      active: true,
      passwordHash: hashPassword('Staff@123'),
      permissions: { ...ROLE_DEFAULT_PERMISSIONS.employee },
      createdAt: now,
    },
    {
      id: 'usr-auditor-1',
      name: 'Compliance Auditor',
      email: 'auditor@flowpilot.ai',
      role: 'auditor',
      active: true,
      passwordHash: hashPassword('Audit@123'),
      permissions: { ...ROLE_DEFAULT_PERMISSIONS.auditor },
      createdAt: now,
    },
  ];
}
