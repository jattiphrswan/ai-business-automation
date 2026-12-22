import React, { useEffect, useState, useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Inbox,
  CheckCircle2,
  Clock,
  Users,
  Sparkles,
  Send,
  RefreshCw,
  Check,
  X,
  AlertTriangle,
  Menu,
  ChevronDown,
  ChevronUp,
  Edit3,
  Save,
  RotateCcw,
  ShieldCheck,
  FileText,
  MailCheck,
  Search,
  Download,
  BookOpen,
  Mail,
  BarChart3,
  TrendingUp,
  Percent,
  Activity,
  AlertOctagon,
  MessageSquare,
  Zap,
  Globe,
  Radio,
  UserCheck,
  Lock,
  SlidersHorizontal,
  Timer,
  Terminal,
  Copy,
  KeyRound,
  Play,
  Wand2,
  BellRing,
  StickyNote,
  UserPlus,
  Archive,
  ArchiveRestore,
  Trash2,
  Crown,
  LogOut,
  LogIn,
  Shield,
  Eye,
  EyeOff,
  Star,
  Bell,
} from 'lucide-react';
import './styles/app.css';
import {
  hasPermissionForUser,
  interpolateTemplateVars,
  computeSlaBadge,
  filterInquiriesList,
  computeAnalyticsSummary,
  computeAgentLeaderboard,
  findRelatedOpenTickets,
  applyQuickViewPreset,
  buildCommandPaletteResults,
  scanSensitiveContent,
  collectUniqueTags,
  buildOperationsDigestMarkdown,
  isTicketSnoozed,
  formatSnoozeCountdown,
  formatAuditEventSummary,
  filterPublicHelpArticles,
  computeChecklistProgress,
  filterAuditLogsList,
  computeContactHealthSummary,
  buildTicketBriefingMarkdown,
} from './utils/flowpilot.ts';
import type { QuickViewKey, CommandPaletteItem, OperationsDigestSnapshot, SavedInboxView, PublicHelpArticle, AuditGroupKey } from './utils/flowpilot.ts';

const API = import.meta.env.VITE_API_URL ?? (import.meta.env.DEV ? 'http://localhost:4000' : '');
const PUBLIC_API_URL = API || (typeof window !== 'undefined' ? window.location.origin : '');
const TOKEN_STORAGE_KEY = 'flowpilot_auth_token';

type ChannelType = 'web_form' | 'email' | 'whatsapp' | 'stripe_webhook';
type UserRole = 'admin' | 'manager' | 'employee' | 'auditor';
type DraftTone = 'professional' | 'empathetic' | 'concise';
type PermissionKey =
  | 'viewAllTickets'
  | 'createInquiries'
  | 'editDrafts'
  | 'approveDrafts'
  | 'dispatchEmails'
  | 'assignTickets'
  | 'archiveTickets'
  | 'viewContacts'
  | 'editContacts'
  | 'viewAnalytics'
  | 'viewAudit'
  | 'manageRules'
  | 'manageWebhooks'
  | 'exportCsv'
  | 'manageUsers';

interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  title: string;
  active: boolean;
  permissions: Record<PermissionKey, boolean>;
  activeSessions?: number;
  openTicketCount?: number;
  createdAt?: string;
  lastLoginAt?: string;
}

interface TeamMember {
  id: string;
  name: string;
  title?: string;
  role: UserRole;
  mentionHandle?: string;
}

const PERMISSION_META: { key: PermissionKey; label: string; hint: string }[] = [
  { key: 'viewAllTickets', label: 'View All Company Data', hint: 'See unassigned & other employees’ tickets' },
  { key: 'createInquiries', label: 'Create Inquiries', hint: 'Submit & simulate new tickets' },
  { key: 'editDrafts', label: 'Edit Drafts & Notes', hint: 'Rewrite drafts & add internal notes' },
  { key: 'approveDrafts', label: 'Approve / Reject', hint: 'Sign off AI drafts for delivery' },
  { key: 'dispatchEmails', label: 'Dispatch Emails', hint: 'Send approved responses to customers' },
  { key: 'assignTickets', label: 'Assign Tickets', hint: 'Change ticket ownership' },
  { key: 'archiveTickets', label: 'Archive / Restore', hint: 'Move tickets to/from Archive' },
  { key: 'viewContacts', label: 'View CRM Directory', hint: 'Browse customer contact profiles' },
  { key: 'editContacts', label: 'Edit CRM Profiles', hint: 'Update VIP tiers & company notes' },
  { key: 'viewAnalytics', label: 'SLA Analytics', hint: 'View SLA breach & queue charts' },
  { key: 'viewAudit', label: 'Audit Trail', hint: 'Read compliance activity logs' },
  { key: 'manageRules', label: 'Business Rules & Alerts', hint: 'Modify SLA targets & Slack/Discord alerts' },
  { key: 'manageWebhooks', label: 'Webhooks & Keys', hint: 'View/rotate webhook secret tokens' },
  { key: 'exportCsv', label: 'Export CSV', hint: 'Download inquiry & audit CSV files' },
  { key: 'manageUsers', label: 'Admin User Access', hint: 'Create accounts & toggle permissions' },
];

interface KnowledgeArticle {
  id: string;
  title: string;
  category: string;
  keywords: string[];
  content: string;
}

interface AutomationPlaybook {
  id: string;
  name: string;
  enabled: boolean;
  matchField: 'text' | 'category' | 'channel' | 'email_domain';
  matchOperator: 'contains' | 'equals';
  matchValue: string;
  actions: {
    setPriority: '' | 'high' | 'normal';
    forceApproval: boolean;
    assignTo: string;
    upgradeContactTier: '' | 'enterprise' | 'vip';
    addNote: string;
  };
  hitCount?: number;
  lastTriggeredAt?: string | null;
}

interface Classification {
  category: string;
  priority: 'high' | 'normal';
  requiresApproval: boolean;
  confidence: number;
  method?: string;
  sentiment?: string;
  matchedArticles?: { id: string; title: string; category: string }[];
  matchedPlaybooks?: { id: string; name: string }[];
}

interface InternalNote {
  id: string;
  author: string;
  role: string;
  text: string;
  mentions?: string[];
  at: string;
}

interface ThreadMessage {
  id: string;
  sender: 'customer' | 'agent';
  author: string;
  body: string;
  channel?: string;
  provider?: string;
  messageId?: string;
  at: string;
}

interface Inquiry {
  id: string;
  name: string;
  email: string;
  subject: string;
  message: string;
  draft: string;
  channel?: ChannelType;
  status: 'draft_ready' | 'pending_approval' | 'approved' | 'rejected' | 'sent';
  classification: Classification;
  decisionReason?: string;
  isEdited?: boolean;
  assignee?: string;
  notes?: InternalNote[];
  thread?: ThreadMessage[];
  slaTargetHours?: number;
  slaDeadline?: string;
  csat?: {
    rating: number;
    comment?: string;
    ratedAt: string;
  };
  tags?: string[];
  snooze?: {
    until: string;
    reason?: string;
    snoozedBy?: string;
    snoozedAt?: string;
  } | null;
  checklist?: {
    id: string;
    text: string;
    done: boolean;
    updatedBy?: string;
    at: string;
  }[];
  archivedAt?: string;
  sentAt?: string;
  createdAt: string;
  updatedAt?: string;
}

const FALLBACK_TEAM_OPERATORS = [
  'System Admin',
  'Operations Manager',
  'Sarah Chen (Billing)',
  'Marcus Vance (Tech Ops)',
  'Priya Patel (Support)',
];

interface RulesConfig {
  confidenceThreshold: number;
  autoApproveLowRisk: boolean;
  slaHighPriorityHours: number;
  slaNormalPriorityHours: number;
  alwaysFlagCategories: string[];
  autoRouteByCategory: boolean;
  autoSlaMonitorEnabled: boolean;
  slaCheckIntervalMinutes: number;
  autoEscalateBreachedPriority?: boolean;
  enforcePiiGuard?: boolean;
  categoryRoutes: Record<string, string>;
}

interface WebhookLog {
  id: string;
  at: string;
  status: number;
  outcome: string;
  inquiryId?: string;
  inquiryStatus?: string;
  channel: string;
  latencyMs: number;
  payload: Record<string, unknown>;
  error?: string;
}

interface WebhookInfo {
  endpoint: string;
  token: string;
  isMasked: boolean;
  recentLogs: WebhookLog[];
}

interface AlertsConfig {
  enabled: boolean;
  provider: 'slack' | 'discord' | 'custom';
  webhookUrl: string;
  notifyOnHighPriority: boolean;
  notifyOnEscalation: boolean;
  notifyOnDispatch: boolean;
  autoDigestEnabled?: boolean;
  autoDigestIntervalHours?: number;
  autoDigestPeriodHours?: number;
  lastDigestDispatchedAt?: string | null;
  isMasked?: boolean;
}

const DEFAULT_ALERTS: AlertsConfig = {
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

const DEFAULT_RULES: RulesConfig = {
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

const ALL_CATEGORIES = ['billing', 'sales', 'support', 'account', 'general'];

type ContactTier = 'standard' | 'enterprise' | 'vip';

interface Contact {
  id: string;
  name: string;
  email: string;
  tier?: ContactTier;
  company?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

interface AuditLog {
  id: string;
  type: string;
  entityId: string;
  detail: Record<string, unknown>;
  at: string;
}

interface Metrics {
  total: number;
  pending: number;
  approved: number;
  sent: number;
  archived?: number;
  contacts: number;
}

const initialForm = { name: '', email: '', subject: '', message: '', channel: 'web_form' as ChannelType };

// Preset Inbound Channel Simulations
const SIMULATED_EVENTS = [
  {
    channel: 'email' as ChannelType,
    name: 'Sarah Connor',
    email: 'sarah.connor@cyberdyne.ai',
    subject: 'Enterprise SLA & Multi-Region failover quote',
    message: 'Hello, our engineering leadership is evaluating FlowPilot for 500+ agents. Could you provide enterprise pricing and your SLA agreement for multi-region active-active deployments?',
    badge: '📧 Gmail Inbound Sync',
  },
  {
    channel: 'whatsapp' as ChannelType,
    name: 'Carlos Mendez',
    email: 'carlos.m@whatsapp-user.com',
    subject: 'WhatsApp Chat: Locked out after 2FA reset',
    message: 'Hey support! I reset my phone and now I am completely locked out of my corporate workspace. Can someone help reset my authenticator app please?',
    badge: '💬 WhatsApp Chat',
  },
  {
    channel: 'stripe_webhook' as ChannelType,
    name: 'Stripe Dispute System',
    email: 'disputes@stripe.com',
    subject: 'CRITICAL: Chargeback dispute filed for Invoice #INV-8821 ($499.00)',
    message: 'Customer has initiated a formal chargeback with their issuing bank claiming fraudulent transaction for charge ch_3M5q8899. Immediate response and evidence submission required within 48 hours.',
    badge: '⚡ Stripe Chargeback',
  },
];

interface ResponseTemplate {
  id: string;
  name: string;
  category?: string;
  text: string;
}

interface SlaBreachItem {
  id: string;
  name: string;
  email: string;
  subject: string;
  category: string;
  priority: string;
  status: string;
  assignee: string;
  overdueHours: number;
}

interface SlaSnapshot {
  breachedCount: number;
  atRiskCount: number;
  breachedInquiries: SlaBreachItem[];
  checkedAt?: string;
  monitor?: {
    enabled: boolean;
    intervalMinutes: number;
    lastRunAt: string | null;
    lastBreachedCount: number;
    lastAlertedCount: number;
  };
}

const DEFAULT_TEMPLATES: ResponseTemplate[] = [
  {
    id: 'refund',
    name: '💳 Refund Approved',
    category: 'billing',
    text: 'We have processed your request and approved a full refund. The funds will reflect in your account within 3–5 business days.',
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
    text: 'Everything has now been resolved on our end. Please verify when convenient and feel free to reach out if you have any other questions!',
  },
];

function App() {
  const [inquiries, setInquiries] = useState<Inquiry[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [templates, setTemplates] = useState<ResponseTemplate[]>(DEFAULT_TEMPLATES);
  const [newTemplate, setNewTemplate] = useState({ name: '', category: 'general', text: '' });
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [templateDraft, setTemplateDraft] = useState({ name: '', category: 'general', text: '' });
  const [updatingTemplate, setUpdatingTemplate] = useState(false);
  const [knowledgeArticles, setKnowledgeArticles] = useState<KnowledgeArticle[]>([]);
  const [newKnowledge, setNewKnowledge] = useState({ title: '', category: 'general', keywordsText: '', content: '' });
  const [savingKnowledge, setSavingKnowledge] = useState(false);
  const [editingKnowledgeId, setEditingKnowledgeId] = useState<string | null>(null);
  const [knowledgeDraft, setKnowledgeDraft] = useState({ title: '', category: 'general', keywordsText: '', content: '' });
  const [updatingKnowledge, setUpdatingKnowledge] = useState(false);
  const [kbSearch, setKbSearch] = useState('');
  const [activityByTicket, setActivityByTicket] = useState<
    Record<string, { id: string; type: string; detail?: Record<string, any>; at: string }[]>
  >({});
  const [activityOpenByTicket, setActivityOpenByTicket] = useState<Record<string, boolean>>({});
  const [loadingActivityId, setLoadingActivityId] = useState<string | null>(null);
  const [playbooks, setPlaybooks] = useState<AutomationPlaybook[]>([]);
  const [savingPlaybook, setSavingPlaybook] = useState(false);
  const [macros, setMacros] = useState<
    {
      id: string;
      name: string;
      description?: string;
      replyTemplate?: string;
      assignTo?: string;
      addNote?: string;
      action: 'none' | 'approve' | 'send' | 'send_and_archive' | 'archive';
      hitCount?: number;
    }[]
  >([]);
  const [savingMacro, setSavingMacro] = useState(false);
  const [editingMacroId, setEditingMacroId] = useState<string | null>(null);
  const [updatingMacro, setUpdatingMacro] = useState(false);
  const [macroDraft, setMacroDraft] = useState<{
    name: string;
    description: string;
    replyTemplate: string;
    assignTo: string;
    addNote: string;
    action: 'none' | 'approve' | 'send' | 'send_and_archive' | 'archive';
  }>({
    name: '',
    description: '',
    replyTemplate: '',
    assignTo: '',
    addNote: '',
    action: 'none',
  });
  const [editingPlaybookId, setEditingPlaybookId] = useState<string | null>(null);
  const [updatingPlaybook, setUpdatingPlaybook] = useState(false);
  const [playbookDraft, setPlaybookDraft] = useState<{
    name: string;
    matchField: 'text' | 'category' | 'channel' | 'email_domain';
    matchOperator: 'contains' | 'equals';
    matchValue: string;
    setPriority: '' | 'high' | 'normal';
    forceApproval: boolean;
    assignTo: string;
    upgradeContactTier: '' | 'enterprise' | 'vip';
    addNote: string;
  }>({
    name: '',
    matchField: 'text',
    matchOperator: 'contains',
    matchValue: '',
    setPriority: '',
    forceApproval: false,
    assignTo: '',
    upgradeContactTier: '',
    addNote: '',
  });
  const [runningMacroFor, setRunningMacroFor] = useState<string | null>(null);
  const [selectedMacroByTicket, setSelectedMacroByTicket] = useState<Record<string, string>>({});
  const [newMacro, setNewMacro] = useState<{
    name: string;
    description: string;
    replyTemplate: string;
    assignTo: string;
    addNote: string;
    action: 'none' | 'approve' | 'send' | 'send_and_archive' | 'archive';
  }>({
    name: '',
    description: '',
    replyTemplate: '',
    assignTo: '',
    addNote: '',
    action: 'none',
  });
  const [newPlaybook, setNewPlaybook] = useState<{
    name: string;
    matchField: 'text' | 'category' | 'channel' | 'email_domain';
    matchOperator: 'contains' | 'equals';
    matchValue: string;
    setPriority: '' | 'high' | 'normal';
    forceApproval: boolean;
    assignTo: string;
    upgradeContactTier: '' | 'enterprise' | 'vip';
    addNote: string;
  }>({
    name: '',
    matchField: 'text',
    matchOperator: 'contains',
    matchValue: '',
    setPriority: 'high',
    forceApproval: true,
    assignTo: '',
    upgradeContactTier: '',
    addNote: '',
  });
  const [simForm, setSimForm] = useState<{
    name: string;
    email: string;
    subject: string;
    message: string;
    channel: ChannelType;
  }>({
    name: 'Alex Rivera',
    email: 'alex@enterprise-client.io',
    subject: 'Urgent chargeback dispute on recent invoice',
    message: 'Hi team, we spotted a duplicate chargeback notice and need urgent verification before settlement.',
    channel: 'email',
  });
  const [simResult, setSimResult] = useState<{
    classification: Classification;
    status: string;
    assignee: string;
    slaTargetHours: number;
    effectiveContactTier: string;
    upgradeContactTier: string;
    approvalReasons: string[];
    autoNotes: { playbookName: string; text: string }[];
    previewDraft: string;
  } | null>(null);
  const [runningSim, setRunningSim] = useState(false);
  const [slaSnapshot, setSlaSnapshot] = useState<SlaSnapshot>({
    breachedCount: 0,
    atRiskCount: 0,
    breachedInquiries: [],
  });
  const [scanningSla, setScanningSla] = useState(false);
  const [digestHours, setDigestHours] = useState<24 | 168>(24);
  const [digestReport, setDigestReport] = useState<(OperationsDigestSnapshot & { markdownSummary?: string }) | null>(null);
  const [loadingDigest, setLoadingDigest] = useState(false);
  const [sendingDigest, setSendingDigest] = useState(false);
  const [quickView, setQuickView] = useState<QuickViewKey>('all');
  const [notifications, setNotifications] = useState<
    {
      id: string;
      type: string;
      severity: 'info' | 'warning' | 'urgent';
      title: string;
      body: string;
      inquiryId: string | null;
      assignee: string | null;
      actor: string;
      at: string;
      read: boolean;
    }[]
  >([]);
  const [unreadNotifCount, setUnreadNotifCount] = useState(0);
  const [notifPanelOpen, setNotifPanelOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteActiveIdx, setPaletteActiveIdx] = useState(0);
  const [metrics, setMetrics] = useState<Metrics>({ total: 0, pending: 0, approved: 0, sent: 0, contacts: 0 });
  const [form, setForm] = useState(initialForm);
  const [activeTab, setActiveTab] = useState<
    'inquiries' | 'approvals' | 'archived' | 'contacts' | 'knowledge' | 'audit' | 'analytics' | 'rules' | 'webhooks' | 'users'
  >('inquiries');
  const [rules, setRules] = useState<RulesConfig>(DEFAULT_RULES);
  const [rulesDraft, setRulesDraft] = useState<RulesConfig>(DEFAULT_RULES);
  const [savingRules, setSavingRules] = useState(false);

  // Team Outbound Alerts state
  const [alertsDraft, setAlertsDraft] = useState<AlertsConfig>(DEFAULT_ALERTS);
  const [savingAlerts, setSavingAlerts] = useState(false);
  const [testingAlert, setTestingAlert] = useState(false);

  // Webhook Debugger state
  const [webhookInfo, setWebhookInfo] = useState<WebhookInfo>({
    endpoint: '/api/webhooks/incoming',
    token: '',
    isMasked: false,
    recentLogs: [],
  });
  const [snippetMode, setSnippetMode] = useState<'curl' | 'fetch'>('curl');
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [outboundSubs, setOutboundSubs] = useState<
    {
      id: string;
      name: string;
      url: string;
      events: string[];
      enabled: boolean;
      hasSigningSecret: boolean;
      signingSecretPreview: string;
      createdAt: string;
    }[]
  >([]);
  const [outboundDeliveries, setOutboundDeliveries] = useState<
    {
      id: string;
      subscriptionId: string;
      subscriptionName: string;
      url: string;
      event: string;
      status: number;
      ok: boolean;
      latencyMs: number;
      error?: string;
      at: string;
    }[]
  >([]);
  const [availableOutboundEvents, setAvailableOutboundEvents] = useState<string[]>([
    'inquiry.created',
    'inquiry.approved',
    'inquiry.sent',
    'ticket.merged',
    'csat.submitted',
    'sla.breached',
  ]);
  const [newOutboundHook, setNewOutboundHook] = useState<{
    name: string;
    url: string;
    signingSecret: string;
    events: string[];
  }>({
    name: '',
    url: '',
    signingSecret: '',
    events: ['inquiry.created', 'inquiry.sent'],
  });
  const [savingOutboundHook, setSavingOutboundHook] = useState(false);
  const [revealedOutboundSecret, setRevealedOutboundSecret] = useState<string | null>(null);
  const [testingOutboundId, setTestingOutboundId] = useState<string | null>(null);
  const [editingOutboundId, setEditingOutboundId] = useState<string | null>(null);
  const [outboundDraft, setOutboundDraft] = useState<{ name: string; url: string; events: string[] }>({
    name: '',
    url: '',
    events: [],
  });
  const [updatingOutboundId, setUpdatingOutboundId] = useState<string | null>(null);
  const [rotatingOutboundId, setRotatingOutboundId] = useState<string | null>(null);
  const [retryingDeliveryId, setRetryingDeliveryId] = useState<string | null>(null);

  // Bulk batch selection state
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkLoading, setBulkLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [presenceByTicket, setPresenceByTicket] = useState<
    Record<string, { userId: string; userName: string; role: string; mode: 'viewing' | 'editing'; at: string }[]>
  >({});
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [selectedContactEmail, setSelectedContactEmail] = useState<string | null>(null);

  // Auth & Granular Permissions State
  const [authToken, setAuthToken] = useState<string>(() =>
    typeof window !== 'undefined' ? localStorage.getItem(TOKEN_STORAGE_KEY) || '' : ''
  );
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(() =>
    Boolean(typeof window !== 'undefined' && localStorage.getItem(TOKEN_STORAGE_KEY))
  );
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Public Customer Self-Service Portal State
  const [portalMode, setPortalMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.location.pathname.endsWith('/portal') || new URLSearchParams(window.location.search).has('portal');
  });
  const [portalForm, setPortalForm] = useState({ name: '', email: '', subject: '', message: '' });
  const [portalSubmitting, setPortalSubmitting] = useState(false);
  const [portalFeedback, setPortalFeedback] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [portalLookup, setPortalLookup] = useState({ email: '', ref: '' });
  const [portalLookingUp, setPortalLookingUp] = useState(false);
  const [portalTicket, setPortalTicket] = useState<{
    id: string;
    refId: string;
    name: string;
    subject: string;
    category: string;
    status: string;
    slaTargetHours?: number;
    canRate?: boolean;
    csat?: { rating: number; comment?: string; ratedAt: string };
    createdAt: string;
    updatedAt: string;
    thread: { id: string; sender: 'customer' | 'agent'; author: string; body: string; at: string }[];
  } | null>(null);
  const [portalReplyText, setPortalReplyText] = useState('');
  const [portalReplying, setPortalReplying] = useState(false);
  const [portalRatingScore, setPortalRatingScore] = useState<number>(5);
  const [portalRatingComment, setPortalRatingComment] = useState('');
  const [portalRatingSubmitting, setPortalRatingSubmitting] = useState(false);
  const [portalKnowledge, setPortalKnowledge] = useState<PublicHelpArticle[]>([]);
  const [portalKbSearch, setPortalKbSearch] = useState('');
  const [portalKbCategory, setPortalKbCategory] = useState('all');

  useEffect(() => {
    if (!portalMode || currentUser) return;
    let active = true;
    fetch(`${API}/api/public/knowledge`)
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (active && Array.isArray(data)) setPortalKnowledge(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [portalMode, currentUser]);

  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [managedUsers, setManagedUsers] = useState<AuthUser[]>([]);
  const [creatingUser, setCreatingUser] = useState(false);
  const [savingUserId, setSavingUserId] = useState<string | null>(null);
  const [reassigningUserId, setReassigningUserId] = useState<string | null>(null);
  const [rebalancingWorkload, setRebalancingWorkload] = useState(false);
  const [mergeSourceByTarget, setMergeSourceByTarget] = useState<Record<string, string>>({});
  const [mergingTargetId, setMergingTargetId] = useState<string | null>(null);
  const [newUserForm, setNewUserForm] = useState<{
    name: string;
    email: string;
    password: string;
    role: UserRole;
    title: string;
  }>({ name: '', email: '', password: '', role: 'employee', title: '' });

  // Password Management & Session Expiry State
  const [sessionExpiresAt, setSessionExpiresAt] = useState<string | null>(null);
  const [changePwdOpen, setChangePwdOpen] = useState(false);
  const [pwdForm, setPwdForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [changingPwd, setChangingPwd] = useState(false);
  const [pwdError, setPwdError] = useState<string | null>(null);

  const [resetPwdTarget, setResetPwdTarget] = useState<AuthUser | null>(null);
  const [resetPwdValue, setResetPwdValue] = useState('');
  const [resettingPwd, setResettingPwd] = useState(false);
  const [resetPwdError, setResetPwdError] = useState<string | null>(null);
  const [liveSyncState, setLiveSyncState] = useState<'connecting' | 'live' | 'reconnecting'>('connecting');
  const syncTimerRef = useRef<number | null>(null);

  // Email Dispatch & Reject Modal State
  const [sendModalInquiry, setSendModalInquiry] = useState<Inquiry | null>(null);
  const [sendSuccessReceipt, setSendSuccessReceipt] = useState<string | null>(null);
  const [rejectModalInquiry, setRejectModalInquiry] = useState<Inquiry | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [reopeningId, setReopeningId] = useState<string | null>(null);
  const [storageEngine, setStorageEngine] = useState<string>('sqlite');
  const [mailerInfo, setMailerInfo] = useState<{ provider: string; configured: boolean; from?: string }>({
    provider: 'simulated',
    configured: false,
  });
  const [testEmailTarget, setTestEmailTarget] = useState('');
  const [verifyingMailer, setVerifyingMailer] = useState(false);
  const [mailerCheckResult, setMailerCheckResult] = useState<{
    ok: boolean;
    provider?: string;
    details?: string;
    testDelivery?: { recipient: string; provider: string; messageId: string };
  } | null>(null);

  // Search & Filter State
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedStatus, setSelectedStatus] = useState<string>('all');
  const [selectedOwner, setSelectedOwner] = useState<string>('all');
  const [selectedTag, setSelectedTag] = useState<string>('all');
  const [tagInputById, setTagInputById] = useState<Record<string, string>>({});
  const [savingTagsId, setSavingTagsId] = useState<string | null>(null);
  const [savingTriageId, setSavingTriageId] = useState<string | null>(null);
  const [snoozingId, setSnoozingId] = useState<string | null>(null);
  const [snoozeReasonById, setSnoozeReasonById] = useState<Record<string, string>>({});
  const [bulkTagInput, setBulkTagInput] = useState<string>('');
  const [savedViews, setSavedViews] = useState<SavedInboxView[]>([]);
  const [newViewName, setNewViewName] = useState('');
  const [savingView, setSavingView] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  // Team Assignment & Internal Notes state
  const [noteTextById, setNoteTextById] = useState<Record<string, string>>({});
  const [savingNoteId, setSavingNoteId] = useState<string | null>(null);
  const [checklistTextById, setChecklistTextById] = useState<Record<string, string>>({});
  const [savingChecklistId, setSavingChecklistId] = useState<string | null>(null);
  const [replyTextById, setReplyTextById] = useState<Record<string, string>>({});
  const [savingReplyId, setSavingReplyId] = useState<string | null>(null);

  // CRM Search & Contact Profile Editor state
  const [contactSearch, setContactSearch] = useState('');
  const [contactTierFilter, setContactTierFilter] = useState<string>('all');
  const [editingContactId, setEditingContactId] = useState<string | null>(null);
  const [contactDraft, setContactDraft] = useState<{ tier: ContactTier; company: string; notes: string }>({
    tier: 'standard',
    company: '',
    notes: '',
  });
  const [savingContact, setSavingContact] = useState(false);
  const [creatingContact, setCreatingContact] = useState(false);
  const [newContactForm, setNewContactForm] = useState<{
    name: string;
    email: string;
    tier: ContactTier;
    company: string;
    notes: string;
  }>({
    name: '',
    email: '',
    tier: 'standard',
    company: '',
    notes: '',
  });

  // Audit Trail Explorer state
  const [auditSearch, setAuditSearch] = useState('');
  const [auditGroupFilter, setAuditGroupFilter] = useState<AuditGroupKey>('all');
  const [auditRoleFilter, setAuditRoleFilter] = useState<string>('all');
  const [auditFromDate, setAuditFromDate] = useState('');
  const [auditToDate, setAuditToDate] = useState('');

  // Draft editing & AI regenerate state
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [draftEditText, setDraftEditText] = useState<string>('');
  const [redactingId, setRedactingId] = useState<string | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftTone, setDraftTone] = useState<DraftTone>('professional');
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);

  const teamOperatorNames = useMemo(
    () => (teamMembers.length > 0 ? teamMembers.map((m) => m.name) : FALLBACK_TEAM_OPERATORS),
    [teamMembers]
  );

  function hasPerm(perm: PermissionKey, userOverride?: AuthUser | null): boolean {
    const actor = userOverride !== undefined ? userOverride : currentUser;
    return hasPermissionForUser(actor, perm);
  }

  function authHeaders(tokenOverride?: string, includeJson = false): Record<string, string> {
    const token = tokenOverride ?? authToken;
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (includeJson) headers['Content-Type'] = 'application/json';
    return headers;
  }

  function resetSessionState(notice?: string) {
    if (typeof window !== 'undefined') {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
    setAuthToken('');
    setCurrentUser(null);
    setSessionExpiresAt(null);
    setChangePwdOpen(false);
    setResetPwdTarget(null);
    setInquiries([]);
    setContacts([]);
    setAuditLogs([]);
    setManagedUsers([]);
    setTeamMembers([]);
    setNotifications([]);
    setUnreadNotifCount(0);
    setNotifPanelOpen(false);
    setQuickView('all');
    setSavedViews([]);
    setShortcutsOpen(false);
    setWebhookInfo({ endpoint: '/api/webhooks/incoming', token: '', isMasked: true, recentLogs: [] });
    setSelectedIds([]);
    setExpandedId(null);
    setActiveTab('inquiries');
    if (notice) setLoginError(notice);
  }

  // Fetch all data scoped to the logged-in account
  async function fetchData(
    clearFeedback = false,
    tokenOverride?: string,
    userOverride?: AuthUser | null,
    silent = false
  ) {
    const token = tokenOverride ?? authToken;
    const activeUser = userOverride !== undefined ? userOverride : currentUser;
    if (!token || !activeUser) return;

    if (!silent) setLoading(true);
    try {
      const headers = authHeaders(token);
      const [
        resInquiries,
        resMetrics,
        resContacts,
        resAudit,
        resRules,
        resWebhooks,
        resHealth,
        resAlerts,
        resTemplates,
        resKnowledge,
        resPlaybooks,
        resSla,
        resTeam,
        resUsers,
        resNotifications,
        resMacros,
        resOutboundWebhooks,
        resPresence,
        resViews,
      ] = await Promise.all([
        fetch(`${API}/api/inquiries`, { headers }),
        fetch(`${API}/api/dashboard`, { headers }),
        hasPerm('viewContacts', activeUser) ? fetch(`${API}/api/contacts`, { headers }) : Promise.resolve(null),
        hasPerm('viewAudit', activeUser) ? fetch(`${API}/api/audit`, { headers }) : Promise.resolve(null),
        fetch(`${API}/api/rules`, { headers }),
        hasPerm('manageWebhooks', activeUser) || hasPerm('viewAudit', activeUser)
          ? fetch(`${API}/api/webhooks`, { headers })
          : Promise.resolve(null),
        fetch(`${API}/api/health`),
        fetch(`${API}/api/alerts`, { headers }),
        fetch(`${API}/api/templates`, { headers }),
        fetch(`${API}/api/knowledge`, { headers }),
        fetch(`${API}/api/playbooks`, { headers }),
        fetch(`${API}/api/sla/breaches`, { headers }),
        fetch(`${API}/api/team`, { headers }),
        hasPerm('manageUsers', activeUser) ? fetch(`${API}/api/users`, { headers }) : Promise.resolve(null),
        fetch(`${API}/api/notifications`, { headers }),
        fetch(`${API}/api/macros`, { headers }),
        hasPerm('manageWebhooks', activeUser) || hasPerm('viewAudit', activeUser)
          ? fetch(`${API}/api/outbound-webhooks`, { headers })
          : Promise.resolve(null),
        fetch(`${API}/api/presence`, { headers }),
        fetch(`${API}/api/views`, { headers }),
      ]);

      if (resInquiries.status === 401 || resMetrics.status === 401) {
        resetSessionState('Your session expired. Please log in again.');
        return;
      }

      if (!resInquiries.ok || !resMetrics.ok) {
        throw new Error('API unreachable. Is backend server running?');
      }

      setInquiries(await resInquiries.json());
      setMetrics(await resMetrics.json());
      setContacts(resContacts && resContacts.ok ? await resContacts.json() : []);
      setAuditLogs(resAudit && resAudit.ok ? await resAudit.json() : []);

      if (resRules.ok) {
        const fetchedRules: RulesConfig = await resRules.json();
        setRules(fetchedRules);
        setRulesDraft(fetchedRules);
      }
      setWebhookInfo(
        resWebhooks && resWebhooks.ok
          ? await resWebhooks.json()
          : { endpoint: '/api/webhooks/incoming', token: '', isMasked: true, recentLogs: [] }
      );
      if (resAlerts.ok) setAlertsDraft(await resAlerts.json());
      if (resTemplates.ok) setTemplates(await resTemplates.json());
      if (resKnowledge.ok) setKnowledgeArticles(await resKnowledge.json());
      if (resPlaybooks.ok) setPlaybooks(await resPlaybooks.json());
      if (resSla.ok) setSlaSnapshot(await resSla.json());
      if (resTeam.ok) setTeamMembers(await resTeam.json());
      setManagedUsers(resUsers && resUsers.ok ? await resUsers.json() : []);
      if (resNotifications && resNotifications.ok) {
        const notifData = await resNotifications.json();
        setNotifications(notifData.items || []);
        setUnreadNotifCount(notifData.unreadCount || 0);
      }
      if (resMacros && resMacros.ok) setMacros(await resMacros.json());
      if (resOutboundWebhooks && resOutboundWebhooks.ok) {
        const ob = await resOutboundWebhooks.json();
        setOutboundSubs(ob.subscriptions || []);
        setOutboundDeliveries(ob.recentDeliveries || []);
        if (Array.isArray(ob.availableEvents)) setAvailableOutboundEvents(ob.availableEvents);
      }
      if (resPresence && resPresence.ok) setPresenceByTicket(await resPresence.json());
      if (resViews && resViews.ok) setSavedViews(await resViews.json());

      if (resHealth.ok) {
        const healthData = await resHealth.json();
        if (healthData?.storage?.engine) setStorageEngine(healthData.storage.engine);
        if (healthData?.mailer) setMailerInfo(healthData.mailer);
      }
      if (clearFeedback) setFeedback(null);
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    async function restoreSession() {
      if (!authToken) {
        setAuthChecking(false);
        return;
      }
      try {
        const res = await fetch(`${API}/api/auth/me`, { headers: authHeaders(authToken) });
        if (!res.ok) {
          if (!cancelled) resetSessionState();
          return;
        }
        const data = await res.json();
        if (!cancelled && data.user) {
          setCurrentUser(data.user);
          setSessionExpiresAt(data.expiresAt || null);
          await fetchData(false, authToken, data.user);
        }
      } catch {
        if (!cancelled) resetSessionState('Could not reach backend server.');
      } finally {
        if (!cancelled) setAuthChecking(false);
      }
    }
    void restoreSession();
    return () => {
      cancelled = true;
    };
  }, []);

  // Command Palette (Ctrl+K / Cmd+K) & Keyboard Triage Shortcuts ([ / ] / ?)
  useEffect(() => {
    if (!currentUser) return;
    function onKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShortcutsOpen(false);
        setPaletteOpen((prev) => !prev);
        setPaletteQuery('');
        setPaletteActiveIdx(0);
        return;
      }
      if (e.key === 'Escape') {
        setPaletteOpen(false);
        setShortcutsOpen(false);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || paletteOpen) return;

      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentUser, paletteOpen]);

  const paletteResults = useMemo(
    () =>
      buildCommandPaletteResults(paletteQuery, {
        user: currentUser,
        inquiries,
        contacts,
        savedViews,
      }),
    [paletteQuery, currentUser, inquiries, contacts, savedViews],
  );

  function applySavedView(view: SavedInboxView) {
    setActiveTab(view.activeTab || 'inquiries');
    setSelectedCategory(view.selectedCategory || 'all');
    setSelectedStatus(view.selectedStatus || 'all');
    setSelectedOwner(view.selectedOwner || 'all');
    setSelectedTag(view.selectedTag || 'all');
    setQuickView(view.quickView || 'all');
    setSearchQuery(view.searchQuery || '');
    setSelectedContactEmail(null);
  }

  async function handleSaveCurrentView(e: React.FormEvent) {
    e.preventDefault();
    if (newViewName.trim().length < 2) return;
    setSavingView(true);
    try {
      const res = await fetch(`${API}/api/views`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({
          name: newViewName.trim(),
          activeTab: activeTab === 'approvals' || activeTab === 'archived' ? activeTab : 'inquiries',
          selectedCategory,
          selectedStatus,
          selectedOwner,
          selectedTag,
          quickView,
          searchQuery,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save filter view.');
      setSavedViews(data);
      setNewViewName('');
      setFeedback({ text: `Saved custom view "${newViewName.trim()}".`, type: 'success' });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingView(false);
    }
  }

  async function handleDeleteSavedView(viewId: string) {
    try {
      const res = await fetch(`${API}/api/views/${viewId}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not remove saved view.');
      setSavedViews(data);
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    }
  }

  function executePaletteItem(item: CommandPaletteItem) {
    setPaletteOpen(false);
    setPaletteQuery('');
    if (item.savedView) {
      applySavedView(item.savedView);
      return;
    }
    if (item.tabTarget) {
      setActiveTab(item.tabTarget as typeof activeTab);
      setSelectedContactEmail(null);
      return;
    }
    if (item.quickViewTarget) {
      setActiveTab('inquiries');
      setSelectedContactEmail(null);
      setQuickView(item.quickViewTarget);
      return;
    }
    if (item.inquiryId) {
      setActiveTab('inquiries');
      setSelectedContactEmail(null);
      setQuickView('all');
      setExpandedId(item.inquiryId);
      return;
    }
    if (item.contactEmail) {
      setActiveTab('inquiries');
      setSelectedContactEmail(item.contactEmail);
      return;
    }
    if (item.actionId === 'refresh') void fetchData(true);
    else if (item.actionId === 'rebalance') void handleRebalanceUnassigned();
    else if (item.actionId === 'sla_scan') void handleRunSlaScan();
    else if (item.actionId === 'export_csv') handleExportCSV();
    else if (item.actionId === 'logout') void handleLogout();
  }

  // Real-time Server-Sent Events (SSE) multi-user sync
  useEffect(() => {
    if (!authToken || !currentUser?.id || typeof EventSource === 'undefined') return;

    setLiveSyncState('connecting');
    const url = `${API}/api/events?token=${encodeURIComponent(authToken)}`;
    const source = new EventSource(url);

    source.addEventListener('connected', () => {
      setLiveSyncState('live');
    });

    source.addEventListener('sync', (evt) => {
      let reason = '';
      try {
        const parsed = JSON.parse((evt as MessageEvent).data || '{}');
        reason = parsed.reason || '';
      } catch {
        reason = '';
      }

      if (syncTimerRef.current) {
        window.clearTimeout(syncTimerRef.current);
      }

      syncTimerRef.current = window.setTimeout(() => {
        if (
          reason === 'permissions_updated' ||
          reason === 'user_deactivated' ||
          reason === 'user_password_reset' ||
          reason === 'user_sessions_revoked'
        ) {
          void (async () => {
            const res = await fetch(`${API}/api/auth/me`, { headers: authHeaders(authToken) });
            if (!res.ok) {
              resetSessionState('Your session or access permissions changed. Please sign in again.');
              return;
            }
            const me = await res.json();
            if (me.user) {
              setCurrentUser(me.user);
              setSessionExpiresAt(me.expiresAt || null);
              await fetchData(false, authToken, me.user, true);
            }
          })();
        } else if (reason === 'presence_updated') {
          void (async () => {
            const pRes = await fetch(`${API}/api/presence`, { headers: authHeaders(authToken) });
            if (pRes.ok) setPresenceByTicket(await pRes.json());
          })();
        } else {
          void fetchData(false, authToken, currentUser, true);
        }
      }, 150);
    });

    source.onerror = () => {
      setLiveSyncState('reconnecting');
    };

    return () => {
      if (syncTimerRef.current) {
        window.clearTimeout(syncTimerRef.current);
      }
      source.close();
    };
  }, [authToken, currentUser?.id]);

  // Live Ticket Presence Heartbeat & Cleanup
  useEffect(() => {
    if (!authToken || !currentUser?.id || !expandedId) return;
    const targetId = expandedId;
    const mode = editingDraftId === targetId ? 'editing' : 'viewing';

    const sendHeartbeat = () => {
      void fetch(`${API}/api/inquiries/${targetId}/presence`, {
        method: 'POST',
        headers: authHeaders(authToken, true),
        body: JSON.stringify({ mode }),
      });
    };

    sendHeartbeat();
    const timer = window.setInterval(sendHeartbeat, 25000);
    return () => {
      window.clearInterval(timer);
      void fetch(`${API}/api/inquiries/${targetId}/presence`, {
        method: 'DELETE',
        headers: authHeaders(authToken),
      });
    };
  }, [authToken, currentUser?.id, expandedId, editingDraftId]);

  async function performLogin(emailInput: string, passwordInput: string) {
    setLoginLoading(true);
    setLoginError(null);
    try {
      const res = await fetch(`${API}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: emailInput.trim(), password: passwordInput }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Invalid email or password.');
      }
      if (typeof window !== 'undefined') {
        localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
      }
      setAuthToken(data.token);
      setCurrentUser(data.user);
      setSessionExpiresAt(data.expiresAt || null);
      setActiveTab('inquiries');
      setSelectedContactEmail(null);
      setFeedback({
        text: `Signed in as ${data.user.name} (${String(data.user.role).toUpperCase()}).`,
        type: 'success',
      });
      await fetchData(false, data.token, data.user);
    } catch (err) {
      setLoginError((err as Error).message);
    } finally {
      setLoginLoading(false);
    }
  }

  async function handleLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    await performLogin(loginEmail, loginPassword);
  }

  async function handleLogout() {
    if (authToken) {
      await fetch(`${API}/api/auth/logout`, {
        method: 'POST',
        headers: authHeaders(authToken),
      }).catch(() => null);
    }
    resetSessionState();
    setFeedback(null);
  }

  async function handleCreateUserAccount(e: React.FormEvent) {
    e.preventDefault();
    if (!hasPerm('manageUsers')) return;
    setCreatingUser(true);
    try {
      const res = await fetch(`${API}/api/users`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(newUserForm),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create user account.');
      setNewUserForm({ name: '', email: '', password: '', role: 'employee', title: '' });
      setFeedback({ text: `Created account for ${data.name} (${data.role}).`, type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setCreatingUser(false);
    }
  }

  async function handleUpdateUserAccess(
    userId: string,
    patch: {
      role?: UserRole;
      active?: boolean;
      resetToRoleDefaults?: boolean;
      permissions?: Partial<Record<PermissionKey, boolean>>;
    }
  ) {
    if (!hasPerm('manageUsers')) return;
    setSavingUserId(userId);
    try {
      const res = await fetch(`${API}/api/users/${userId}/permissions`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update user permissions.');
      setManagedUsers((prev) => prev.map((u) => (u.id === userId ? data : u)));
      if (currentUser && data.id === currentUser.id) {
        setCurrentUser(data);
      }
      setFeedback({ text: `Updated access permissions for ${data.name}.`, type: 'success' });
      await fetchData(false, undefined, currentUser && data.id === currentUser.id ? data : currentUser);
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingUserId(null);
    }
  }

  async function handleRevokeUserSessions(userId: string, userName: string) {
    if (!hasPerm('manageUsers')) return;
    setSavingUserId(userId);
    try {
      const res = await fetch(`${API}/api/users/${userId}/revoke-sessions`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not revoke active sessions.');
      setManagedUsers((prev) => prev.map((u) => (u.id === userId ? data : u)));
      setFeedback({
        text: `Signed out ${data.revokedCount ?? 0} active session(s) for ${userName}.`,
        type: 'success',
      });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingUserId(null);
    }
  }

  async function handleReassignUserQueue(userId: string, userName: string, targetAssignee: string) {
    if (!hasPerm('manageUsers')) return;
    setReassigningUserId(userId);
    try {
      const res = await fetch(`${API}/api/users/${userId}/reassign-open`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ targetAssignee }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not hand off operator queue.');
      if (data.user) {
        setManagedUsers((prev) => prev.map((u) => (u.id === userId ? data.user : u)));
      }
      setFeedback({
        text: `Handed off ${data.reassignedCount ?? 0} open ticket(s) from ${userName} to ${data.targetAssignee || 'Unassigned'}.`,
        type: 'success',
      });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setReassigningUserId(null);
    }
  }

  async function handleRebalanceUnassigned() {
    if (!hasPerm('assignTickets') || !hasPerm('viewAllTickets')) return;
    setRebalancingWorkload(true);
    try {
      const res = await fetch(`${API}/api/inquiries/rebalance`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not auto-balance unassigned tickets.');
      setFeedback({
        text:
          data.assignedCount > 0
            ? `Balanced ${data.assignedCount} unassigned ticket(s) across active staff.`
            : 'No unassigned open tickets needed balancing.',
        type: 'success',
      });
      await fetchData(true);
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setRebalancingWorkload(false);
    }
  }

  async function handleChangePasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPwdError(null);
    if (pwdForm.newPassword.length < 6) {
      setPwdError('New password must be at least 6 characters.');
      return;
    }
    if (pwdForm.newPassword !== pwdForm.confirmPassword) {
      setPwdError('New password and confirmation do not match.');
      return;
    }

    setChangingPwd(true);
    try {
      const res = await fetch(`${API}/api/auth/change-password`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({
          currentPassword: pwdForm.currentPassword,
          newPassword: pwdForm.newPassword,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not update password.');
      setChangePwdOpen(false);
      setPwdForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setFeedback({ text: 'Password updated cleanly (other sessions signed out).', type: 'success' });
      await fetchData();
    } catch (err) {
      setPwdError((err as Error).message);
    } finally {
      setChangingPwd(false);
    }
  }

  async function handleAdminResetPasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!resetPwdTarget || !hasPerm('manageUsers')) return;
    setResetPwdError(null);
    if (resetPwdValue.trim().length < 6) {
      setResetPwdError('Temporary password must be at least 6 characters.');
      return;
    }

    setResettingPwd(true);
    try {
      const res = await fetch(`${API}/api/users/${resetPwdTarget.id}/reset-password`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ newPassword: resetPwdValue.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not reset user password.');
      setFeedback({
        text: `Password reset for ${resetPwdTarget.name}. Active sessions revoked.`,
        type: 'success',
      });
      setResetPwdTarget(null);
      setResetPwdValue('');
      await fetchData();
    } catch (err) {
      setResetPwdError((err as Error).message);
    } finally {
      setResettingPwd(false);
    }
  }

  // Submit inquiry
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!hasPerm('createInquiries')) {
      setFeedback({ text: 'Your account does not have permission to submit inquiries.', type: 'error' });
      return;
    }

    setSubmitting(true);
    setFeedback(null);

    try {
      const res = await fetch(`${API}/api/inquiries`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(form),
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || 'Failed to submit inquiry.');
      }

      setForm(initialForm);
      setFeedback({ text: 'Inquiry analyzed and draft response generated!', type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSubmitting(false);
    }
  }

  // Simulate an inbound channel event with 1-click
  async function triggerSimulation(eventData: (typeof SIMULATED_EVENTS)[number]) {
    if (!hasPerm('createInquiries')) {
      setFeedback({ text: 'Your account does not have permission to trigger simulations.', type: 'error' });
      return;
    }

    setSubmitting(true);
    setFeedback(null);

    try {
      const res = await fetch(`${API}/api/inquiries`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({
          name: eventData.name,
          email: eventData.email,
          subject: eventData.subject,
          message: eventData.message,
          channel: eventData.channel,
        }),
      });

      if (!res.ok) throw new Error('Simulation failed to dispatch event.');
      const inq = await res.json();

      setFeedback({
        text: `Inbound event captured from [${eventData.badge}]: Categorized as ${inq.classification.category} (${inq.classification.priority} priority).`,
        type: 'success',
      });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSubmitting(false);
    }
  }

  // Handle Approve or Reject
  async function handleDecision(id: string, action: 'approve' | 'reject', providedReason = '') {
    if (!hasPerm('approveDrafts')) {
      setFeedback({ text: 'Approval permission is required to approve or reject drafts.', type: 'error' });
      return;
    }

    const reason = providedReason.trim();
    if (action === 'reject' && !reason) {
      setFeedback({ text: 'Please enter a reason before rejecting this draft.', type: 'error' });
      return;
    }

    if (action === 'reject') setRejecting(true);
    try {
      const res = await fetch(`${API}/api/approvals/${id}/${action}`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ reason }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to process approval decision.');
      }

      if (action === 'reject') {
        setRejectModalInquiry(null);
        setRejectReason('');
      }
      setFeedback({ text: `Draft successfully ${action}d.`, type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      if (action === 'reject') setRejecting(false);
    }
  }

  async function handleReopenTicket(item: Inquiry) {
    if (!hasPerm('editDrafts')) {
      setFeedback({ text: 'Draft editing permission is required to reopen or resubmit drafts.', type: 'error' });
      return;
    }

    setReopeningId(item.id);
    try {
      const res = await fetch(`${API}/api/inquiries/${item.id}/reopen`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to reopen ticket for review.');
      }

      setFeedback({
        text:
          item.status === 'rejected'
            ? 'Revised draft resubmitted to Approval Queue.'
            : 'Ticket reopened to pending review.',
        type: 'success',
      });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setReopeningId(null);
    }
  }

  // Confirm and Send Response to customer
  async function handleConfirmSend(id: string) {
    if (!hasPerm('dispatchEmails')) {
      setFeedback({ text: 'Dispatch permission is required to send customer responses.', type: 'error' });
      return;
    }

    setSendingId(id);
    setSendSuccessReceipt(null);

    try {
      const res = await fetch(`${API}/api/inquiries/${id}/send`, {
        method: 'POST',
        headers: authHeaders(),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to dispatch response to customer.');
      }
      const data = await res.json();

      const providerLabel = (data.delivery?.provider || mailerInfo.provider).toUpperCase();
      setSendSuccessReceipt(
        `Delivered via ${providerLabel} to ${data.email} (${data.delivery?.messageId || 'queued'}) at ${new Date(data.sentAt).toLocaleTimeString()}`
      );
      setFeedback({ text: `Response delivered to ${data.email} via ${providerLabel}!`, type: 'success' });
      await fetchData();

      setTimeout(() => {
        setSendModalInquiry(null);
        setSendSuccessReceipt(null);
      }, 1800);
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSendingId(null);
    }
  }

  // Draft editing
  function startEditingDraft(item: Inquiry) {
    if (!hasPerm('editDrafts')) {
      setFeedback({ text: 'Draft editing permission is restricted for your account.', type: 'error' });
      return;
    }
    setEditingDraftId(item.id);
    setDraftEditText(item.draft);
  }

  function interpolateDraft(text: string, item: Inquiry) {
    return interpolateTemplateVars(text, item);
  }

  function insertTemplate(templateText: string, item: Inquiry) {
    const body = interpolateDraft(templateText, item);
    const greeting = `Hi ${item.name},\n\nRegarding "${item.subject}" [Ref #${item.id.slice(0, 8)}]:\n\n`;
    const closing = `\n\nBest regards,\nCustomer Operations Team`;
    setDraftEditText(`${greeting}${body}${closing}`);
  }

  async function handleRegenerateDraft(id: string) {
    if (!hasPerm('editDrafts')) {
      setFeedback({ text: 'Draft editing permission is restricted for your account.', type: 'error' });
      return;
    }

    setRegeneratingId(id);
    try {
      const res = await fetch(`${API}/api/inquiries/${id}/regenerate`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ tone: draftTone }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to regenerate draft.');

      setFeedback({ text: `AI draft regenerated in "${draftTone}" tone.`, type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setRegeneratingId(null);
    }
  }

  async function handleRedactDraft(id: string) {
    if (!hasPerm('editDrafts')) return;
    setRedactingId(id);
    try {
      const res = await fetch(`${API}/api/inquiries/${id}/redact`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not redact sensitive values.');
      if (data.inquiry) {
        setInquiries((prev) => prev.map((inq) => (inq.id === id ? data.inquiry : inq)));
        if (sendModalInquiry?.id === id) setSendModalInquiry(data.inquiry);
        if (editingDraftId === id) setDraftEditText(data.inquiry.draft);
      }
      setFeedback({
        text:
          data.redactedCount > 0
            ? `Redacted ${data.redactedCount} sensitive item(s) before dispatch.`
            : 'No unmasked PII or secrets found.',
        type: 'success',
      });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setRedactingId(null);
    }
  }

  async function handleSaveDraft(id: string) {
    if (!draftEditText.trim()) return;
    setSavingDraft(true);

    try {
      const targetItem = inquiries.find((i) => i.id === id);
      const res = await fetch(`${API}/api/inquiries/${id}/draft`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({
          draft: draftEditText,
          ...(targetItem?.updatedAt ? { expectedUpdatedAt: targetItem.updatedAt } : {}),
        }),
      });

      if (res.status === 409) {
        const conflictData = await res.json().catch(() => ({}));
        setFeedback({
          text: conflictData.error || 'Draft was updated by another operator. Latest text loaded.',
          type: 'error',
        });
        await fetchData();
        return;
      }

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to save draft edits.');
      }

      setEditingDraftId(null);
      setFeedback({ text: 'Draft updated successfully by human editor!', type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingDraft(false);
    }
  }

  // On-Demand SLA Breach Sweep
  async function handleRunSlaScan() {
    if (!hasPerm('editDrafts')) {
      setFeedback({ text: 'Your account cannot trigger SLA sweeps.', type: 'error' });
      return;
    }
    setScanningSla(true);
    try {
      const res = await fetch(`${API}/api/sla/scan`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'SLA sweep failed.');
      setSlaSnapshot(data);
      const alertMsg = data.alertDispatched
        ? ' Team alert dispatched!'
        : data.breachedCount > 0 && data.alertError
        ? ` Alert warning: ${data.alertError}`
        : '';
      const escMsg =
        Number(data.escalatedCount || 0) > 0
          ? ` Auto-escalated ${data.escalatedCount} ticket(s) to HIGH priority.`
          : '';
      setFeedback({
        text: `SLA scan complete: ${data.breachedCount} breached, ${data.atRiskCount} at risk.${escMsg}${alertMsg}`,
        type: data.breachedCount > 0 ? 'error' : 'success',
      });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setScanningSla(false);
    }
  }

  async function handleGenerateDigest(hours: 24 | 168 = digestHours) {
    if (!hasPerm('viewAnalytics')) return;
    setDigestHours(hours);
    setLoadingDigest(true);
    try {
      const res = await fetch(`${API}/api/reports/digest?hours=${hours}`, { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not generate operations digest.');
      setDigestReport(data);
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setLoadingDigest(false);
    }
  }

  async function handleSendDigestToAlerts() {
    if (!hasPerm('viewAnalytics') || !hasPerm('manageRules')) return;
    setSendingDigest(true);
    try {
      const res = await fetch(`${API}/api/reports/digest/send`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ hours: digestHours }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not dispatch operations digest.');
      if (data.digest) setDigestReport(data.digest);
      setFeedback({
        text: data.alertDispatched
          ? `Operations digest (${digestHours}h) delivered to configured alert channel.`
          : `Digest snapshot generated${data.error ? ` (${data.error})` : ''}.`,
        type: data.alertDispatched ? 'success' : 'error',
      });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSendingDigest(false);
    }
  }

  function getActiveDigestSnapshot(): OperationsDigestSnapshot & { markdownSummary: string } {
    if (digestReport && digestReport.periodHours === digestHours) {
      return {
        ...digestReport,
        markdownSummary: digestReport.markdownSummary || buildOperationsDigestMarkdown(digestReport),
      };
    }
    const nowMs = Date.now();
    const cutoff = nowMs - digestHours * 3600 * 1000;
    const active = inquiries.filter((x) => !x.archivedAt);
    const snap: OperationsDigestSnapshot = {
      periodHours: digestHours,
      generatedAt: new Date(nowMs).toISOString(),
      generatedBy: currentUser?.name || 'Operations Team',
      receivedInWindow: inquiries.filter((x) => Date.parse(x.createdAt) >= cutoff).length,
      sentInWindow: inquiries.filter((x) => x.sentAt && Date.parse(x.sentAt) >= cutoff).length,
      pendingApprovalCount: active.filter((x) => x.status === 'pending_approval').length,
      unassignedOpenCount: active.filter((x) => !x.assignee && x.status !== 'sent' && x.status !== 'rejected').length,
      slaBreachedCount: slaSnapshot.breachedCount,
      slaAtRiskCount: slaSnapshot.atRiskCount,
      csatCount: analyticsData.csatCount,
      avgCsat: analyticsData.avgCsat,
      topCategories: analyticsData.categories.slice(0, 5).map((c) => ({ name: c.name, count: c.count })),
      topTags: uniqueTags.slice(0, 5).map((t) => ({
        name: t,
        count: active.filter((i) => (i.tags || []).includes(t)).length,
      })),
    };
    return { ...snap, markdownSummary: buildOperationsDigestMarkdown(snap) };
  }

  // Outbound Alerts Helpers
  async function handleSaveAlerts() {
    if (!hasPerm('manageRules')) {
      setFeedback({ text: 'Rule management permission is required to configure outbound team alerts.', type: 'error' });
      return;
    }
    setSavingAlerts(true);
    try {
      const res = await fetch(`${API}/api/alerts`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({
          enabled: alertsDraft.enabled,
          provider: alertsDraft.provider,
          webhookUrl: alertsDraft.webhookUrl,
          notifyOnHighPriority: alertsDraft.notifyOnHighPriority,
          notifyOnEscalation: alertsDraft.notifyOnEscalation,
          notifyOnDispatch: alertsDraft.notifyOnDispatch,
          autoDigestEnabled: Boolean(alertsDraft.autoDigestEnabled),
          autoDigestIntervalHours: Number(alertsDraft.autoDigestIntervalHours || 24),
          autoDigestPeriodHours: Number(alertsDraft.autoDigestPeriodHours || 24),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save alert settings.');
      setAlertsDraft(data);
      setFeedback({ text: 'Outbound team alert settings saved.', type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingAlerts(false);
    }
  }

  async function handleTestAlert() {
    if (!hasPerm('manageRules')) {
      setFeedback({ text: 'Rule management permission is required to send test alerts.', type: 'error' });
      return;
    }
    setTestingAlert(true);
    try {
      const res = await fetch(`${API}/api/alerts/test`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({
          provider: alertsDraft.provider,
          webhookUrl: alertsDraft.webhookUrl,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Alert destination failed.');
      setFeedback({ text: `Test alert delivered cleanly (HTTP ${data.status}).`, type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setTestingAlert(false);
    }
  }

  async function handleVerifyMailer(sendTest = false) {
    if (!hasPerm('manageRules')) {
      setFeedback({ text: 'Rule management permission is required to verify outbound email.', type: 'error' });
      return;
    }
    if (sendTest && !testEmailTarget.trim()) {
      setFeedback({ text: 'Enter a recipient email address to send a test email.', type: 'error' });
      return;
    }
    setVerifyingMailer(true);
    setMailerCheckResult(null);
    try {
      const res = await fetch(`${API}/api/mailer/verify`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(sendTest ? { testEmail: testEmailTarget.trim() } : {}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Mailer verification failed.');
      setMailerCheckResult(data);
      setFeedback({
        text: data.testDelivery
          ? `Test email dispatched via ${String(data.testDelivery.provider).toUpperCase()} (${data.testDelivery.messageId}).`
          : data.details || 'Outbound mailer verified cleanly.',
        type: 'success',
      });
      await fetchData();
    } catch (err) {
      setMailerCheckResult({ ok: false, details: (err as Error).message });
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setVerifyingMailer(false);
    }
  }

  // Rules & SLA Helpers
  async function handleSaveRules(reset = false) {
    if (!hasPerm('manageRules')) {
      setFeedback({ text: 'Rule management permission is required to modify automation rules.', type: 'error' });
      return;
    }
    setSavingRules(true);
    try {
      const res = await fetch(`${API}/api/rules`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(reset ? { reset: true } : rulesDraft),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update rules');
      setRules(data);
      setRulesDraft(data);
      await fetchData();
      setFeedback({
        text: reset ? 'Automation rules restored to recommended defaults.' : 'Business rules and SLA targets saved.',
        type: 'success',
      });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingRules(false);
    }
  }

  function toggleFlaggedCategory(category: string) {
    setRulesDraft((prev) => {
      const exists = prev.alwaysFlagCategories.includes(category);
      const next = exists
        ? prev.alwaysFlagCategories.filter((c) => c !== category)
        : [...prev.alwaysFlagCategories, category];
      return { ...prev, alwaysFlagCategories: next };
    });
  }

  function getSlaStatus(item: Inquiry) {
    return computeSlaBadge(item, rules);
  }

  function renderSlaBadge(item: Inquiry) {
    const sla = getSlaStatus(item);
    return (
      <span className={`sla-pill ${sla.state}`}>
        <Timer size={11} />
        <span>{sla.label}</span>
      </span>
    );
  }

  // Bulk Selection & Batch Actions
  function toggleSelectId(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  function toggleSelectAllVisible() {
    const visibleIds = displayedList.map((item) => item.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));
    if (allSelected) {
      setSelectedIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  }

  async function handleBulkAction(
    action: 'approve' | 'send' | 'assign' | 'archive' | 'restore' | 'macro' | 'tag' | 'snooze' | 'unsnooze' | 'triage',
    param?: string | { snoozeMinutes?: number; category?: string; priority?: 'high' | 'normal' },
  ) {
    const bulkPermMap: Record<typeof action, PermissionKey> = {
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
    if (!hasPerm(bulkPermMap[action])) {
      setFeedback({ text: `Your account does not have permission for bulk ${action}.`, type: 'error' });
      return;
    }
    if (selectedIds.length === 0) return;

    setBulkLoading(true);
    try {
      const payload: Record<string, unknown> = { ids: selectedIds, action };
      if (action === 'macro' && typeof param === 'string') payload.macroId = param;
      else if (action === 'tag' && typeof param === 'string') payload.tag = param;
      else if (action === 'snooze' && typeof param === 'object') payload.snoozeMinutes = param.snoozeMinutes || 60;
      else if (action === 'triage' && typeof param === 'object') {
        if (param.category) payload.category = param.category;
        if (param.priority) payload.priority = param.priority;
      } else if (typeof param === 'string') payload.assignee = param;

      const res = await fetch(`${API}/api/inquiries/bulk`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Bulk operation failed.');

      const verbMap: Record<string, string> = {
        approve: 'approved',
        send: 'dispatched',
        assign: typeof param === 'string' && param ? `assigned to ${param}` : 'unassigned',
        archive: 'archived',
        restore: 'restored',
        macro: 'updated via macro',
        tag: `tagged #${typeof param === 'string' ? param : ''}`,
        snooze: 'snoozed',
        unsnooze: 'woken from snooze',
        triage: 're-triaged',
      };
      const verb = verbMap[action] || action;
      setFeedback({
        text:
          data.processedCount > 0
            ? `Bulk ${action}: ${data.processedCount} ${data.processedCount === 1 ? 'item' : 'items'} ${verb}${data.skippedCount > 0 ? ` (${data.skippedCount} skipped)` : ''}.`
            : `No selected items were eligible to ${action}.`,
        type: data.processedCount > 0 ? 'success' : 'error',
      });
      setSelectedIds([]);
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setBulkLoading(false);
    }
  }

  // Webhook Helpers
  async function copyToClipboard(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      setFeedback({ text: 'Clipboard access blocked. Please copy manually.', type: 'error' });
    }
  }

  async function handleRotateWebhookToken() {
    if (!hasPerm('manageWebhooks')) {
      setFeedback({ text: 'Webhook management permission is required to rotate webhook secrets.', type: 'error' });
      return;
    }
    try {
      const res = await fetch(`${API}/api/webhooks/rotate`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not rotate token.');
      setWebhookInfo((prev) => ({ ...prev, token: data.token, isMasked: false }));
      setFeedback({ text: 'New webhook secret generated. Previous token is now invalid.', type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    }
  }

  async function handleSendTestWebhook() {
    if (!hasPerm('manageWebhooks')) {
      setFeedback({ text: 'Webhook management permission is required to run live token tests.', type: 'error' });
      return;
    }
    setTestingWebhook(true);
    try {
      const samplePayload = {
        name: 'Zapier Billing Hook',
        email: 'billing-alerts@acme-corp.io',
        subject: 'Webhook: Subscription invoice payment retry failed',
        message: 'Automatic payment failed for Enterprise plan invoice #INV-9042. Customer requested billing team assistance asap.',
        channel: 'stripe_webhook',
      };
      const res = await fetch(`${API}/api/webhooks/incoming`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-token': webhookInfo.token,
        },
        body: JSON.stringify(samplePayload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Webhook test failed.');
      setFeedback({
        text: `Webhook delivered (201): Inquiry ${data.inquiryId.slice(0, 8)} triaged as ${data.category}.`,
        type: 'success',
      });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setTestingWebhook(false);
    }
  }

  async function handleCreateOutboundWebhook(e: React.FormEvent) {
    e.preventDefault();
    if (!hasPerm('manageWebhooks')) return;
    setSavingOutboundHook(true);
    setRevealedOutboundSecret(null);
    try {
      const res = await fetch(`${API}/api/outbound-webhooks`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(newOutboundHook),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not register outbound webhook.');
      setOutboundSubs(data.subscriptions || []);
      if (data.created?.signingSecret) setRevealedOutboundSecret(data.created.signingSecret);
      setNewOutboundHook({ name: '', url: '', signingSecret: '', events: ['inquiry.created', 'inquiry.sent'] });
      setFeedback({ text: 'Outbound HMAC webhook subscription saved.', type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingOutboundHook(false);
    }
  }

  async function handleToggleOutboundWebhook(id: string, enabled: boolean) {
    if (!hasPerm('manageWebhooks')) return;
    try {
      const res = await fetch(`${API}/api/outbound-webhooks/${id}`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ enabled }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update webhook.');
      setOutboundSubs(data);
      setFeedback({ text: `Outbound webhook ${enabled ? 'enabled' : 'paused'}.`, type: 'success' });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    }
  }

  async function handleDeleteOutboundWebhook(id: string) {
    if (!hasPerm('manageWebhooks')) return;
    try {
      const res = await fetch(`${API}/api/outbound-webhooks/${id}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not delete webhook.');
      setOutboundSubs(data);
      setFeedback({ text: 'Outbound webhook removed.', type: 'success' });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    }
  }

  async function handleTestOutboundWebhook(id: string) {
    if (!hasPerm('manageWebhooks')) return;
    setTestingOutboundId(id);
    try {
      const res = await fetch(`${API}/api/outbound-webhooks/${id}/test`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Test ping failed.');
      setOutboundDeliveries(data.recentDeliveries || []);
      setFeedback({
        text: data.delivery?.ok
          ? `Signed test event delivered (HTTP ${data.delivery.status}, ${data.delivery.latencyMs}ms).`
          : `Test ping returned ${data.delivery?.error || 'error'}.`,
        type: data.delivery?.ok ? 'success' : 'error',
      });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setTestingOutboundId(null);
    }
  }

  function handleStartEditOutboundWebhook(sub: (typeof outboundSubs)[number]) {
    setEditingOutboundId(sub.id);
    setOutboundDraft({ name: sub.name, url: sub.url, events: [...sub.events] });
  }

  async function handleSaveOutboundWebhookEdit(id: string) {
    if (!hasPerm('manageWebhooks')) return;
    setUpdatingOutboundId(id);
    try {
      const res = await fetch(`${API}/api/outbound-webhooks/${id}`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(outboundDraft),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not update webhook subscription.');
      setOutboundSubs(data);
      setEditingOutboundId(null);
      setFeedback({ text: 'Outbound webhook subscription updated.', type: 'success' });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setUpdatingOutboundId(null);
    }
  }

  async function handleRotateOutboundSecret(id: string) {
    if (!hasPerm('manageWebhooks')) return;
    setRotatingOutboundId(id);
    try {
      const res = await fetch(`${API}/api/outbound-webhooks/${id}/rotate-secret`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not rotate signing secret.');
      setOutboundSubs(data.subscriptions || []);
      if (data.signingSecret) setRevealedOutboundSecret(data.signingSecret);
      setFeedback({ text: 'New HMAC-SHA256 signing secret generated and active.', type: 'success' });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setRotatingOutboundId(null);
    }
  }

  async function handleRetryOutboundDelivery(logId: string) {
    if (!hasPerm('manageWebhooks')) return;
    setRetryingDeliveryId(logId);
    try {
      const res = await fetch(`${API}/api/outbound-webhooks/deliveries/${logId}/retry`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Delivery retry failed.');
      setOutboundDeliveries(data.recentDeliveries || []);
      setFeedback({
        text: data.delivery?.ok
          ? `Retry succeeded cleanly (HTTP ${data.delivery.status}, ${data.delivery.latencyMs}ms).`
          : `Retry failed (${data.delivery?.error || 'error'}).`,
        type: data.delivery?.ok ? 'success' : 'error',
      });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setRetryingDeliveryId(null);
    }
  }

  function getWebhookSnippet() {
    const tokenText = webhookInfo.isMasked ? 'YOUR_WEBHOOK_TOKEN' : webhookInfo.token;
    if (snippetMode === 'curl') {
      return `curl -X POST "${PUBLIC_API_URL}${webhookInfo.endpoint}" \\\n  -H "Content-Type: application/json" \\\n  -H "x-webhook-token: ${tokenText}" \\\n  -d '{"name":"Ada Lovelace","email":"ada@analytical.io","subject":"Billing invoice question","message":"Please verify our March enterprise invoice total.","channel":"email"}'`;
    }
    return `await fetch("${PUBLIC_API_URL}${webhookInfo.endpoint}", {\n  method: "POST",\n  headers: {\n    "Content-Type": "application/json",\n    "x-webhook-token": "${tokenText}"\n  },\n  body: JSON.stringify({\n    name: "Ada Lovelace",\n    email: "ada@analytical.io",\n    subject: "Billing invoice question",\n    message: "Please verify our March enterprise invoice total.",\n    channel: "email"\n  })\n});`;
  }

  async function handleToggleArchive(id: string, archived: boolean) {
    if (!hasPerm('archiveTickets')) {
      setFeedback({ text: 'Archive permission is restricted for your account.', type: 'error' });
      return;
    }
    try {
      const res = await fetch(`${API}/api/inquiries/${id}/archive`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ archived }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Could not update archive status.');
      }
      setFeedback({
        text: archived ? 'Ticket moved to Archived view.' : 'Ticket restored to active stream.',
        type: 'success',
      });
      setSelectedIds((prev) => prev.filter((item) => item !== id));
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    }
  }

  async function handleMergeTicket(targetId: string, sourceId: string) {
    if (!hasPerm('editDrafts')) {
      setFeedback({ text: 'Editing permission is required to merge tickets.', type: 'error' });
      return;
    }
    if (!sourceId || sourceId === targetId) return;
    setMergingTargetId(targetId);
    try {
      const res = await fetch(`${API}/api/inquiries/${targetId}/merge`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ sourceId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not merge duplicate ticket.');
      setSelectedIds((prev) => prev.filter((id) => id !== sourceId));
      setFeedback({
        text: `Merged duplicate #${sourceId.slice(0, 8)} into #${targetId.slice(0, 8)}.`,
        type: 'success',
      });
      await fetchData(true);
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setMergingTargetId(null);
    }
  }

  // CRM Contact Profile Update
  function startEditingContact(c: Contact) {
    if (!hasPerm('editContacts')) {
      setFeedback({ text: 'CRM editing permission is restricted for your account.', type: 'error' });
      return;
    }
    setEditingContactId(c.id);
    setContactDraft({
      tier: c.tier || 'standard',
      company: c.company || '',
      notes: c.notes || '',
    });
  }

  async function handleSaveContact(id: string) {
    if (!hasPerm('editContacts')) return;
    setSavingContact(true);
    try {
      const res = await fetch(`${API}/api/contacts/${id}`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(contactDraft),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update CRM profile.');
      setEditingContactId(null);
      setFeedback({
        text: `Updated ${data.name} (${(data.tier || 'standard').toUpperCase()} tier).`,
        type: 'success',
      });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingContact(false);
    }
  }

  async function handleCreateContact(e: React.FormEvent) {
    e.preventDefault();
    if (!hasPerm('editContacts')) return;
    setCreatingContact(true);
    try {
      const res = await fetch(`${API}/api/contacts`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(newContactForm),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not create CRM contact.');
      setNewContactForm({ name: '', email: '', tier: 'standard', company: '', notes: '' });
      setFeedback({ text: `Added ${data.name} to CRM directory.`, type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setCreatingContact(false);
    }
  }

  // Quick Response Templates CRUD
  async function handleCreateTemplate(e: React.FormEvent) {
    e.preventDefault();
    if (!hasPerm('editDrafts')) {
      setFeedback({ text: 'Template creation permission is restricted for your account.', type: 'error' });
      return;
    }
    setSavingTemplate(true);
    try {
      const res = await fetch(`${API}/api/templates`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(newTemplate),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create template.');
      setTemplates(data);
      setNewTemplate({ name: '', category: 'general', text: '' });
      setFeedback({ text: 'Quick response template saved for the whole team.', type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingTemplate(false);
    }
  }

  async function handleDeleteTemplate(id: string) {
    if (!hasPerm('manageRules')) {
      setFeedback({ text: 'Rule management permission is required to delete templates.', type: 'error' });
      return;
    }
    try {
      const res = await fetch(`${API}/api/templates/${id}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not delete template.');
      setTemplates(data);
      setFeedback({ text: 'Response template removed.', type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    }
  }

  function handleStartEditTemplate(tmpl: ResponseTemplate) {
    setEditingTemplateId(tmpl.id);
    setTemplateDraft({
      name: tmpl.name,
      category: tmpl.category || 'general',
      text: tmpl.text,
    });
  }

  async function handleSaveTemplateEdit(id: string) {
    if (!hasPerm('editDrafts')) return;
    setUpdatingTemplate(true);
    try {
      const res = await fetch(`${API}/api/templates/${id}`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(templateDraft),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not update response template.');
      setTemplates(data);
      setEditingTemplateId(null);
      setFeedback({ text: 'Quick response template updated.', type: 'success' });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setUpdatingTemplate(false);
    }
  }

  // Knowledge Base CRUD (Policy Grounding for AI Drafts)
  async function handleCreateKnowledge(e: React.FormEvent) {
    e.preventDefault();
    if (!hasPerm('editDrafts')) {
      setFeedback({ text: 'Draft permission is required to add Knowledge Base policies.', type: 'error' });
      return;
    }
    const keywords = newKnowledge.keywordsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    setSavingKnowledge(true);
    try {
      const res = await fetch(`${API}/api/knowledge`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({
          title: newKnowledge.title,
          category: newKnowledge.category,
          keywords,
          content: newKnowledge.content,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save knowledge policy.');
      setKnowledgeArticles(data);
      setNewKnowledge({ title: '', category: 'general', keywordsText: '', content: '' });
      setFeedback({ text: 'Knowledge Base policy saved and indexed for AI drafting.', type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingKnowledge(false);
    }
  }

  async function handleDeleteKnowledge(id: string) {
    if (!hasPerm('manageRules')) {
      setFeedback({ text: 'Rule management permission is required to delete Knowledge Base articles.', type: 'error' });
      return;
    }
    try {
      const res = await fetch(`${API}/api/knowledge/${id}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not delete knowledge article.');
      setKnowledgeArticles(data);
      setFeedback({ text: 'Knowledge Base policy removed.', type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    }
  }

  function handleStartEditKnowledge(article: KnowledgeArticle) {
    setEditingKnowledgeId(article.id);
    setKnowledgeDraft({
      title: article.title,
      category: article.category || 'general',
      keywordsText: (article.keywords || []).join(', '),
      content: article.content,
    });
  }

  async function handleSaveKnowledgeEdit(id: string) {
    if (!hasPerm('editDrafts')) return;
    const keywords = knowledgeDraft.keywordsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    setUpdatingKnowledge(true);
    try {
      const res = await fetch(`${API}/api/knowledge/${id}`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({
          title: knowledgeDraft.title,
          category: knowledgeDraft.category,
          keywords,
          content: knowledgeDraft.content,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not update knowledge policy.');
      setKnowledgeArticles(data);
      setEditingKnowledgeId(null);
      setFeedback({ text: 'Knowledge Base policy updated cleanly.', type: 'success' });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setUpdatingKnowledge(false);
    }
  }

  async function handleToggleTicketActivity(id: string, forceRefresh = false) {
    const currentlyOpen = Boolean(activityOpenByTicket[id]);
    if (!forceRefresh && currentlyOpen) {
      setActivityOpenByTicket((prev) => ({ ...prev, [id]: false }));
      return;
    }
    setActivityOpenByTicket((prev) => ({ ...prev, [id]: true }));
    setLoadingActivityId(id);
    try {
      const res = await fetch(`${API}/api/inquiries/${id}/activity`, { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not load ticket activity history.');
      setActivityByTicket((prev) => ({ ...prev, [id]: data.events || [] }));
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setLoadingActivityId(null);
    }
  }

  // Conditional Playbooks CRUD
  async function handleCreatePlaybook(e: React.FormEvent) {
    e.preventDefault();
    if (!hasPerm('manageRules')) {
      setFeedback({ text: 'Rule management permission is required to create playbooks.', type: 'error' });
      return;
    }
    setSavingPlaybook(true);
    try {
      const res = await fetch(`${API}/api/playbooks`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({
          name: newPlaybook.name,
          enabled: true,
          matchField: newPlaybook.matchField,
          matchOperator: newPlaybook.matchOperator,
          matchValue: newPlaybook.matchValue,
          actions: {
            setPriority: newPlaybook.setPriority,
            forceApproval: newPlaybook.forceApproval,
            assignTo: newPlaybook.assignTo,
            upgradeContactTier: newPlaybook.upgradeContactTier,
            addNote: newPlaybook.addNote,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create playbook.');
      setPlaybooks(data);
      setNewPlaybook({
        name: '',
        matchField: 'text',
        matchOperator: 'contains',
        matchValue: '',
        setPriority: 'high',
        forceApproval: true,
        assignTo: '',
        upgradeContactTier: '',
        addNote: '',
      });
      setFeedback({ text: 'Conditional automation playbook activated.', type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingPlaybook(false);
    }
  }

  async function handleTogglePlaybook(id: string, enabled: boolean) {
    if (!hasPerm('manageRules')) return;
    try {
      const res = await fetch(`${API}/api/playbooks/${id}`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ enabled }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not toggle playbook.');
      setPlaybooks(data);
      setFeedback({ text: `Playbook ${enabled ? 'enabled' : 'paused'}.`, type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    }
  }

  async function handleDeletePlaybook(id: string) {
    if (!hasPerm('manageRules')) return;
    try {
      const res = await fetch(`${API}/api/playbooks/${id}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not delete playbook.');
      setPlaybooks(data);
      setFeedback({ text: 'Automation playbook removed.', type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    }
  }

  function handleStartEditPlaybook(pb: AutomationPlaybook) {
    setEditingPlaybookId(pb.id);
    setPlaybookDraft({
      name: pb.name,
      matchField: pb.matchField,
      matchOperator: pb.matchOperator,
      matchValue: pb.matchValue,
      setPriority: pb.actions.setPriority || '',
      forceApproval: Boolean(pb.actions.forceApproval),
      assignTo: pb.actions.assignTo || '',
      upgradeContactTier: pb.actions.upgradeContactTier || '',
      addNote: pb.actions.addNote || '',
    });
  }

  async function handleSavePlaybookEdit(id: string) {
    if (!hasPerm('manageRules')) return;
    setUpdatingPlaybook(true);
    try {
      const res = await fetch(`${API}/api/playbooks/${id}`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({
          name: playbookDraft.name,
          matchField: playbookDraft.matchField,
          matchOperator: playbookDraft.matchOperator,
          matchValue: playbookDraft.matchValue,
          actions: {
            setPriority: playbookDraft.setPriority,
            forceApproval: playbookDraft.forceApproval,
            assignTo: playbookDraft.assignTo,
            upgradeContactTier: playbookDraft.upgradeContactTier,
            addNote: playbookDraft.addNote,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not update playbook.');
      setPlaybooks(data);
      setEditingPlaybookId(null);
      setFeedback({ text: 'Automation playbook updated cleanly.', type: 'success' });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setUpdatingPlaybook(false);
    }
  }

  async function handleRunPlaybookSimulation(e?: React.FormEvent) {
    e?.preventDefault();
    if (!hasPerm('manageRules')) return;
    setRunningSim(true);
    try {
      const res = await fetch(`${API}/api/playbooks/simulate`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(simForm),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not run playbook simulation.');
      setSimResult(data);
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setRunningSim(false);
    }
  }

  // One-Click Support Macros CRUD & Execution
  async function handleCreateMacro(e: React.FormEvent) {
    e.preventDefault();
    if (!hasPerm('manageRules')) return;
    setSavingMacro(true);
    try {
      const res = await fetch(`${API}/api/macros`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(newMacro),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create macro.');
      setMacros(data);
      setNewMacro({ name: '', description: '', replyTemplate: '', assignTo: '', addNote: '', action: 'none' });
      setFeedback({ text: 'One-click support macro saved.', type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingMacro(false);
    }
  }

  async function handleDeleteMacro(id: string) {
    if (!hasPerm('manageRules')) return;
    try {
      const res = await fetch(`${API}/api/macros/${id}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not delete macro.');
      setMacros(data);
      setFeedback({ text: 'Support macro deleted.', type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    }
  }

  function handleStartEditMacro(m: (typeof macros)[number]) {
    setEditingMacroId(m.id);
    setMacroDraft({
      name: m.name,
      description: m.description || '',
      replyTemplate: m.replyTemplate || '',
      assignTo: m.assignTo || '',
      addNote: m.addNote || '',
      action: m.action,
    });
  }

  async function handleSaveMacroEdit(id: string) {
    if (!hasPerm('manageRules')) return;
    setUpdatingMacro(true);
    try {
      const res = await fetch(`${API}/api/macros/${id}`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(macroDraft),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not update support macro.');
      setMacros(data);
      setEditingMacroId(null);
      setFeedback({ text: 'Support macro updated cleanly.', type: 'success' });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setUpdatingMacro(false);
    }
  }

  async function handleRunMacro(inquiryId: string, macroId: string) {
    if (!hasPerm('editDrafts') || !macroId) return;
    setRunningMacroFor(inquiryId);
    try {
      const res = await fetch(`${API}/api/inquiries/${inquiryId}/run-macro`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ macroId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not run support macro.');
      setFeedback({ text: `Executed macro "${data.macro?.name || 'Action bundle'}" cleanly.`, type: 'success' });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setRunningMacroFor(null);
    }
  }

  // Ticket Ownership & Internal Team Notes
  async function handleAssignTicket(id: string, assignee: string) {
    if (!hasPerm('assignTickets')) {
      setFeedback({ text: 'Ticket assignment permission is restricted for your account.', type: 'error' });
      return;
    }
    try {
      const res = await fetch(`${API}/api/inquiries/${id}/assign`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ assignee }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update ticket owner.');
      setFeedback({
        text: assignee ? `Ticket assigned to ${assignee}.` : 'Ticket returned to unassigned pool.',
        type: 'success',
      });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    }
  }

  async function handleAddNote(id: string) {
    if (!hasPerm('editDrafts')) {
      setFeedback({ text: 'Internal note permission is restricted for your account.', type: 'error' });
      return;
    }
    const text = (noteTextById[id] || '').trim();
    if (text.length < 2) return;

    setSavingNoteId(id);
    try {
      const res = await fetch(`${API}/api/inquiries/${id}/notes`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ text }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save internal note.');
      setNoteTextById((prev) => ({ ...prev, [id]: '' }));
      const notified = data?.notes?.[0]?.mentions;
      setFeedback({
        text: notified?.length
          ? `Internal note saved & @mentioned ${notified.join(', ')}.`
          : 'Internal team note added (private to operators).',
        type: 'success',
      });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingNoteId(null);
    }
  }

  async function handleAddChecklistItem(id: string) {
    if (!hasPerm('editDrafts')) return;
    const text = (checklistTextById[id] || '').trim();
    if (text.length < 2) return;
    setSavingChecklistId(id);
    try {
      const res = await fetch(`${API}/api/inquiries/${id}/checklist`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ text }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not add checklist step.');
      setInquiries((prev) => prev.map((inq) => (inq.id === id ? data : inq)));
      setChecklistTextById((prev) => ({ ...prev, [id]: '' }));
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingChecklistId(null);
    }
  }

  async function handleToggleChecklistItem(id: string, itemId: string, done: boolean) {
    if (!hasPerm('editDrafts')) return;
    try {
      const res = await fetch(`${API}/api/inquiries/${id}/checklist/${itemId}`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ done }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not update checklist step.');
      setInquiries((prev) => prev.map((inq) => (inq.id === id ? data : inq)));
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    }
  }

  async function handleRemoveChecklistItem(id: string, itemId: string) {
    if (!hasPerm('editDrafts')) return;
    try {
      const res = await fetch(`${API}/api/inquiries/${id}/checklist/${itemId}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not remove checklist step.');
      setInquiries((prev) => prev.map((inq) => (inq.id === id ? data : inq)));
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    }
  }

  async function handleTriageOverride(id: string, patch: { category?: string; priority?: 'high' | 'normal' }) {
    if (!hasPerm('editDrafts')) return;
    setSavingTriageId(id);
    try {
      const res = await fetch(`${API}/api/inquiries/${id}/triage`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not update ticket triage.');
      setInquiries((prev) => prev.map((inq) => (inq.id === id ? data : inq)));
      setFeedback({
        text: `Updated triage to ${data.classification.category} · ${data.classification.priority} priority (SLA recalculated).`,
        type: 'success',
      });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingTriageId(null);
    }
  }

  async function handleUpdateInquiryTags(id: string, nextTags: string[]) {
    if (!hasPerm('editDrafts')) return;
    setSavingTagsId(id);
    try {
      const res = await fetch(`${API}/api/inquiries/${id}/tags`, {
        method: 'PATCH',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ tags: nextTags }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not update ticket tags.');
      setInquiries((prev) => prev.map((inq) => (inq.id === id ? data : inq)));
      setTagInputById((prev) => ({ ...prev, [id]: '' }));
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingTagsId(null);
    }
  }

  async function handleSnoozeTicket(id: string, minutes: number) {
    if (!hasPerm('editDrafts')) return;
    setSnoozingId(id);
    try {
      const reason = (snoozeReasonById[id] || '').trim();
      const res = await fetch(`${API}/api/inquiries/${id}/snooze`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ minutes, reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not snooze ticket.');
      setInquiries((prev) => prev.map((inq) => (inq.id === id ? data : inq)));
      setSnoozeReasonById((prev) => ({ ...prev, [id]: '' }));
      setFeedback({
        text: `Ticket snoozed for ${minutes >= 60 ? `${Math.round(minutes / 60)}h` : `${minutes}m`}.`,
        type: 'success',
      });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSnoozingId(null);
    }
  }

  async function handleWakeTicket(id: string) {
    if (!hasPerm('editDrafts')) return;
    setSnoozingId(id);
    try {
      const res = await fetch(`${API}/api/inquiries/${id}/snooze`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not wake snoozed ticket.');
      setInquiries((prev) => prev.map((inq) => (inq.id === id ? data : inq)));
      setFeedback({ text: 'Ticket woken and returned to active triage.', type: 'success' });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSnoozingId(null);
    }
  }

  async function handleLogCustomerReply(id: string) {
    if (!hasPerm('createInquiries')) {
      setFeedback({ text: 'Permission to log follow-up replies is restricted.', type: 'error' });
      return;
    }
    const message = (replyTextById[id] || '').trim();
    if (message.length < 2) return;

    setSavingReplyId(id);
    try {
      const res = await fetch(`${API}/api/inquiries/${id}/reply`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify({ message }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not log customer follow-up reply.');
      setReplyTextById((prev) => ({ ...prev, [id]: '' }));
      setFeedback({
        text: `Follow-up reply logged (${data.thread?.length || 2} turns). Fresh AI draft generated!`,
        type: 'success',
      });
      await fetchData();
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setSavingReplyId(null);
    }
  }

  async function downloadCsvFromEndpoint(endpoint: string, fallbackFilename: string) {
    if (!hasPerm('exportCsv')) {
      setFeedback({ text: 'CSV export permission is restricted for your account.', type: 'error' });
      return;
    }
    try {
      const token = authToken || (typeof window !== 'undefined' ? localStorage.getItem(TOKEN_STORAGE_KEY) || '' : '');
      const res = await fetch(`${API}${endpoint}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'CSV export failed.');
      }
      const csvText = await res.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', fallbackFilename);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setFeedback({ text: `Downloaded ${fallbackFilename} (audit logged).`, type: 'success' });
    } catch (err) {
      setFeedback({ text: (err as Error).message, type: 'error' });
    }
  }

  // Export Inquiries CSV (RBAC-scoped & formula-safe backend export)
  function handleExportCSV() {
    if (displayedList.length === 0) return;
    const params = new URLSearchParams();
    if (activeTab === 'archived') params.set('includeArchived', 'true');
    if (selectedStatus !== 'all') params.set('status', selectedStatus);
    if (selectedCategory !== 'all') params.set('category', selectedCategory);
    if (selectedOwner !== 'all') params.set('owner', selectedOwner);
    if (selectedTag !== 'all') params.set('tag', selectedTag);
    if (searchQuery.trim()) params.set('q', searchQuery.trim());
    const qs = params.toString();
    void downloadCsvFromEndpoint(
      `/api/export/inquiries.csv${qs ? `?${qs}` : ''}`,
      `flowpilot_inquiries_${new Date().toISOString().slice(0, 10)}.csv`,
    );
  }

  async function handleCopyTicketBriefing(item: Inquiry) {
    const md = buildTicketBriefingMarkdown(item, rules);
    try {
      await navigator.clipboard.writeText(md);
      setFeedback({ text: `Copied case briefing for #${item.id.slice(0, 8)} to clipboard.`, type: 'success' });
    } catch {
      setFeedback({ text: `Prepared case briefing for #${item.id.slice(0, 8)}.`, type: 'success' });
    }
  }

  // Filtered Audit Logs & CSV Export
  const filteredAuditLogs = useMemo(
    () =>
      filterAuditLogsList(auditLogs, {
        group: auditGroupFilter,
        role: auditRoleFilter,
        query: auditSearch,
        fromDate: auditFromDate,
        toDate: auditToDate,
      }),
    [auditLogs, auditGroupFilter, auditRoleFilter, auditSearch, auditFromDate, auditToDate],
  );

  function handleExportAuditCSV() {
    if (filteredAuditLogs.length === 0) return;
    const params = new URLSearchParams();
    if (auditRoleFilter !== 'all') params.set('role', auditRoleFilter);
    if (auditSearch.trim()) params.set('q', auditSearch.trim());
    if (auditFromDate) params.set('from', auditFromDate);
    if (auditToDate) params.set('to', auditToDate);
    const qs = params.toString();
    void downloadCsvFromEndpoint(
      `/api/export/audit.csv${qs ? `?${qs}` : ''}`,
      `flowpilot_audit_${new Date().toISOString().slice(0, 10)}.csv`,
    );
  }

  async function handleMarkNotificationsRead(ids?: string[], all = false) {
    try {
      const res = await fetch(`${API}/api/notifications/read`, {
        method: 'POST',
        headers: authHeaders(undefined, true),
        body: JSON.stringify(all ? { all: true } : { ids: ids || [] }),
      });
      if (!res.ok) return;
      const data = await res.json();
      setNotifications(data.items || []);
      setUnreadNotifCount(data.unreadCount || 0);
    } catch {
      // ignore transient network errors on notification read ack
    }
  }

  function handleOpenNotification(n: { id: string; inquiryId: string | null; read: boolean }) {
    if (!n.read) void handleMarkNotificationsRead([n.id], false);
    if (n.inquiryId) {
      setActiveTab('inquiries');
      setSelectedContactEmail(null);
      setQuickView('all');
      setExpandedId(n.inquiryId);
      setNotifPanelOpen(false);
    }
  }

  const uniqueTags = useMemo(() => collectUniqueTags(inquiries), [inquiries]);

  // Filter & Search Logic
  const displayedList = useMemo(() => {
    const baseFiltered = filterInquiriesList(inquiries, {
      activeTab,
      selectedContactEmail,
      selectedStatus,
      selectedCategory,
      selectedOwner,
      selectedTag,
      searchQuery,
    });
    return applyQuickViewPreset(baseFiltered, quickView, currentUser?.name || '', rules);
  }, [
    inquiries,
    activeTab,
    selectedContactEmail,
    selectedStatus,
    selectedCategory,
    selectedOwner,
    selectedTag,
    searchQuery,
    quickView,
    currentUser?.name,
    rules,
  ]);

  // Keyboard Ticket Triage Navigation ([ / ] Prev/Next Ticket)
  useEffect(() => {
    if (!currentUser) return;
    function onTicketNavKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || paletteOpen || shortcutsOpen) return;
      if (e.key === ']' || e.key === '[') {
        if (displayedList.length === 0) return;
        e.preventDefault();
        const curIdx = displayedList.findIndex((item) => item.id === expandedId);
        const nextIdx =
          e.key === ']'
            ? curIdx < 0
              ? 0
              : Math.min(displayedList.length - 1, curIdx + 1)
            : curIdx <= 0
            ? 0
            : curIdx - 1;
        setExpandedId(displayedList[nextIdx].id);
      }
    }
    window.addEventListener('keydown', onTicketNavKey);
    return () => window.removeEventListener('keydown', onTicketNavKey);
  }, [currentUser, paletteOpen, shortcutsOpen, displayedList, expandedId]);

  // Analytics Computation
  const analyticsData = useMemo(() => computeAnalyticsSummary(inquiries, rules), [inquiries, rules]);
  const agentLeaderboard = useMemo(
    () => computeAgentLeaderboard(inquiries, rules, teamMembers.map((m) => m.name)),
    [inquiries, rules, teamMembers]
  );

  // Channel Icon helper
  function renderChannelBadge(channel?: ChannelType) {
    switch (channel) {
      case 'email':
        return (
          <span className="channel-badge email">
            <Mail size={12} />
            <span>Gmail Sync</span>
          </span>
        );
      case 'whatsapp':
        return (
          <span className="channel-badge whatsapp">
            <MessageSquare size={12} />
            <span>WhatsApp</span>
          </span>
        );
      case 'stripe_webhook':
        return (
          <span className="channel-badge stripe">
            <Zap size={12} />
            <span>Stripe Webhook</span>
          </span>
        );
      default:
        return (
          <span className="channel-badge web">
            <Globe size={12} />
            <span>Web Form</span>
          </span>
        );
    }
  }

  async function handlePortalSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPortalSubmitting(true);
    setPortalFeedback(null);
    try {
      const res = await fetch(`${API}/api/public/inquiries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(portalForm),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not submit support request.');
      setPortalTicket(data);
      setPortalLookup({ email: portalForm.email, ref: data.refId });
      setPortalForm({ name: '', email: '', subject: '', message: '' });
      setPortalFeedback({
        text: `Request received! Your tracking reference is #${data.refId} (${data.slaTargetHours || 24}h SLA target).`,
        type: 'success',
      });
    } catch (err) {
      setPortalFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setPortalSubmitting(false);
    }
  }

  async function handlePortalLookup(e: React.FormEvent) {
    e.preventDefault();
    setPortalLookingUp(true);
    setPortalFeedback(null);
    try {
      const params = new URLSearchParams({
        email: portalLookup.email.trim(),
        ref: portalLookup.ref.trim(),
      });
      const res = await fetch(`${API}/api/public/tickets/lookup?${params.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Ticket not found.');
      setPortalTicket(data);
    } catch (err) {
      setPortalTicket(null);
      setPortalFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setPortalLookingUp(false);
    }
  }

  async function handlePortalReply(e: React.FormEvent) {
    e.preventDefault();
    if (!portalTicket || portalReplyText.trim().length < 2) return;
    setPortalReplying(true);
    setPortalFeedback(null);
    try {
      const res = await fetch(`${API}/api/public/tickets/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: portalLookup.email.trim(),
          ref: portalTicket.refId,
          message: portalReplyText.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not send reply.');
      setPortalTicket(data);
      setPortalReplyText('');
      setPortalFeedback({ text: 'Your follow-up reply has been sent to the support team.', type: 'success' });
    } catch (err) {
      setPortalFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setPortalReplying(false);
    }
  }

  async function handlePortalRate(e: React.FormEvent) {
    e.preventDefault();
    if (!portalTicket) return;
    setPortalRatingSubmitting(true);
    setPortalFeedback(null);
    try {
      const res = await fetch(`${API}/api/public/tickets/rate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: portalLookup.email.trim(),
          ref: portalTicket.refId,
          rating: portalRatingScore,
          comment: portalRatingComment.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save satisfaction rating.');
      setPortalTicket(data);
      setPortalRatingComment('');
      setPortalFeedback({ text: `Thank you for rating this support experience ${portalRatingScore}/5!`, type: 'success' });
    } catch (err) {
      setPortalFeedback({ text: (err as Error).message, type: 'error' });
    } finally {
      setPortalRatingSubmitting(false);
    }
  }

  if (authChecking) {
    return (
      <div className="login-shell">
        <div className="login-card">
          <div className="login-brand">
            <div className="brand-badge">
              <Sparkles size={20} />
            </div>
            <div>
              <h2>FlowPilot</h2>
              <span>Verifying active session...</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!currentUser && portalMode) {
    return (
      <div className="portal-shell">
        <div className="portal-container">
          <header className="portal-header">
            <div className="login-brand" style={{ marginBottom: 0 }}>
              <div className="brand-badge">
                <Globe size={20} />
              </div>
              <div>
                <h2>FlowPilot Help Center</h2>
                <span>Submit Support Requests &amp; Track Live Ticket Updates</span>
              </div>
            </div>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setPortalMode(false);
                setPortalFeedback(null);
              }}
            >
              <LogIn size={15} />
              <span>Staff Sign In</span>
            </button>
          </header>

          {portalFeedback && (
            <div className={`alert-banner ${portalFeedback.type}`} style={{ marginBottom: 16 }}>
              {portalFeedback.type === 'error' ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} />}
              <span>{portalFeedback.text}</span>
              <button onClick={() => setPortalFeedback(null)} className="alert-close">
                <X size={14} />
              </button>
            </div>
          )}

          <div className="portal-grid">
            <section className="card">
              <div className="card-header">
                <div>
                  <h2>Submit New Support Request</h2>
                  <p>Receive an instant reference code to track responses anytime.</p>
                </div>
              </div>
              <form onSubmit={handlePortalSubmit} className="inquiry-form">
                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="portal-name">Your Name</label>
                    <input
                      id="portal-name"
                      required
                      minLength={2}
                      placeholder="Alex Morgan"
                      value={portalForm.name}
                      onChange={(e) => setPortalForm({ ...portalForm, name: e.target.value })}
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="portal-email">Email Address</label>
                    <input
                      id="portal-email"
                      type="email"
                      required
                      placeholder="alex@company.com"
                      value={portalForm.email}
                      onChange={(e) => setPortalForm({ ...portalForm, email: e.target.value })}
                    />
                  </div>
                </div>
                <div className="form-group">
                  <label htmlFor="portal-subject">Subject</label>
                  <input
                    id="portal-subject"
                    required
                    minLength={3}
                    placeholder="Brief summary of your question"
                    value={portalForm.subject}
                    onChange={(e) => setPortalForm({ ...portalForm, subject: e.target.value })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="portal-message">Details</label>
                  <textarea
                    id="portal-message"
                    required
                    minLength={10}
                    rows={4}
                    placeholder="Describe your request in detail..."
                    value={portalForm.message}
                    onChange={(e) => setPortalForm({ ...portalForm, message: e.target.value })}
                  />
                </div>
                {(() => {
                  const combined = `${portalForm.subject} ${portalForm.message}`.trim();
                  if (combined.length < 3) return null;
                  const suggestions = filterPublicHelpArticles(portalKnowledge, combined).slice(0, 3);
                  if (suggestions.length === 0) return null;
                  return (
                    <div className="portal-deflection-box">
                      <div className="portal-deflection-head">
                        <BookOpen size={14} />
                        <strong>Instant Help Center Answers</strong>
                      </div>
                      <div className="portal-deflection-list">
                        {suggestions.map((art) => (
                          <div key={art.id} className="portal-deflection-item">
                            <div className="template-row-head">
                              <strong>{art.title}</strong>
                              <span className="tag category">{art.category}</span>
                            </div>
                            <p>{art.content}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}
                <button type="submit" className="btn-primary" disabled={portalSubmitting}>
                  <Send size={15} />
                  <span>{portalSubmitting ? 'Submitting...' : 'Submit Request'}</span>
                </button>
              </form>
            </section>

            <section className="card">
              <div className="card-header">
                <div>
                  <h2>Track Existing Ticket</h2>
                  <p>Enter your email and 8-character ticket reference ID.</p>
                </div>
              </div>
              <form onSubmit={handlePortalLookup} className="inquiry-form">
                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="lookup-email">Email Address</label>
                    <input
                      id="lookup-email"
                      type="email"
                      required
                      placeholder="alex@company.com"
                      value={portalLookup.email}
                      onChange={(e) => setPortalLookup({ ...portalLookup, email: e.target.value })}
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="lookup-ref">Reference ID</label>
                    <input
                      id="lookup-ref"
                      required
                      minLength={4}
                      placeholder="e.g. a1b2c3d4"
                      value={portalLookup.ref}
                      onChange={(e) => setPortalLookup({ ...portalLookup, ref: e.target.value })}
                    />
                  </div>
                </div>
                <button type="submit" className="btn-secondary" disabled={portalLookingUp}>
                  <Search size={15} />
                  <span>{portalLookingUp ? 'Looking up...' : 'Check Ticket Status'}</span>
                </button>
              </form>

              {portalTicket && (
                <div className="thread-panel" style={{ marginTop: 18 }}>
                  <div className="inquiry-header" style={{ marginBottom: 10 }}>
                    <div>
                      <h4>
                        #{portalTicket.refId} · {portalTicket.subject}
                      </h4>
                      <span className="contact-info">
                        Category: {portalTicket.category.toUpperCase()} · Target SLA: {portalTicket.slaTargetHours || 24}h
                      </span>
                    </div>
                    <span className={`status-badge ${portalTicket.status}`}>
                      {portalTicket.status.replace('_', ' ')}
                    </span>
                  </div>

                  <div className="thread-timeline">
                    {portalTicket.thread.map((msg) => (
                      <div key={msg.id} className={`thread-bubble ${msg.sender}`}>
                        <div className="thread-bubble-meta">
                          <strong>{msg.sender === 'customer' ? 'You' : msg.author}</strong>
                          <span>{new Date(msg.at).toLocaleString()}</span>
                        </div>
                        <p>{msg.body}</p>
                      </div>
                    ))}
                  </div>

                  <form onSubmit={handlePortalReply} className="note-composer" style={{ marginTop: 12 }}>
                    <input
                      type="text"
                      required
                      minLength={2}
                      placeholder="Write a follow-up message..."
                      value={portalReplyText}
                      onChange={(e) => setPortalReplyText(e.target.value)}
                    />
                    <button type="submit" className="btn-add-note" disabled={portalReplying || portalReplyText.trim().length < 2}>
                      {portalReplying ? 'Sending...' : 'Send Reply'}
                    </button>
                  </form>

                  {(portalTicket.canRate || portalTicket.csat) && (
                    <div className="csat-box">
                      <div className="csat-box-header">
                        <strong>
                          <Star size={14} /> Customer Satisfaction (CSAT)
                        </strong>
                        {portalTicket.csat && (
                          <span className={`csat-pill ${portalTicket.csat.rating <= 2 ? 'low' : 'good'}`}>
                            Rated {portalTicket.csat.rating}/5 ★
                          </span>
                        )}
                      </div>
                      {portalTicket.csat ? (
                        <p className="contact-info" style={{ marginTop: 6 }}>
                          {portalTicket.csat.comment
                            ? `"${portalTicket.csat.comment}"`
                            : 'Feedback recorded — thank you for helping us improve.'}
                        </p>
                      ) : (
                        <form onSubmit={handlePortalRate} className="csat-form">
                          <div className="csat-stars" role="radiogroup" aria-label="Rate support quality">
                            {[1, 2, 3, 4, 5].map((star) => (
                              <button
                                key={star}
                                type="button"
                                className={`csat-star-btn ${portalRatingScore >= star ? 'selected' : ''}`}
                                onClick={() => setPortalRatingScore(star)}
                                aria-label={`Rate ${star} out of 5`}
                              >
                                ★
                              </button>
                            ))}
                            <span className="contact-info">{portalRatingScore}/5</span>
                          </div>
                          <div className="note-composer">
                            <input
                              type="text"
                              placeholder="Optional feedback about your resolution..."
                              value={portalRatingComment}
                              onChange={(e) => setPortalRatingComment(e.target.value)}
                            />
                            <button type="submit" className="btn-primary" disabled={portalRatingSubmitting}>
                              {portalRatingSubmitting ? 'Saving...' : 'Submit Rating'}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>

          {portalKnowledge.length > 0 && (
            <section className="card" style={{ marginTop: 20 }}>
              <div className="card-header space-between">
                <div>
                  <h2>Browse Help Center &amp; Policies</h2>
                  <p>Find immediate answers across billing, security, enterprise plans, and support SLAs.</p>
                </div>
                <div className="search-wrap" style={{ minWidth: 230 }}>
                  <Search size={14} />
                  <input
                    type="text"
                    aria-label="Search help articles"
                    placeholder="Search help topics..."
                    value={portalKbSearch}
                    onChange={(e) => setPortalKbSearch(e.target.value)}
                  />
                </div>
              </div>
              <div className="chip-group" style={{ marginBottom: 12 }}>
                {['all', 'billing', 'sales', 'support', 'account', 'general'].map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`chip ${portalKbCategory === cat ? 'active' : ''}`}
                    onClick={() => setPortalKbCategory(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>
              <div className="portal-kb-grid">
                {filterPublicHelpArticles(portalKnowledge, portalKbSearch, portalKbCategory).map((art) => (
                  <article key={art.id} className="portal-kb-card">
                    <div className="template-row-head">
                      <strong>{art.title}</strong>
                      <span className="tag category">{art.category}</span>
                    </div>
                    <p>{art.content}</p>
                    {art.keywords?.length > 0 && (
                      <div className="kb-keywords">
                        {art.keywords.slice(0, 5).map((kw) => (
                          <span key={kw} className="tag engine">
                            #{kw}
                          </span>
                        ))}
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <div className="login-shell">
        <div className="login-card">
          <div className="login-brand">
            <div className="brand-badge">
              <Sparkles size={20} />
            </div>
            <div>
              <h2>FlowPilot Operations</h2>
              <span>Role-Based Access &amp; AI Triage Workspace</span>
            </div>
          </div>

          <p className="login-subtitle">
            Sign in with your assigned work position. Employees only see tickets assigned to them unless an Admin grants broader access.
          </p>

          {loginError && (
            <div className="alert-banner error" style={{ marginBottom: 16 }}>
              <AlertTriangle size={16} />
              <span>{loginError}</span>
            </div>
          )}

          <form onSubmit={handleLoginSubmit} className="login-form">
            <div className="form-group">
              <label htmlFor="login-email">Work Email</label>
              <input
                id="login-email"
                type="email"
                required
                autoComplete="username"
                placeholder="name@flowpilot.ai"
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label htmlFor="login-password">Password</label>
              <div className="password-input-wrap">
                <input
                  id="login-password"
                  type={showLoginPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="password-toggle-btn"
                  onClick={() => setShowLoginPassword((prev) => !prev)}
                  aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                >
                  {showLoginPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </div>

            <button type="submit" className="btn-primary login-submit-btn" disabled={loginLoading}>
              <LogIn size={16} />
              <span>{loginLoading ? 'Signing in...' : 'Sign In'}</span>
            </button>
          </form>

          <p className="login-footer-note">
            Need access or higher permissions? Contact your Workspace Admin.
          </p>
          <div style={{ textAlign: 'center', marginTop: 12 }}>
            <button
              type="button"
              className="btn-secondary"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={() => {
                setPortalMode(true);
                setPortalFeedback(null);
              }}
            >
              <Globe size={15} />
              <span>Customer Support Portal &rarr;</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-container">
      {mobileMenuOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar Navigation */}
      <aside className={`sidebar ${mobileMenuOpen ? 'open' : ''}`}>
        <div className="brand">
          <div className="brand-badge">
            <Sparkles size={18} />
          </div>
          <div>
            <h3>FlowPilot</h3>
            <span>AI AUTOMATION</span>
          </div>
          <button
            type="button"
            className="mobile-close-btn"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="nav-links">
          <span className="nav-heading">WORKSPACE</span>

          <button
            className={`nav-item ${activeTab === 'inquiries' && !selectedContactEmail ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('inquiries');
              setSelectedContactEmail(null);
              setMobileMenuOpen(false);
            }}
          >
            <Inbox size={18} />
            <span>All Inquiries</span>
            <span className="badge">{metrics.total}</span>
          </button>

          <button
            className={`nav-item ${activeTab === 'approvals' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('approvals');
              setSelectedContactEmail(null);
              setMobileMenuOpen(false);
            }}
          >
            <Clock size={18} />
            <span>Approval Queue</span>
            {metrics.pending > 0 && <span className="badge warning">{metrics.pending}</span>}
          </button>

          <button
            className={`nav-item ${activeTab === 'archived' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('archived');
              setSelectedContactEmail(null);
              setMobileMenuOpen(false);
            }}
          >
            <Archive size={18} />
            <span>Archived</span>
            {(metrics.archived || 0) > 0 && <span className="badge">{metrics.archived}</span>}
          </button>

          {hasPerm('viewContacts') && (
            <button
              className={`nav-item ${activeTab === 'contacts' ? 'active' : ''}`}
              onClick={() => {
                setActiveTab('contacts');
                setMobileMenuOpen(false);
              }}
            >
              <Users size={18} />
              <span>CRM Contacts</span>
              <span className="badge">{contacts.length}</span>
            </button>
          )}

          {hasPerm('viewAnalytics') && (
            <button
              className={`nav-item ${activeTab === 'analytics' ? 'active' : ''}`}
              onClick={() => {
                setActiveTab('analytics');
                setSelectedContactEmail(null);
                setMobileMenuOpen(false);
              }}
            >
              <BarChart3 size={18} />
              <span>SLA Analytics</span>
            </button>
          )}

          {hasPerm('manageRules') && (
            <button
              className={`nav-item ${activeTab === 'rules' ? 'active' : ''}`}
              onClick={() => {
                setActiveTab('rules');
                setSelectedContactEmail(null);
                setMobileMenuOpen(false);
              }}
            >
              <SlidersHorizontal size={18} />
              <span>Rules &amp; SLA</span>
            </button>
          )}

          <button
            className={`nav-item ${activeTab === 'knowledge' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('knowledge');
              setSelectedContactEmail(null);
              setMobileMenuOpen(false);
            }}
          >
            <BookOpen size={18} />
            <span>Knowledge Base</span>
            <span className="badge">{knowledgeArticles.length}</span>
          </button>

          {(hasPerm('manageWebhooks') || hasPerm('viewAudit')) && (
            <button
              className={`nav-item ${activeTab === 'webhooks' ? 'active' : ''}`}
              onClick={() => {
                setActiveTab('webhooks');
                setSelectedContactEmail(null);
                setMobileMenuOpen(false);
              }}
            >
              <Terminal size={18} />
              <span>Webhooks</span>
              {webhookInfo.recentLogs.length > 0 && (
                <span className="badge">{webhookInfo.recentLogs.length}</span>
              )}
            </button>
          )}

          {hasPerm('viewAudit') && (
            <button
              className={`nav-item ${activeTab === 'audit' ? 'active' : ''}`}
              onClick={() => {
                setActiveTab('audit');
                setSelectedContactEmail(null);
                setMobileMenuOpen(false);
              }}
            >
              <ShieldCheck size={18} />
              <span>Audit Trail</span>
              <span className="badge">{auditLogs.length}</span>
            </button>
          )}

          {hasPerm('manageUsers') && (
            <button
              className={`nav-item ${activeTab === 'users' ? 'active' : ''}`}
              onClick={() => {
                setActiveTab('users');
                setSelectedContactEmail(null);
                setMobileMenuOpen(false);
              }}
            >
              <Shield size={18} />
              <span>Team &amp; Permissions</span>
              {managedUsers.length > 0 && <span className="badge">{managedUsers.length}</span>}
            </button>
          )}
        </nav>

        <div className="sidebar-footer">
          <div className="safety-note">
            <div className="safety-tag">HUMAN-IN-THE-LOOP</div>
            <p>Role-based review active. Supervisors gate final delivery.</p>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="main-content">
        {/* Top Header */}
        <header className="top-header">
          <div className="header-left">
            <button className="mobile-toggle" onClick={() => setMobileMenuOpen(!mobileMenuOpen)}>
              <Menu size={20} />
            </button>
            <div>
              <h1>Operations Command</h1>
              <p>Autonomous customer intake, AI response triage, and verified delivery.</p>
            </div>
          </div>
          <div className="header-actions">
            {/* Authenticated Session Pill + Logout */}
            <div className="user-session-pill">
              <UserCheck size={14} className="role-icon" />
              <div className="user-session-meta">
                <strong>{currentUser.name}</strong>
                <span>{currentUser.title || currentUser.role}</span>
              </div>
              <span className={`role-pill role-${currentUser.role}`}>{currentUser.role.toUpperCase()}</span>
            </div>

            <button
              type="button"
              className="btn-secondary cmd-palette-trigger"
              onClick={() => {
                setPaletteQuery('');
                setPaletteActiveIdx(0);
                setPaletteOpen(true);
              }}
              title="Quick Jump & Actions (Ctrl+K)"
            >
              <Search size={14} />
              <span>Quick Jump</span>
              <kbd className="kbd-hint">Ctrl+K</kbd>
            </button>

            <button
              type="button"
              className="btn-secondary"
              onClick={() => setShortcutsOpen(true)}
              title="Keyboard Triage Shortcuts (?)"
              aria-label="Keyboard Shortcuts"
            >
              <kbd className="kbd-hint">?</kbd>
            </button>

            {/* Real-time Operational Notification Bell */}
            <div className="notif-wrapper">
              <button
                type="button"
                className="btn-secondary notif-trigger"
                aria-label="Operational Notifications"
                onClick={() => setNotifPanelOpen((prev) => !prev)}
              >
                <Bell size={15} />
                {unreadNotifCount > 0 && <span className="notif-badge">{unreadNotifCount}</span>}
              </button>
              {notifPanelOpen && (
                <div className="notif-dropdown">
                  <div className="notif-dropdown-head">
                    <strong>Notifications ({unreadNotifCount} unread)</strong>
                    {unreadNotifCount > 0 && (
                      <button
                        type="button"
                        className="btn-link-sm"
                        onClick={() => void handleMarkNotificationsRead(undefined, true)}
                      >
                        Mark all read
                      </button>
                    )}
                  </div>
                  {notifications.length === 0 ? (
                    <p className="contact-info" style={{ padding: '12px 14px' }}>
                      No operational alerts right now.
                    </p>
                  ) : (
                    <div className="notif-list">
                      {notifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          className={`notif-item ${n.read ? 'read' : 'unread'} severity-${n.severity}`}
                          onClick={() => handleOpenNotification(n)}
                        >
                          <div className="notif-item-top">
                            <strong>{n.title}</strong>
                            <span>{new Date(n.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                          </div>
                          {n.body && <p>{n.body}</p>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {hasPerm('exportCsv') && (
              <button
                className="btn-secondary"
                onClick={handleExportCSV}
                title="Export current list to CSV"
              >
                <Download size={15} />
                <span>Export CSV</span>
              </button>
            )}
            <button className="btn-secondary" onClick={() => void fetchData(true)} disabled={loading}>
              <RefreshCw size={15} className={loading ? 'spin' : ''} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setPwdError(null);
                setPwdForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
                setChangePwdOpen(true);
              }}
              title="Change your password & inspect session"
            >
              <KeyRound size={15} />
              <span>Password</span>
            </button>
            <button
              type="button"
              className="btn-logout"
              onClick={() => void handleLogout()}
              title="Sign out of current account"
            >
              <LogOut size={15} />
              <span>Logout</span>
            </button>
            <div className="system-pill" title="Real-time server-sent event connection">
              <span className="dot" style={liveSyncState === 'live' ? undefined : { background: '#f59e0b' }}></span>
              {liveSyncState === 'live' ? 'Live Sync' : 'Reconnecting'}
            </div>
          </div>
        </header>

        {/* Global Feedback Banner */}
        {feedback && (
          <div className={`alert-banner ${feedback.type}`}>
            {feedback.type === 'error' ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} />}
            <span>{feedback.text}</span>
            <button onClick={() => setFeedback(null)} className="alert-close">
              <X size={14} />
            </button>
          </div>
        )}

        {/* Position / Data Scope Notice */}
        {(!hasPerm('viewAllTickets') || currentUser.role !== 'admin') && (
          <div className="role-notice">
            <Lock size={15} />
            <span>
              {!hasPerm('viewAllTickets')
                ? `Restricted Data Mode (${currentUser.name} · ${currentUser.role.toUpperCase()}): You can only view tickets assigned to you. Ask an Admin to grant extra permissions if needed.`
                : currentUser.role === 'auditor'
                ? 'Signed in as Compliance Auditor: Read-only access across tickets, CRM, and audit trail. Editing and dispatch are locked.'
                : `Signed in as ${currentUser.name} (${currentUser.role.toUpperCase()}): Active permissions enforced live by Admin policy.`}
            </span>
          </div>
        )}

        {/* Key Metrics */}
        <section className="metrics-grid">
          <div className="metric-card">
            <div className="metric-icon blue">
              <Inbox size={20} />
            </div>
            <div className="metric-data">
              <span className="label">Total Inquiries</span>
              <h2>{metrics.total}</h2>
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-icon amber">
              <Clock size={20} />
            </div>
            <div className="metric-data">
              <span className="label">Pending Approval</span>
              <h2>{metrics.pending}</h2>
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-icon green">
              <CheckCircle2 size={20} />
            </div>
            <div className="metric-data">
              <span className="label">Approved</span>
              <h2>{metrics.approved}</h2>
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-icon purple">
              <MailCheck size={20} />
            </div>
            <div className="metric-data">
              <span className="label">Sent to Customer</span>
              <h2>{metrics.sent || 0}</h2>
            </div>
          </div>
        </section>

        {/* VIEW 1: CONTACTS DIRECTORY */}
        {activeTab === 'contacts' ? (
          <section className="card full-width">
            <div className="card-header space-between">
              <div>
                <h2>CRM Customer Directory</h2>
                <p>Manage customer tiers (VIP tickets auto-escalate to high priority), companies, and notes.</p>
              </div>
              <span className="rule-value-pill">{contacts.length} Accounts</span>
            </div>

            {hasPerm('editContacts') && (
              <form onSubmit={handleCreateContact} className="create-user-panel" style={{ marginBottom: 16 }}>
                <h3>Add CRM Customer Account</h3>
                <div className="create-user-grid">
                  <div className="form-group">
                    <label htmlFor="new-crm-name">Customer Name</label>
                    <input
                      id="new-crm-name"
                      required
                      minLength={2}
                      placeholder="Jordan Mercer"
                      value={newContactForm.name}
                      onChange={(e) => setNewContactForm({ ...newContactForm, name: e.target.value })}
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="new-crm-email">Work Email</label>
                    <input
                      id="new-crm-email"
                      type="email"
                      required
                      placeholder="jordan@enterprise.co"
                      value={newContactForm.email}
                      onChange={(e) => setNewContactForm({ ...newContactForm, email: e.target.value })}
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="new-crm-tier">Account Tier</label>
                    <select
                      id="new-crm-tier"
                      value={newContactForm.tier}
                      onChange={(e) => setNewContactForm({ ...newContactForm, tier: e.target.value as ContactTier })}
                    >
                      <option value="standard">Standard</option>
                      <option value="enterprise">Enterprise</option>
                      <option value="vip">VIP (Auto-Escalate)</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="new-crm-company">Company (optional)</label>
                    <input
                      id="new-crm-company"
                      placeholder="Enterprise Corp"
                      value={newContactForm.company}
                      onChange={(e) => setNewContactForm({ ...newContactForm, company: e.target.value })}
                    />
                  </div>
                </div>
                <div className="form-group" style={{ marginTop: 8 }}>
                  <label htmlFor="new-crm-notes">Account Notes (optional)</label>
                  <input
                    id="new-crm-notes"
                    placeholder="Key stakeholder, onboarding plan, or SLA notes..."
                    value={newContactForm.notes}
                    onChange={(e) => setNewContactForm({ ...newContactForm, notes: e.target.value })}
                  />
                </div>
                <button type="submit" className="btn-primary rules-save-btn" disabled={creatingContact}>
                  <UserPlus size={14} />
                  <span>{creatingContact ? 'Adding...' : 'Add Customer Account'}</span>
                </button>
              </form>
            )}

            <div className="filter-toolbar" style={{ marginBottom: 16 }}>
              <div className="search-box">
                <Search size={15} />
                <input
                  type="text"
                  placeholder="Search contacts by name, email, or company..."
                  value={contactSearch}
                  onChange={(e) => setContactSearch(e.target.value)}
                />
                {contactSearch && (
                  <button className="search-clear" onClick={() => setContactSearch('')}>
                    <X size={13} />
                  </button>
                )}
              </div>
              <div className="chip-group">
                <span className="chip-label">Tier:</span>
                {['all', 'vip', 'enterprise', 'standard'].map((t) => (
                  <button
                    key={t}
                    className={`chip ${contactTierFilter === t ? 'active' : ''}`}
                    onClick={() => setContactTierFilter(t)}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            <div className="contacts-grid">
              {contacts
                .filter((c) => {
                  const tier = c.tier || 'standard';
                  if (contactTierFilter !== 'all' && tier !== contactTierFilter) return false;
                  if (contactSearch.trim()) {
                    const q = contactSearch.toLowerCase().trim();
                    return (
                      c.name.toLowerCase().includes(q) ||
                      c.email.toLowerCase().includes(q) ||
                      (c.company || '').toLowerCase().includes(q)
                    );
                  }
                  return true;
                })
                .map((c) => {
                  const health = computeContactHealthSummary(c.email, inquiries, rules);
                  const tier = c.tier || 'standard';
                  const isEditingProfile = editingContactId === c.id;
                  return (
                    <div className="contact-card" key={c.id}>
                      <div className="contact-avatar">{c.name.slice(0, 2).toUpperCase()}</div>
                      <div className="contact-details">
                        <div className="contact-head-row">
                          <h4>{c.name}</h4>
                          <span className={`tier-pill ${tier}`}>
                            {tier === 'vip' && <Crown size={11} />}
                            <span>{tier.toUpperCase()}</span>
                          </span>
                        </div>
                        <span className="contact-email">{c.email}</span>
                        {c.company && <span className="contact-company">{c.company}</span>}
                        {c.notes && <p className="contact-note-preview">{c.notes}</p>}
                        <div className="contact-meta">
                          <span>
                            {health.totalTickets} total · {health.openTickets} open
                          </span>
                          {health.breachedTickets > 0 && (
                            <span className="tag priority high">{health.breachedTickets} SLA breached</span>
                          )}
                          {health.avgCsat != null && (
                            <span className={`csat-pill ${health.avgCsat <= 2.5 ? 'low' : 'good'}`}>
                              ★ {health.avgCsat}/5 ({health.csatCount})
                            </span>
                          )}
                          <span>
                            {health.lastTicketAt
                              ? `Last ticket ${new Date(health.lastTicketAt).toLocaleDateString()}`
                              : `Added ${new Date(c.createdAt).toLocaleDateString()}`}
                          </span>
                        </div>
                      </div>

                      {isEditingProfile ? (
                        <div className="contact-editor">
                          <div className="form-group">
                            <label htmlFor={`tier-${c.id}`}>Account Tier</label>
                            <select
                              id={`tier-${c.id}`}
                              value={contactDraft.tier}
                              onChange={(e) => setContactDraft({ ...contactDraft, tier: e.target.value as ContactTier })}
                            >
                              <option value="standard">Standard</option>
                              <option value="enterprise">Enterprise</option>
                              <option value="vip">VIP (Auto-Escalate)</option>
                            </select>
                          </div>
                          <div className="form-group">
                            <label htmlFor={`comp-${c.id}`}>Company</label>
                            <input
                              id={`comp-${c.id}`}
                              placeholder="Company name"
                              value={contactDraft.company}
                              onChange={(e) => setContactDraft({ ...contactDraft, company: e.target.value })}
                            />
                          </div>
                          <div className="form-group">
                            <label htmlFor={`cnotes-${c.id}`}>Account Note</label>
                            <input
                              id={`cnotes-${c.id}`}
                              placeholder="Contract or VIP notes..."
                              value={contactDraft.notes}
                              onChange={(e) => setContactDraft({ ...contactDraft, notes: e.target.value })}
                            />
                          </div>
                          <div className="editor-actions">
                            <button
                              type="button"
                              className="btn-save-draft"
                              disabled={savingContact}
                              onClick={() => void handleSaveContact(c.id)}
                            >
                              <Save size={13} />
                              <span>{savingContact ? 'Saving...' : 'Save'}</span>
                            </button>
                            <button
                              type="button"
                              className="btn-cancel-draft"
                              onClick={() => setEditingContactId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="contact-card-actions">
                          {hasPerm('editContacts') && (
                            <button
                              type="button"
                              className="btn-edit-draft"
                              onClick={() => startEditingContact(c)}
                            >
                              <Edit3 size={13} />
                              <span>Edit Profile</span>
                            </button>
                          )}
                          <button
                            className="btn-view-history"
                            onClick={() => {
                              setSelectedContactEmail(c.email);
                              setActiveTab('inquiries');
                            }}
                          >
                            View Inquiries →
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          </section>
        ) : activeTab === 'analytics' ? (
          /* VIEW 2: OPERATIONS & SLA ANALYTICS */
          <div className="analytics-container">
            <div className="analytics-kpi-row">
              <div className="kpi-card">
                <div className="kpi-header">
                  <span>Human Escalation Rate</span>
                  <AlertOctagon size={16} className="text-amber" />
                </div>
                <h3>{analyticsData.escalationRate}%</h3>
                <p>Requests requiring manual supervisor sign-off</p>
              </div>

              <div className="kpi-card">
                <div className="kpi-header">
                  <span>High-Priority Volume</span>
                  <Activity size={16} className="text-danger" />
                </div>
                <h3>{analyticsData.highPriorityPct}%</h3>
                <p>Flagged as urgent, billing issues, or sensitive</p>
              </div>

              <div className="kpi-card">
                <div className="kpi-header">
                  <span>AI Confidence Score</span>
                  <TrendingUp size={16} className="text-primary" />
                </div>
                <h3>{analyticsData.avgConfidence}%</h3>
                <p>Average categorization certainty rating</p>
              </div>

              <div className="kpi-card">
                <div className="kpi-header">
                  <span>Delivery Success Rate</span>
                  <Percent size={16} className="text-success" />
                </div>
                <h3>{analyticsData.approvedTotal > 0 ? Math.round((analyticsData.sentTotal / analyticsData.approvedTotal) * 100) : 100}%</h3>
                <p>Approved responses dispatched ({analyticsData.slaBreachedCount} active SLA breaches)</p>
              </div>

              <div className="kpi-card">
                <div className="kpi-header">
                  <span>Customer CSAT Score</span>
                  <Star size={16} className="text-amber" />
                </div>
                <h3>{analyticsData.avgCsat != null ? `${analyticsData.avgCsat} / 5` : 'No ratings'}</h3>
                <p>
                  {analyticsData.csatCount > 0
                    ? `${analyticsData.positiveCsatPct}% positive (4–5★ across ${analyticsData.csatCount} rated)`
                    : 'Collected automatically via Customer Portal'}
                </p>
              </div>

              <div className="kpi-card">
                <div className="kpi-header">
                  <span>Avg Resolution Speed</span>
                  <Clock size={16} className="text-primary" />
                </div>
                <h3>{analyticsData.avgResolutionHours != null ? `${analyticsData.avgResolutionHours}h` : '—'}</h3>
                <p>Mean time from ticket creation to customer dispatch</p>
              </div>
            </div>

            <div className="analytics-charts-grid">
              {/* Category Breakdown */}
              <div className="card">
                <div className="card-header">
                  <h2>Inquiries by Category</h2>
                  <p>Distribution of incoming requests triaged by the engine.</p>
                </div>
                <div className="category-bars">
                  {analyticsData.categories.map((cat) => (
                    <div className="bar-row" key={cat.name}>
                      <div className="bar-meta">
                        <span className="bar-label">{cat.name.toUpperCase()}</span>
                        <span className="bar-count">{cat.count} ({cat.pct}%)</span>
                      </div>
                      <div className="bar-track">
                        <div className={`bar-fill cat-${cat.name}`} style={{ width: `${cat.pct}%` }}></div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Inbound Channels Breakdown */}
              <div className="card">
                <div className="card-header">
                  <h2>Inbound Channels</h2>
                  <p>Traffic distribution across connected ingestion pipelines.</p>
                </div>
                <div className="category-bars">
                  {analyticsData.channels.map((ch) => (
                    <div className="bar-row" key={ch.name}>
                      <div className="bar-meta">
                        <span className="bar-label">{ch.name.replaceAll('_', ' ').toUpperCase()}</span>
                        <span className="bar-count">{ch.count} ({ch.pct}%)</span>
                      </div>
                      <div className="bar-track">
                        <div className="bar-fill cat-general" style={{ width: `${ch.pct}%` }}></div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <h2>CSAT Rating Distribution</h2>
                  <p>Customer satisfaction breakdown across resolved support threads.</p>
                </div>
                <div className="category-bars">
                  {analyticsData.csatDistribution.map((bucket) => (
                    <div className="bar-row" key={bucket.stars}>
                      <div className="bar-meta">
                        <span className="bar-label">{bucket.stars} ★</span>
                        <span className="bar-count">{bucket.count} ({bucket.pct}%)</span>
                      </div>
                      <div className="bar-track">
                        <div
                          className={`bar-fill ${bucket.stars >= 4 ? 'cat-feature' : bucket.stars === 3 ? 'cat-general' : 'cat-bug'}`}
                          style={{ width: `${bucket.pct}%` }}
                        ></div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <h2>7-Day Volume &amp; Dispatch Trend</h2>
                  <p>Daily tickets received vs replies dispatched over the past week.</p>
                </div>
                <div className="category-bars">
                  {(() => {
                    const maxDaily = Math.max(
                      1,
                      ...analyticsData.dailyTrend.map((d) => Math.max(d.received, d.sent)),
                    );
                    return analyticsData.dailyTrend.map((day) => (
                      <div className="bar-row" key={day.date}>
                        <div className="bar-meta">
                          <span className="bar-label">{day.date.slice(5)}</span>
                          <span className="bar-count">
                            {day.received} in · {day.sent} sent
                          </span>
                        </div>
                        <div className="bar-track">
                          <div
                            className="bar-fill cat-feature"
                            style={{ width: `${Math.round((day.received / maxDaily) * 100)}%` }}
                          ></div>
                        </div>
                      </div>
                    ));
                  })()}
                </div>
              </div>
            </div>

            <div className="card full-width" style={{ marginTop: 20 }}>
              <div className="card-header space-between">
                <div>
                  <h2>SLA Breach Watchlist &amp; Alert Sweep</h2>
                  <p>
                    {slaSnapshot.breachedCount} overdue · {slaSnapshot.atRiskCount} nearing deadline
                    {slaSnapshot.checkedAt ? ` · Last scanned ${new Date(slaSnapshot.checkedAt).toLocaleTimeString()}` : ''}
                    {slaSnapshot.monitor && (
                      <>
                        {' · '}
                        {slaSnapshot.monitor.enabled
                          ? `Auto-monitor every ${slaSnapshot.monitor.intervalMinutes}m${
                              slaSnapshot.monitor.lastRunAt
                                ? ` (last auto-run ${new Date(slaSnapshot.monitor.lastRunAt).toLocaleTimeString()})`
                                : ''
                            }`
                          : 'Auto-monitor paused'}
                      </>
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-primary rules-save-btn"
                  disabled={scanningSla || !hasPerm('editDrafts')}
                  onClick={() => void handleRunSlaScan()}
                >
                  <Timer size={14} />
                  <span>{scanningSla ? 'Scanning...' : 'Run SLA Scan & Notify'}</span>
                </button>
              </div>

              {slaSnapshot.breachedInquiries.length === 0 ? (
                <div className="empty-state">
                  <CheckCircle2 size={32} />
                  <p>All active tickets are currently within their SLA response windows.</p>
                </div>
              ) : (
                <div className="sla-watchlist-list">
                  {slaSnapshot.breachedInquiries.map((breach) => (
                    <div className="sla-watch-item" key={breach.id}>
                      <div className="sla-watch-meta">
                        <strong>{breach.subject}</strong>
                        <span>
                          {breach.name} ({breach.email}) · Owner: {breach.assignee}
                        </span>
                        <div className="webhook-log-badges">
                          <span className="sla-pill breached">Breached {breach.overdueHours}h</span>
                          <span className="tag category">{breach.category}</span>
                          <span className={`tag priority ${breach.priority}`}>{breach.priority} priority</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          setActiveTab('inquiries');
                          setExpandedId(breach.id);
                          setSearchQuery(breach.email);
                        }}
                      >
                        Open Ticket →
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="card full-width" style={{ marginTop: 20 }}>
              <div className="card-header space-between">
                <div>
                  <h2>Team Workload &amp; Agent Performance</h2>
                  <p>
                    {agentLeaderboard.unassignedOpen} unassigned open ticket(s) across {agentLeaderboard.agents.length} team operator(s).
                  </p>
                </div>
                {hasPerm('assignTickets') && hasPerm('viewAllTickets') && (
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={rebalancingWorkload || agentLeaderboard.unassignedOpen === 0}
                    onClick={() => void handleRebalanceUnassigned()}
                  >
                    <Zap size={14} />
                    <span>
                      {rebalancingWorkload
                        ? 'Balancing...'
                        : `Auto-Balance Unassigned (${agentLeaderboard.unassignedOpen})`}
                    </span>
                  </button>
                )}
              </div>

              <div className="leaderboard-table-wrap">
                <table className="leaderboard-table">
                  <thead>
                    <tr>
                      <th>Operator</th>
                      <th>Active Queue</th>
                      <th>Dispatched</th>
                      <th>SLA Breaches</th>
                      <th>Avg CSAT</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {agentLeaderboard.agents.map((row) => (
                      <tr key={row.name}>
                        <td><strong>{row.name}</strong></td>
                        <td>{row.activeCount}</td>
                        <td>{row.sentCount}</td>
                        <td>
                          <span className={`sla-pill ${row.breachedCount > 0 ? 'breached' : 'met'}`}>
                            {row.breachedCount}
                          </span>
                        </td>
                        <td>{row.avgCsat != null ? `${row.avgCsat}/5 (${row.csatCount})` : '—'}</td>
                        <td>
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => {
                              setSelectedOwner(row.name);
                              setSelectedContactEmail(null);
                              setActiveTab('inquiries');
                            }}
                          >
                            View Queue →
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="card full-width" style={{ marginTop: 20 }}>
              {(() => {
                const liveDigest = getActiveDigestSnapshot();
                return (
                  <>
                    <div className="card-header space-between">
                      <div>
                        <h2>Executive Operations Digest &amp; Shift Handoff</h2>
                        <p>
                          Snapshot window: Last {liveDigest.periodHours}h · {liveDigest.receivedInWindow} received ·{' '}
                          {liveDigest.sentInWindow} sent · {liveDigest.pendingApprovalCount} awaiting approval
                        </p>
                      </div>
                      <div className="rules-actions">
                        <button
                          type="button"
                          className={`chip ${digestHours === 24 ? 'active' : ''}`}
                          onClick={() => void handleGenerateDigest(24)}
                        >
                          Last 24h
                        </button>
                        <button
                          type="button"
                          className={`chip ${digestHours === 168 ? 'active' : ''}`}
                          onClick={() => void handleGenerateDigest(168)}
                        >
                          Last 7d
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={loadingDigest}
                          onClick={() => void handleGenerateDigest(digestHours)}
                        >
                          <RefreshCw size={13} className={loadingDigest ? 'spin' : ''} />
                          <span>Refresh</span>
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => void copyToClipboard('digest', liveDigest.markdownSummary)}
                        >
                          <Copy size={13} />
                          <span>{copiedKey === 'digest' ? 'Copied' : 'Copy Markdown'}</span>
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => {
                            const blob = new Blob([liveDigest.markdownSummary], { type: 'text/markdown;charset=utf-8;' });
                            const url = URL.createObjectURL(blob);
                            const link = document.createElement('a');
                            link.href = url;
                            link.download = `flowpilot_digest_${digestHours}h_${new Date().toISOString().slice(0, 10)}.md`;
                            document.body.appendChild(link);
                            link.click();
                            document.body.removeChild(link);
                            URL.revokeObjectURL(url);
                          }}
                        >
                          <Download size={13} />
                          <span>Download .md</span>
                        </button>
                        {hasPerm('manageRules') && (
                          <button
                            type="button"
                            className="btn-primary"
                            disabled={sendingDigest}
                            onClick={() => void handleSendDigestToAlerts()}
                          >
                            <BellRing size={13} />
                            <span>{sendingDigest ? 'Dispatching...' : 'Send to Alert Channel'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <pre className="webhook-payload-pre" style={{ marginTop: 10 }}>
                      {liveDigest.markdownSummary}
                    </pre>
                  </>
                );
              })()}
            </div>
          </div>
        ) : activeTab === 'audit' ? (
          /* VIEW 3: AUDIT TRAIL EXPLORER */
          <section className="card full-width">
            <div className="card-header space-between">
              <div>
                <h2>Security &amp; Compliance Audit Trail</h2>
                <p>
                  Showing {filteredAuditLogs.length} of {auditLogs.length} immutable compliance events.
                </p>
              </div>
              <button
                type="button"
                className="btn-secondary"
                disabled={!hasPerm('exportCsv') || filteredAuditLogs.length === 0}
                onClick={handleExportAuditCSV}
              >
                <Download size={14} />
                <span>Export Audit CSV</span>
              </button>
            </div>

            <div className="filter-toolbar" style={{ marginBottom: 16 }}>
              <div className="search-box">
                <Search size={15} />
                <input
                  type="text"
                  placeholder="Search audit events by actor, event type, email, or ticket ID..."
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                />
                {auditSearch && (
                  <button className="search-clear" onClick={() => setAuditSearch('')}>
                    <X size={13} />
                  </button>
                )}
              </div>

              <div className="filter-chips">
                <div className="chip-group">
                  <span className="chip-label">Event Group:</span>
                  {(['all', 'inquiries', 'approvals', 'dispatch', 'governance', 'collaboration'] as const).map((grp) => (
                    <button
                      key={grp}
                      type="button"
                      className={`chip ${auditGroupFilter === grp ? 'active' : ''}`}
                      onClick={() => setAuditGroupFilter(grp)}
                    >
                      {grp}
                    </button>
                  ))}
                </div>

                <div className="chip-group">
                  <span className="chip-label">Actor Role:</span>
                  {['all', 'admin', 'manager', 'employee', 'auditor', 'system'].map((role) => (
                    <button
                      key={role}
                      type="button"
                      className={`chip ${auditRoleFilter === role ? 'active' : ''}`}
                      onClick={() => setAuditRoleFilter(role)}
                    >
                      {role}
                    </button>
                  ))}
                </div>

                <div className="chip-group audit-date-range">
                  <span className="chip-label">Date Range:</span>
                  <input
                    type="date"
                    aria-label="Audit start date"
                    className="audit-date-input"
                    value={auditFromDate}
                    onChange={(e) => setAuditFromDate(e.target.value)}
                  />
                  <span className="chip-label">to</span>
                  <input
                    type="date"
                    aria-label="Audit end date"
                    className="audit-date-input"
                    value={auditToDate}
                    onChange={(e) => setAuditToDate(e.target.value)}
                  />
                  {(auditFromDate || auditToDate) && (
                    <button
                      type="button"
                      className="chip"
                      onClick={() => {
                        setAuditFromDate('');
                        setAuditToDate('');
                      }}
                    >
                      Clear Dates
                    </button>
                  )}
                </div>
              </div>
            </div>

            {filteredAuditLogs.length === 0 ? (
              <div className="empty-state">
                <ShieldCheck size={34} />
                <p>No audit events match your current compliance filters.</p>
              </div>
            ) : (
              <div className="audit-timeline">
                {filteredAuditLogs.map((log) => {
                  const actorName = typeof log.detail?.actor === 'string' ? log.detail.actor : '';
                  const actorRole = typeof log.detail?.role === 'string' ? log.detail.role : '';
                  const badgeVariant = log.type.includes('reject') || log.type.includes('failed')
                    ? 'danger'
                    : log.type.includes('approve') || log.type.includes('send') || log.type.includes('sent')
                    ? 'success'
                    : log.type.includes('alert') || log.type.includes('sla')
                    ? 'warn'
                    : 'info';
                  return (
                    <div className="audit-item" key={log.id}>
                      <div className={`audit-badge ${badgeVariant}`}>
                        {log.type.includes('reject') ? (
                          <X size={14} />
                        ) : log.type.includes('approve') ? (
                          <Check size={14} />
                        ) : log.type.includes('send') || log.type.includes('sent') ? (
                          <Send size={14} />
                        ) : (
                          <FileText size={14} />
                        )}
                      </div>
                      <div className="audit-content">
                        <div className="audit-header">
                          <div className="audit-title-group">
                            <strong>{log.type.replaceAll('_', ' ').toUpperCase()}</strong>
                            {actorName && <span className="tag engine">{actorName}</span>}
                            {actorRole && <span className="tag category">{actorRole}</span>}
                          </div>
                          <span className="audit-time">{new Date(log.at).toLocaleString()}</span>
                        </div>
                        <p className="audit-detail">{JSON.stringify(log.detail)}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : activeTab === 'rules' ? (
          /* VIEW 3.5: AUTOMATION RULES & SLA THRESHOLD MANAGER */
          <section className="card full-width">
            <div className="card-header space-between">
              <div>
                <h2>Automated Business Rules &amp; SLA Manager</h2>
                <p>Tune AI confidence gates, automatic escalations, and response-time targets.</p>
              </div>
              <div className="rules-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={savingRules || !hasPerm('manageRules')}
                  onClick={() => void handleSaveRules(true)}
                >
                  <RotateCcw size={14} />
                  <span>Reset Defaults</span>
                </button>
                <button
                  type="button"
                  className="btn-primary rules-save-btn"
                  disabled={savingRules || !hasPerm('manageRules')}
                  onClick={() => void handleSaveRules(false)}
                >
                  <Save size={14} />
                  <span>{savingRules ? 'Saving...' : 'Save Rules'}</span>
                </button>
              </div>
            </div>

            {!hasPerm('manageRules') && (
              <div className="locked-approval-badge rules-locked-note">
                <Lock size={13} />
                <span>View-only mode: Rule management permission is required to adjust thresholds.</span>
              </div>
            )}

            <div className="rules-grid">
              <div className="rule-card">
                <div className="rule-card-head">
                  <h3>AI Auto-Approval Gate</h3>
                  <span className="rule-value-pill">
                    {Math.round(rulesDraft.confidenceThreshold * 100)}% Min Confidence
                  </span>
                </div>
                <p className="rule-desc">
                  Any AI draft scoring below this certainty rating goes straight to the Approval Queue.
                </p>

                <div className="slider-row">
                  <input
                    type="range"
                    min={50}
                    max={99}
                    step={1}
                    disabled={!hasPerm('manageRules')}
                    value={Math.round(rulesDraft.confidenceThreshold * 100)}
                    onChange={(e) =>
                      setRulesDraft({ ...rulesDraft, confidenceThreshold: Number(e.target.value) / 100 })
                    }
                  />
                  <div className="slider-scale">
                    <span>50% (Permissive)</span>
                    <span>85% (Balanced)</span>
                    <span>99% (Strict)</span>
                  </div>
                </div>

                <label className="rule-toggle">
                  <input
                    type="checkbox"
                    disabled={!hasPerm('manageRules')}
                    checked={rulesDraft.autoApproveLowRisk}
                    onChange={(e) => setRulesDraft({ ...rulesDraft, autoApproveLowRisk: e.target.checked })}
                  />
                  <span>Auto-approve low-risk drafts that clear the confidence threshold</span>
                </label>
              </div>

              <div className="rule-card">
                <div className="rule-card-head">
                  <h3>SLA Response Timers</h3>
                  <span className="rule-value-pill">Live Breach Alerts</span>
                </div>
                <p className="rule-desc">
                  Flag open inquiries on cards when they near or exceed their priority response window.
                </p>

                <div className="sla-inputs">
                  <div className="form-group">
                    <label htmlFor="sla-high">High Priority Target (hours)</label>
                    <input
                      id="sla-high"
                      type="number"
                      min={1}
                      max={48}
                      disabled={!hasPerm('manageRules')}
                      value={rulesDraft.slaHighPriorityHours}
                      onChange={(e) =>
                        setRulesDraft({
                          ...rulesDraft,
                          slaHighPriorityHours: Math.max(1, Math.min(48, Number(e.target.value) || 1)),
                        })
                      }
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="sla-normal">Normal Priority Target (hours)</label>
                    <input
                      id="sla-normal"
                      type="number"
                      min={2}
                      max={168}
                      disabled={!hasPerm('manageRules')}
                      value={rulesDraft.slaNormalPriorityHours}
                      onChange={(e) =>
                        setRulesDraft({
                          ...rulesDraft,
                          slaNormalPriorityHours: Math.max(2, Math.min(168, Number(e.target.value) || 2)),
                        })
                      }
                    />
                  </div>
                </div>

                <div className="sla-inputs" style={{ marginTop: 12 }}>
                  <label className="rule-toggle" style={{ marginTop: 0 }}>
                    <input
                      type="checkbox"
                      disabled={!hasPerm('manageRules')}
                      checked={rulesDraft.autoSlaMonitorEnabled !== false}
                      onChange={(e) => setRulesDraft({ ...rulesDraft, autoSlaMonitorEnabled: e.target.checked })}
                    />
                    <span>Enable scheduled background SLA monitor</span>
                  </label>
                  <div className="form-group">
                    <label htmlFor="sla-interval">Auto-Scan Interval (minutes)</label>
                    <input
                      id="sla-interval"
                      type="number"
                      min={1}
                      max={60}
                      disabled={!hasPerm('manageRules') || rulesDraft.autoSlaMonitorEnabled === false}
                      value={rulesDraft.slaCheckIntervalMinutes || 5}
                      onChange={(e) =>
                        setRulesDraft({
                          ...rulesDraft,
                          slaCheckIntervalMinutes: Math.max(1, Math.min(60, Number(e.target.value) || 5)),
                        })
                      }
                    />
                  </div>
                </div>

                <label className="rule-toggle" style={{ marginTop: 12 }}>
                  <input
                    type="checkbox"
                    disabled={!hasPerm('manageRules')}
                    checked={Boolean(rulesDraft.autoEscalateBreachedPriority)}
                    onChange={(e) =>
                      setRulesDraft({ ...rulesDraft, autoEscalateBreachedPriority: e.target.checked })
                    }
                  />
                  <span>Auto-escalate overdue Normal tickets to HIGH priority &amp; tag #sla-escalated on SLA scan</span>
                </label>

                <label className="rule-toggle" style={{ marginTop: 10 }}>
                  <input
                    type="checkbox"
                    disabled={!hasPerm('manageRules')}
                    checked={rulesDraft.enforcePiiGuard !== false}
                    onChange={(e) => setRulesDraft({ ...rulesDraft, enforcePiiGuard: e.target.checked })}
                  />
                  <span>Enforce Pre-Send PII &amp; Secret Compliance Guard (blocks cards, SSNs, API/Bearer keys)</span>
                </label>
              </div>

              <div className="rule-card full-span">
                <div className="rule-card-head">
                  <h3>Always Escalate Categories</h3>
                  <span className="rule-value-pill">
                    {rulesDraft.alwaysFlagCategories.length} Selected
                  </span>
                </div>
                <p className="rule-desc">
                  Require manual human review for these topics regardless of AI confidence score.
                </p>
                <div className="category-toggle-chips">
                  {ALL_CATEGORIES.map((cat) => {
                    const active = rulesDraft.alwaysFlagCategories.includes(cat);
                    return (
                      <button
                        key={cat}
                        type="button"
                        disabled={!hasPerm('manageRules')}
                        className={`chip ${active ? 'active' : ''}`}
                        onClick={() => toggleFlaggedCategory(cat)}
                      >
                        {active ? '✓ ' : '+ '}
                        {cat.toUpperCase()}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rule-card full-span">
                <div className="rule-card-head">
                  <h3>Auto-Routing Rules by Category</h3>
                  <label className="rule-toggle">
                    <input
                      type="checkbox"
                      disabled={!hasPerm('manageRules')}
                      checked={rulesDraft.autoRouteByCategory}
                      onChange={(e) => setRulesDraft({ ...rulesDraft, autoRouteByCategory: e.target.checked })}
                    />
                    <span>Enable auto-assignment on intake</span>
                  </label>
                </div>
                <p className="rule-desc">
                  Automatically assign incoming tickets to a team specialist based on AI-detected category.
                </p>

                <div className="routing-grid">
                  {ALL_CATEGORIES.map((cat) => (
                    <div className="form-group" key={cat}>
                      <label htmlFor={`route-${cat}`}>{cat.toUpperCase()}</label>
                      <select
                        id={`route-${cat}`}
                        disabled={!hasPerm('manageRules') || !rulesDraft.autoRouteByCategory}
                        value={rulesDraft.categoryRoutes?.[cat] || ''}
                        onChange={(e) =>
                          setRulesDraft({
                            ...rulesDraft,
                            categoryRoutes: {
                              ...(rulesDraft.categoryRoutes || {}),
                              [cat]: e.target.value,
                            },
                          })
                        }
                      >
                        <option value="">Unassigned</option>
                        {teamOperatorNames.map((op) => (
                          <option key={op} value={op}>
                            {op}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rule-card full-span">
                <div className="rule-card-head">
                  <div className="draft-title">
                    <BellRing size={15} />
                    <h3>Outbound Team Alerts (Slack / Discord / Webhook)</h3>
                  </div>
                  <div className="rules-actions">
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={testingAlert || !hasPerm('manageRules') || !alertsDraft.webhookUrl.trim()}
                      onClick={() => void handleTestAlert()}
                    >
                      <Play size={13} />
                      <span>{testingAlert ? 'Testing...' : 'Test Alert'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-primary rules-save-btn"
                      disabled={savingAlerts || !hasPerm('manageRules')}
                      onClick={() => void handleSaveAlerts()}
                    >
                      <Save size={13} />
                      <span>{savingAlerts ? 'Saving...' : 'Save Alerts'}</span>
                    </button>
                  </div>
                </div>
                <p className="rule-desc">
                  Automatically notify your operations channel when urgent inquiries escalate or emails dispatch.
                </p>

                <label className="rule-toggle">
                  <input
                    type="checkbox"
                    disabled={!hasPerm('manageRules')}
                    checked={alertsDraft.enabled}
                    onChange={(e) => setAlertsDraft({ ...alertsDraft, enabled: e.target.checked })}
                  />
                  <span>Enable outbound team notifications</span>
                </label>

                <div className="sla-inputs">
                  <div className="form-group">
                    <label htmlFor="alert-provider">Target Platform</label>
                    <select
                      id="alert-provider"
                      disabled={!hasPerm('manageRules')}
                      value={alertsDraft.provider}
                      onChange={(e) =>
                        setAlertsDraft({ ...alertsDraft, provider: e.target.value as AlertsConfig['provider'] })
                      }
                    >
                      <option value="slack">Slack Incoming Webhook</option>
                      <option value="discord">Discord Webhook</option>
                      <option value="custom">Generic JSON Webhook</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="alert-url">Destination Webhook URL</label>
                    <input
                      id="alert-url"
                      type="url"
                      disabled={!hasPerm('manageRules')}
                      placeholder="https://hooks.slack.com/services/..."
                      value={alertsDraft.webhookUrl}
                      onChange={(e) => setAlertsDraft({ ...alertsDraft, webhookUrl: e.target.value })}
                    />
                  </div>
                </div>

                <div className="category-toggle-chips">
                  <label className="rule-toggle">
                    <input
                      type="checkbox"
                      disabled={!hasPerm('manageRules')}
                      checked={alertsDraft.notifyOnEscalation}
                      onChange={(e) => setAlertsDraft({ ...alertsDraft, notifyOnEscalation: e.target.checked })}
                    />
                    <span>Approval Escalations</span>
                  </label>
                  <label className="rule-toggle">
                    <input
                      type="checkbox"
                      disabled={!hasPerm('manageRules')}
                      checked={alertsDraft.notifyOnHighPriority}
                      onChange={(e) => setAlertsDraft({ ...alertsDraft, notifyOnHighPriority: e.target.checked })}
                    />
                    <span>High-Priority Intake</span>
                  </label>
                  <label className="rule-toggle">
                    <input
                      type="checkbox"
                      disabled={!hasPerm('manageRules')}
                      checked={alertsDraft.notifyOnDispatch}
                      onChange={(e) => setAlertsDraft({ ...alertsDraft, notifyOnDispatch: e.target.checked })}
                    />
                    <span>Email Dispatches</span>
                  </label>
                  <label className="rule-toggle">
                    <input
                      type="checkbox"
                      disabled={!hasPerm('manageRules')}
                      checked={Boolean(alertsDraft.autoDigestEnabled)}
                      onChange={(e) => setAlertsDraft({ ...alertsDraft, autoDigestEnabled: e.target.checked })}
                    />
                    <span>Scheduled Operations Digest</span>
                  </label>
                </div>

                {alertsDraft.autoDigestEnabled && (
                  <div className="sla-inputs" style={{ marginTop: 12 }}>
                    <div className="form-group">
                      <label htmlFor="digest-cadence">Auto-Dispatch Cadence</label>
                      <select
                        id="digest-cadence"
                        disabled={!hasPerm('manageRules')}
                        value={alertsDraft.autoDigestIntervalHours || 24}
                        onChange={(e) =>
                          setAlertsDraft({ ...alertsDraft, autoDigestIntervalHours: Number(e.target.value) })
                        }
                      >
                        <option value={8}>Every 8h (Shift Handoff)</option>
                        <option value={12}>Every 12h</option>
                        <option value={24}>Every 24h (Daily)</option>
                        <option value={168}>Every 7 Days (Weekly)</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label htmlFor="digest-lookback">Report Lookback Window</label>
                      <select
                        id="digest-lookback"
                        disabled={!hasPerm('manageRules')}
                        value={alertsDraft.autoDigestPeriodHours || 24}
                        onChange={(e) =>
                          setAlertsDraft({ ...alertsDraft, autoDigestPeriodHours: Number(e.target.value) })
                        }
                      >
                        <option value={24}>Last 24 Hours</option>
                        <option value={168}>Last 7 Days</option>
                      </select>
                    </div>
                  </div>
                )}
                {alertsDraft.autoDigestEnabled && alertsDraft.lastDigestDispatchedAt && (
                  <p className="rule-desc" style={{ marginTop: 8, marginBottom: 0 }}>
                    Last auto-dispatched: <strong>{new Date(alertsDraft.lastDigestDispatchedAt).toLocaleString()}</strong>
                  </p>
                )}
              </div>

              <div className="rule-card full-span">
                <div className="rule-card-head">
                  <div className="draft-title">
                    <MailCheck size={15} />
                    <h3>Outbound Email Transport &amp; Live SMTP Verification</h3>
                  </div>
                  <span className={`http-badge ${mailerInfo.configured ? 'ok' : ''}`}>
                    {mailerInfo.configured ? `LIVE ${mailerInfo.provider.toUpperCase()}` : 'SIMULATED MODE'}
                  </span>
                </div>
                <p className="rule-desc">
                  Sender identity: <code>{mailerInfo.from || 'FlowPilot Support <support@flowpilot.ai>'}</code>. Verify live SMTP / Resend transport or dispatch a verification email.
                </p>

                <div className="sla-inputs">
                  <div className="form-group">
                    <label htmlFor="verify-email-to">Test Recipient Email (optional)</label>
                    <input
                      id="verify-email-to"
                      type="email"
                      disabled={!hasPerm('manageRules')}
                      placeholder="you@company.com"
                      value={testEmailTarget}
                      onChange={(e) => setTestEmailTarget(e.target.value)}
                    />
                  </div>
                  <div className="rules-actions" style={{ alignSelf: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={verifyingMailer || !hasPerm('manageRules')}
                      onClick={() => void handleVerifyMailer(false)}
                    >
                      <ShieldCheck size={13} />
                      <span>{verifyingMailer ? 'Checking...' : 'Verify Transport'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-primary rules-save-btn"
                      disabled={verifyingMailer || !hasPerm('manageRules') || !testEmailTarget.trim()}
                      onClick={() => void handleVerifyMailer(true)}
                    >
                      <Send size={13} />
                      <span>Send Test Email</span>
                    </button>
                  </div>
                </div>

                {mailerCheckResult && (
                  <div
                    className={`alert-banner ${mailerCheckResult.ok ? 'success' : 'error'}`}
                    style={{ marginTop: 12, marginBottom: 0 }}
                  >
                    {mailerCheckResult.ok ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
                    <span>
                      {mailerCheckResult.details}
                      {mailerCheckResult.testDelivery
                        ? ` · Delivered to ${mailerCheckResult.testDelivery.recipient} (${mailerCheckResult.testDelivery.messageId})`
                        : ''}
                    </span>
                  </div>
                )}
              </div>

              <div className="rule-card full-span">
                <div className="rule-card-head">
                  <div className="draft-title">
                    <Zap size={15} />
                    <h3>Conditional Automation Playbooks (If &rarr; Then)</h3>
                  </div>
                  <span className="rule-value-pill">{playbooks.filter((p) => p.enabled).length} Active</span>
                </div>
                <p className="rule-desc">
                  Define automatic trigger rules that inspect incoming text, category, channel, or sender domain to prioritize, route, escalate, and annotate inquiries.
                </p>

                {hasPerm('manageRules') && (
                  <form onSubmit={handleCreatePlaybook} className="template-create-form">
                    <div className="create-user-grid">
                      <div className="form-group">
                        <label htmlFor="pb-name">Playbook Name</label>
                        <input
                          id="pb-name"
                          required
                          minLength={2}
                          placeholder="e.g. Urgent VIP Upgrade"
                          value={newPlaybook.name}
                          onChange={(e) => setNewPlaybook({ ...newPlaybook, name: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="pb-field">If Condition Field</label>
                        <select
                          id="pb-field"
                          value={newPlaybook.matchField}
                          onChange={(e) =>
                            setNewPlaybook({
                              ...newPlaybook,
                              matchField: e.target.value as AutomationPlaybook['matchField'],
                            })
                          }
                        >
                          <option value="text">Subject / Message Text</option>
                          <option value="category">AI Category</option>
                          <option value="channel">Inbound Channel</option>
                          <option value="email_domain">Sender Email Domain</option>
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="pb-op">Operator</label>
                        <select
                          id="pb-op"
                          value={newPlaybook.matchOperator}
                          onChange={(e) =>
                            setNewPlaybook({
                              ...newPlaybook,
                              matchOperator: e.target.value as 'contains' | 'equals',
                            })
                          }
                        >
                          <option value="contains">Contains</option>
                          <option value="equals">Equals Exactly</option>
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="pb-val">Match Value</label>
                        <input
                          id="pb-val"
                          required
                          placeholder="e.g. chargeback, acme.io, billing"
                          value={newPlaybook.matchValue}
                          onChange={(e) => setNewPlaybook({ ...newPlaybook, matchValue: e.target.value })}
                        />
                      </div>
                    </div>

                    <div className="create-user-grid" style={{ marginTop: 10 }}>
                      <div className="form-group">
                        <label htmlFor="pb-prio">Then Set Priority</label>
                        <select
                          id="pb-prio"
                          value={newPlaybook.setPriority}
                          onChange={(e) =>
                            setNewPlaybook({
                              ...newPlaybook,
                              setPriority: e.target.value as '' | 'high' | 'normal',
                            })
                          }
                        >
                          <option value="">Keep AI Priority</option>
                          <option value="high">High Priority</option>
                          <option value="normal">Normal Priority</option>
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="pb-assign">Then Assign Owner</label>
                        <select
                          id="pb-assign"
                          value={newPlaybook.assignTo}
                          onChange={(e) => setNewPlaybook({ ...newPlaybook, assignTo: e.target.value })}
                        >
                          <option value="">Default Auto-Route</option>
                          {teamOperatorNames.map((op) => (
                            <option key={op} value={op}>
                              {op}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="pb-tier">Then Upgrade CRM Tier</label>
                        <select
                          id="pb-tier"
                          value={newPlaybook.upgradeContactTier}
                          onChange={(e) =>
                            setNewPlaybook({
                              ...newPlaybook,
                              upgradeContactTier: e.target.value as '' | 'enterprise' | 'vip',
                            })
                          }
                        >
                          <option value="">No Tier Change</option>
                          <option value="enterprise">Enterprise Tier</option>
                          <option value="vip">VIP Tier</option>
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="pb-note">Auto Internal Note (optional)</label>
                        <input
                          id="pb-note"
                          placeholder="Note added when triggered"
                          value={newPlaybook.addNote}
                          onChange={(e) => setNewPlaybook({ ...newPlaybook, addNote: e.target.value })}
                        />
                      </div>
                    </div>

                    <div className="rules-actions" style={{ marginTop: 10 }}>
                      <label className="rule-toggle" style={{ marginTop: 0 }}>
                        <input
                          type="checkbox"
                          checked={newPlaybook.forceApproval}
                          onChange={(e) => setNewPlaybook({ ...newPlaybook, forceApproval: e.target.checked })}
                        />
                        <span>Force human approval queue</span>
                      </label>
                      <button type="submit" className="btn-primary rules-save-btn" disabled={savingPlaybook}>
                        <Zap size={13} />
                        <span>{savingPlaybook ? 'Saving...' : 'Add Playbook'}</span>
                      </button>
                    </div>
                  </form>
                )}

                <div className="templates-list">
                  {playbooks.map((pb) => (
                    <div className="template-row" key={pb.id}>
                      {editingPlaybookId === pb.id ? (
                        <div className="template-row-main kb-edit-inline">
                          <div className="create-user-grid">
                            <div className="form-group">
                              <label>Playbook Name</label>
                              <input
                                type="text"
                                value={playbookDraft.name}
                                onChange={(e) => setPlaybookDraft({ ...playbookDraft, name: e.target.value })}
                              />
                            </div>
                            <div className="form-group">
                              <label>Match Field</label>
                              <select
                                value={playbookDraft.matchField}
                                onChange={(e) =>
                                  setPlaybookDraft({
                                    ...playbookDraft,
                                    matchField: e.target.value as 'text' | 'category' | 'channel' | 'email_domain',
                                  })
                                }
                              >
                                <option value="text">Subject / Body Text</option>
                                <option value="category">AI Category</option>
                                <option value="channel">Channel</option>
                                <option value="email_domain">Sender Domain</option>
                              </select>
                            </div>
                            <div className="form-group">
                              <label>Operator</label>
                              <select
                                value={playbookDraft.matchOperator}
                                onChange={(e) =>
                                  setPlaybookDraft({
                                    ...playbookDraft,
                                    matchOperator: e.target.value as 'contains' | 'equals',
                                  })
                                }
                              >
                                <option value="contains">Contains</option>
                                <option value="equals">Equals</option>
                              </select>
                            </div>
                            <div className="form-group">
                              <label>Match Value</label>
                              <input
                                type="text"
                                value={playbookDraft.matchValue}
                                onChange={(e) => setPlaybookDraft({ ...playbookDraft, matchValue: e.target.value })}
                              />
                            </div>
                            <div className="form-group">
                              <label>Priority Action</label>
                              <select
                                value={playbookDraft.setPriority}
                                onChange={(e) =>
                                  setPlaybookDraft({
                                    ...playbookDraft,
                                    setPriority: e.target.value as '' | 'high' | 'normal',
                                  })
                                }
                              >
                                <option value="">Keep AI Priority</option>
                                <option value="high">High Priority</option>
                                <option value="normal">Normal Priority</option>
                              </select>
                            </div>
                            <div className="form-group">
                              <label>Assign Owner</label>
                              <select
                                value={playbookDraft.assignTo}
                                onChange={(e) => setPlaybookDraft({ ...playbookDraft, assignTo: e.target.value })}
                              >
                                <option value="">Default Auto-Route</option>
                                {teamOperatorNames.map((op) => (
                                  <option key={op} value={op}>
                                    {op}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                          <div className="kb-edit-actions">
                            <label className="rule-toggle" style={{ marginTop: 0 }}>
                              <input
                                type="checkbox"
                                checked={playbookDraft.forceApproval}
                                onChange={(e) =>
                                  setPlaybookDraft({ ...playbookDraft, forceApproval: e.target.checked })
                                }
                              />
                              <span>Force human approval</span>
                            </label>
                            <button
                              type="button"
                              className="btn-primary"
                              disabled={updatingPlaybook}
                              onClick={() => void handleSavePlaybookEdit(pb.id)}
                            >
                              <Save size={13} />
                              <span>{updatingPlaybook ? 'Saving...' : 'Save Playbook'}</span>
                            </button>
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() => setEditingPlaybookId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="template-row-main">
                            <div className="template-row-head">
                              <strong>{pb.name}</strong>
                              <span className="tag category">
                                IF {pb.matchField} {pb.matchOperator} &quot;{pb.matchValue}&quot;
                              </span>
                              <span className="tag engine">{pb.hitCount || 0} runs</span>
                              {!pb.enabled && <span className="status-chip rejected">Paused</span>}
                            </div>
                            <p>
                              {[
                                pb.actions.setPriority ? `Priority: ${pb.actions.setPriority}` : '',
                                pb.actions.forceApproval ? 'Force Approval' : '',
                                pb.actions.assignTo ? `Assign: ${pb.actions.assignTo}` : '',
                                pb.actions.upgradeContactTier ? `Tier -> ${pb.actions.upgradeContactTier.toUpperCase()}` : '',
                              ]
                                .filter(Boolean)
                                .join(' · ') || 'Custom trigger active'}
                            </p>
                          </div>
                          {hasPerm('manageRules') && (
                            <div className="rules-actions">
                              <button
                                type="button"
                                className="btn-edit-draft"
                                onClick={() => handleStartEditPlaybook(pb)}
                              >
                                <Edit3 size={13} />
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                className="btn-edit-draft"
                                onClick={() => void handleTogglePlaybook(pb.id, !pb.enabled)}
                              >
                                <span>{pb.enabled ? 'Pause' : 'Enable'}</span>
                              </button>
                              <button
                                type="button"
                                className="btn-edit-draft"
                                onClick={() => void handleDeletePlaybook(pb.id)}
                              >
                                <Trash2 size={13} />
                                <span>Delete</span>
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {hasPerm('manageRules') && (
                <div className="rule-card full-span">
                  <div className="rule-card-head">
                    <div className="draft-title">
                      <Terminal size={15} />
                      <h3>Playbook &amp; AI Triage Dry-Run Simulator</h3>
                    </div>
                    <span className="rule-value-pill">Zero Side Effects</span>
                  </div>
                  <p className="rule-desc">
                    Safely test how AI classification, Knowledge Base grounding, VIP CRM tiers, and active Playbooks route a sample message before live traffic hits it.
                  </p>

                  <div className="sim-presets-row">
                    <span className="mention-chips-label">Sample scenarios:</span>
                    <button
                      type="button"
                      className="mention-insert-btn"
                      onClick={() =>
                        setSimForm({
                          name: 'Jordan Lee',
                          email: 'jordan@acme.io',
                          subject: 'Urgent chargeback dispute on invoice #8821',
                          message: 'We received a bank chargeback notice and need a billing lead to verify settlement.',
                          channel: 'email',
                        })
                      }
                    >
                      Chargeback Dispute
                    </button>
                    <button
                      type="button"
                      className="mention-insert-btn"
                      onClick={() =>
                        setSimForm({
                          name: 'Elena Rostova',
                          email: 'elena@enterprise-global.com',
                          subject: 'Multi-region enterprise pricing quote',
                          message: 'Looking for SLA guarantees and pricing for 250 workspace seats.',
                          channel: 'web_form',
                        })
                      }
                    >
                      Enterprise VIP Quote
                    </button>
                    <button
                      type="button"
                      className="mention-insert-btn"
                      onClick={() =>
                        setSimForm({
                          name: 'Sam Taylor',
                          email: 'sam@smallshop.co',
                          subject: 'How do I update my timezone preference?',
                          message: 'Just looking for where timezone settings live in my profile.',
                          channel: 'web_form',
                        })
                      }
                    >
                      Routine How-To
                    </button>
                  </div>

                  <form onSubmit={handleRunPlaybookSimulation} className="template-create-form">
                    <div className="create-user-grid">
                      <div className="form-group">
                        <label htmlFor="sim-email">Sender Email</label>
                        <input
                          id="sim-email"
                          type="email"
                          required
                          value={simForm.email}
                          onChange={(e) => setSimForm({ ...simForm, email: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-channel">Channel</label>
                        <select
                          id="sim-channel"
                          value={simForm.channel}
                          onChange={(e) => setSimForm({ ...simForm, channel: e.target.value as ChannelType })}
                        >
                          <option value="web_form">Web Form</option>
                          <option value="email">Email</option>
                          <option value="whatsapp">WhatsApp</option>
                          <option value="stripe_webhook">Stripe Webhook</option>
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="sim-subject">Subject</label>
                        <input
                          id="sim-subject"
                          type="text"
                          required
                          value={simForm.subject}
                          onChange={(e) => setSimForm({ ...simForm, subject: e.target.value })}
                        />
                      </div>
                    </div>
                    <div className="form-group">
                      <label htmlFor="sim-message">Test Customer Message</label>
                      <textarea
                        id="sim-message"
                        rows={2}
                        required
                        value={simForm.message}
                        onChange={(e) => setSimForm({ ...simForm, message: e.target.value })}
                      />
                    </div>
                    <button type="submit" className="btn-primary rules-save-btn" disabled={runningSim}>
                      <Play size={14} />
                      <span>{runningSim ? 'Simulating...' : 'Run Dry-Run Simulation'}</span>
                    </button>
                  </form>

                  {simResult && (
                    <div className="sim-result-box">
                      <div className="tag-row">
                        <span className={`status-badge ${simResult.status}`}>
                          Result: {simResult.status.replace('_', ' ')}
                        </span>
                        <span className="tag category">{simResult.classification.category}</span>
                        <span className={`tag priority ${simResult.classification.priority}`}>
                          {simResult.classification.priority} priority
                        </span>
                        <span className="owner-pill assigned">
                          Owner: {simResult.assignee || 'Unassigned'}
                        </span>
                        <span className="tag engine">SLA: {simResult.slaTargetHours}h</span>
                        {simResult.effectiveContactTier !== 'standard' && (
                          <span className={`tier-pill ${simResult.effectiveContactTier}`}>
                            {simResult.effectiveContactTier.toUpperCase()}
                          </span>
                        )}
                      </div>
                      {simResult.approvalReasons.length > 0 && (
                        <p className="sim-meta-line">
                          <strong>Approval Triggers:</strong> {simResult.approvalReasons.join(' · ')}
                        </p>
                      )}
                      {(simResult.classification.matchedPlaybooks || []).length > 0 && (
                        <p className="sim-meta-line">
                          <strong>Playbooks Fired:</strong>{' '}
                          {(simResult.classification.matchedPlaybooks || []).map((p) => p.name).join(', ')}
                        </p>
                      )}
                      {(simResult.classification.matchedArticles || []).length > 0 && (
                        <p className="sim-meta-line">
                          <strong>KB Policies Grounded:</strong>{' '}
                          {(simResult.classification.matchedArticles || []).map((a) => a.title).join(', ')}
                        </p>
                      )}
                      <pre className="sim-draft-preview">{simResult.previewDraft}</pre>
                    </div>
                  )}
                </div>
              )}

              <div className="rule-card full-span">
                <div className="rule-card-head">
                  <div className="draft-title">
                    <Play size={15} />
                    <h3>One-Click Support Macros (Multi-Action Bundles)</h3>
                  </div>
                  <span className="rule-value-pill">{macros.length} Macros</span>
                </div>
                <p className="rule-desc">
                  Bundle a draft response template, owner assignment, internal note, and status transition into a single click inside any open ticket.
                </p>

                {hasPerm('manageRules') && (
                  <form onSubmit={handleCreateMacro} className="template-create-form">
                    <div className="create-user-grid">
                      <div className="form-group">
                        <label htmlFor="macro-name">Macro Name</label>
                        <input
                          id="macro-name"
                          required
                          minLength={2}
                          placeholder="e.g. Escalate SLA Refund"
                          value={newMacro.name}
                          onChange={(e) => setNewMacro({ ...newMacro, name: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="macro-assign">Reassign To (optional)</label>
                        <select
                          id="macro-assign"
                          value={newMacro.assignTo}
                          onChange={(e) => setNewMacro({ ...newMacro, assignTo: e.target.value })}
                        >
                          <option value="">Keep Current Owner</option>
                          {teamOperatorNames.map((op) => (
                            <option key={op} value={op}>
                              {op}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="macro-action">Workflow Action</label>
                        <select
                          id="macro-action"
                          value={newMacro.action}
                          onChange={(e) =>
                            setNewMacro({
                              ...newMacro,
                              action: e.target.value as typeof newMacro.action,
                            })
                          }
                        >
                          <option value="none">Update Draft / Owner / Note Only</option>
                          <option value="approve">Approve Draft</option>
                          <option value="send">Dispatch Email Immediately</option>
                          <option value="send_and_archive">Dispatch &amp; Archive</option>
                          <option value="archive">Archive Ticket</option>
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="macro-note">Auto Internal Note (optional)</label>
                        <input
                          id="macro-note"
                          placeholder="Internal log when macro runs"
                          value={newMacro.addNote}
                          onChange={(e) => setNewMacro({ ...newMacro, addNote: e.target.value })}
                        />
                      </div>
                    </div>
                    <div className="form-group" style={{ marginTop: 10 }}>
                      <label htmlFor="macro-template">Reply Draft Text (supports {'{{name}}'}, {'{{refId}}'}, {'{{subject}}'})</label>
                      <textarea
                        id="macro-template"
                        rows={2}
                        placeholder="Optional response text inserted into ticket draft..."
                        value={newMacro.replyTemplate}
                        onChange={(e) => setNewMacro({ ...newMacro, replyTemplate: e.target.value })}
                      />
                    </div>
                    <div className="kb-form-actions">
                      <button type="submit" className="btn-primary rules-save-btn" disabled={savingMacro}>
                        <Play size={13} />
                        <span>{savingMacro ? 'Saving...' : 'Create Support Macro'}</span>
                      </button>
                    </div>
                  </form>
                )}

                <div className="templates-list">
                  {macros.map((m) => (
                    <div className="template-row" key={m.id}>
                      {editingMacroId === m.id ? (
                        <div className="template-row-main kb-edit-inline">
                          <div className="create-user-grid">
                            <div className="form-group">
                              <label>Macro Name</label>
                              <input
                                type="text"
                                value={macroDraft.name}
                                onChange={(e) => setMacroDraft({ ...macroDraft, name: e.target.value })}
                              />
                            </div>
                            <div className="form-group">
                              <label>Description</label>
                              <input
                                type="text"
                                value={macroDraft.description}
                                onChange={(e) => setMacroDraft({ ...macroDraft, description: e.target.value })}
                              />
                            </div>
                            <div className="form-group">
                              <label>Assign Owner</label>
                              <select
                                value={macroDraft.assignTo}
                                onChange={(e) => setMacroDraft({ ...macroDraft, assignTo: e.target.value })}
                              >
                                <option value="">Keep Owner</option>
                                {teamOperatorNames.map((op) => (
                                  <option key={op} value={op}>
                                    {op}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="form-group">
                              <label>Workflow Action</label>
                              <select
                                value={macroDraft.action}
                                onChange={(e) =>
                                  setMacroDraft({
                                    ...macroDraft,
                                    action: e.target.value as 'none' | 'approve' | 'send' | 'send_and_archive' | 'archive',
                                  })
                                }
                              >
                                <option value="none">Apply Draft / Note / Owner Only</option>
                                <option value="approve">Approve Draft</option>
                                <option value="send">Send Approved Reply</option>
                                <option value="send_and_archive">Send &amp; Archive</option>
                                <option value="archive">Archive Ticket</option>
                              </select>
                            </div>
                          </div>
                          <div className="form-group">
                            <label>Reply Draft Text</label>
                            <textarea
                              rows={2}
                              value={macroDraft.replyTemplate}
                              onChange={(e) => setMacroDraft({ ...macroDraft, replyTemplate: e.target.value })}
                            />
                          </div>
                          <div className="kb-edit-actions">
                            <button
                              type="button"
                              className="btn-primary"
                              disabled={updatingMacro}
                              onClick={() => void handleSaveMacroEdit(m.id)}
                            >
                              <Save size={13} />
                              <span>{updatingMacro ? 'Saving...' : 'Save Macro'}</span>
                            </button>
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() => setEditingMacroId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="template-row-main">
                            <div className="template-row-head">
                              <strong>{m.name}</strong>
                              <span className="tag category">{m.action.replaceAll('_', ' ')}</span>
                              <span className="tag engine">{m.hitCount || 0} runs</span>
                              {m.assignTo && <span className="tag">Assign: {m.assignTo}</span>}
                            </div>
                            <p>{m.description || m.replyTemplate || m.addNote || 'Multi-action automation bundle'}</p>
                          </div>
                          {hasPerm('manageRules') && (
                            <div className="rules-actions">
                              <button
                                type="button"
                                className="btn-edit-draft"
                                onClick={() => handleStartEditMacro(m)}
                              >
                                <Edit3 size={13} />
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                className="btn-edit-draft"
                                onClick={() => void handleDeleteMacro(m.id)}
                              >
                                <Trash2 size={13} />
                                <span>Delete</span>
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="rule-card full-span">
                <div className="rule-card-head">
                  <div className="draft-title">
                    <BookOpen size={15} />
                    <h3>Team Quick Response Templates</h3>
                  </div>
                  <span className="rule-value-pill">{templates.length} Active</span>
                </div>
                <p className="rule-desc">
                  Create reusable snippets supporting <code>{'{{name}}'}</code>, <code>{'{{subject}}'}</code>, <code>{'{{category}}'}</code>, and <code>{'{{refId}}'}</code> placeholders.
                </p>

                {hasPerm('editDrafts') && (
                  <form onSubmit={handleCreateTemplate} className="template-create-form">
                    <div className="sla-inputs">
                      <div className="form-group">
                        <label htmlFor="tmpl-name">Template Label</label>
                        <input
                          id="tmpl-name"
                          required
                          minLength={2}
                          maxLength={60}
                          placeholder="e.g. 🔐 SSO Setup Guide"
                          value={newTemplate.name}
                          onChange={(e) => setNewTemplate({ ...newTemplate, name: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="tmpl-cat">Category Tag</label>
                        <select
                          id="tmpl-cat"
                          value={newTemplate.category}
                          onChange={(e) => setNewTemplate({ ...newTemplate, category: e.target.value })}
                        >
                          {ALL_CATEGORIES.map((cat) => (
                            <option key={cat} value={cat}>
                              {cat.toUpperCase()}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div className="form-group">
                      <label htmlFor="tmpl-body">Response Body</label>
                      <textarea
                        id="tmpl-body"
                        required
                        minLength={10}
                        rows={2}
                        placeholder="Thanks for reaching out about {{subject}}! Here are the next steps for {{name}}..."
                        value={newTemplate.text}
                        onChange={(e) => setNewTemplate({ ...newTemplate, text: e.target.value })}
                      />
                    </div>
                    <button type="submit" className="btn-primary rules-save-btn" disabled={savingTemplate}>
                      <Save size={13} />
                      <span>{savingTemplate ? 'Adding...' : 'Add Team Template'}</span>
                    </button>
                  </form>
                )}

                <div className="templates-list">
                  {templates.map((tmpl) => (
                    <div className="template-row" key={tmpl.id}>
                      {editingTemplateId === tmpl.id ? (
                        <div className="template-row-main kb-edit-inline">
                          <div className="sla-inputs">
                            <div className="form-group">
                              <label>Template Label</label>
                              <input
                                type="text"
                                value={templateDraft.name}
                                onChange={(e) => setTemplateDraft({ ...templateDraft, name: e.target.value })}
                              />
                            </div>
                            <div className="form-group">
                              <label>Category Tag</label>
                              <select
                                value={templateDraft.category}
                                onChange={(e) => setTemplateDraft({ ...templateDraft, category: e.target.value })}
                              >
                                {ALL_CATEGORIES.map((cat) => (
                                  <option key={cat} value={cat}>
                                    {cat.toUpperCase()}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                          <div className="form-group">
                            <label>Response Body</label>
                            <textarea
                              rows={2}
                              value={templateDraft.text}
                              onChange={(e) => setTemplateDraft({ ...templateDraft, text: e.target.value })}
                            />
                          </div>
                          <div className="kb-edit-actions">
                            <button
                              type="button"
                              className="btn-primary"
                              disabled={updatingTemplate}
                              onClick={() => void handleSaveTemplateEdit(tmpl.id)}
                            >
                              <Save size={13} />
                              <span>{updatingTemplate ? 'Saving...' : 'Save Template'}</span>
                            </button>
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() => setEditingTemplateId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="template-row-main">
                            <div className="template-row-head">
                              <strong>{tmpl.name}</strong>
                              <span className="tag category">{tmpl.category || 'general'}</span>
                            </div>
                            <p>{tmpl.text}</p>
                          </div>
                          <div className="kb-row-actions">
                            {hasPerm('editDrafts') && (
                              <button
                                type="button"
                                className="btn-edit-draft"
                                onClick={() => handleStartEditTemplate(tmpl)}
                                title="Edit template"
                              >
                                <Edit3 size={13} />
                                <span>Edit</span>
                              </button>
                            )}
                            {hasPerm('manageRules') && (
                              <button
                                type="button"
                                className="btn-edit-draft"
                                onClick={() => void handleDeleteTemplate(tmpl.id)}
                                title="Delete template"
                              >
                                <Trash2 size={13} />
                                <span>Delete</span>
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>
        ) : activeTab === 'knowledge' ? (
          /* VIEW 3.55: AI KNOWLEDGE BASE & COMPANY POLICIES */
          <section className="card full-width">
            <div className="card-header space-between">
              <div>
                <h2>AI Knowledge Base &amp; Policy Grounding</h2>
                <p>
                  Company policies automatically matched into new AI drafts and tone rewrites by keyword and category.
                </p>
              </div>
              <span className="rule-value-pill">{knowledgeArticles.length} Policies Indexed</span>
            </div>

            <div className="filter-toolbar" style={{ marginBottom: 16 }}>
              <div className="search-box">
                <Search size={15} />
                <input
                  type="text"
                  placeholder="Search policies by title, keyword, or content..."
                  value={kbSearch}
                  onChange={(e) => setKbSearch(e.target.value)}
                />
                {kbSearch && (
                  <button className="search-clear" onClick={() => setKbSearch('')}>
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>

            {hasPerm('editDrafts') && (
              <form onSubmit={handleCreateKnowledge} className="create-user-panel">
                <h3>Add Knowledge Policy</h3>
                <div className="sla-inputs">
                  <div className="form-group">
                    <label htmlFor="kb-title">Policy Title</label>
                    <input
                      id="kb-title"
                      required
                      minLength={2}
                      maxLength={120}
                      placeholder="e.g. Annual Contract Cancellation Policy"
                      value={newKnowledge.title}
                      onChange={(e) => setNewKnowledge({ ...newKnowledge, title: e.target.value })}
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="kb-cat">Category</label>
                    <select
                      id="kb-cat"
                      value={newKnowledge.category}
                      onChange={(e) => setNewKnowledge({ ...newKnowledge, category: e.target.value })}
                    >
                      {ALL_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="form-group">
                  <label htmlFor="kb-keywords">Trigger Keywords (comma-separated)</label>
                  <input
                    id="kb-keywords"
                    placeholder="e.g. refund, cancel, annual, invoice"
                    value={newKnowledge.keywordsText}
                    onChange={(e) => setNewKnowledge({ ...newKnowledge, keywordsText: e.target.value })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="kb-content">Approved Policy Text (used directly in AI replies)</label>
                  <textarea
                    id="kb-content"
                    required
                    minLength={10}
                    rows={3}
                    placeholder="Provide clear, verified policy guidance for AI drafts..."
                    value={newKnowledge.content}
                    onChange={(e) => setNewKnowledge({ ...newKnowledge, content: e.target.value })}
                  />
                </div>
                <button type="submit" className="btn-primary rules-save-btn" disabled={savingKnowledge}>
                  <Save size={14} />
                  <span>{savingKnowledge ? 'Saving Policy...' : 'Add Policy to Knowledge Base'}</span>
                </button>
              </form>
            )}

            <div className="templates-list">
              {knowledgeArticles
                .filter((k) => {
                  if (!kbSearch.trim()) return true;
                  const q = kbSearch.toLowerCase().trim();
                  return `${k.title} ${k.category} ${k.keywords.join(' ')} ${k.content}`.toLowerCase().includes(q);
                })
                .map((article) => (
                  <div className="template-row" key={article.id}>
                    {editingKnowledgeId === article.id ? (
                      <div className="template-row-main kb-edit-inline">
                        <div className="create-user-grid">
                          <div className="form-group">
                            <label>Policy Title</label>
                            <input
                              type="text"
                              value={knowledgeDraft.title}
                              onChange={(e) => setKnowledgeDraft({ ...knowledgeDraft, title: e.target.value })}
                            />
                          </div>
                          <div className="form-group">
                            <label>Category</label>
                            <select
                              value={knowledgeDraft.category}
                              onChange={(e) => setKnowledgeDraft({ ...knowledgeDraft, category: e.target.value })}
                            >
                              {['general', 'billing', 'sales', 'support', 'account'].map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                        <div className="form-group">
                          <label>Match Keywords (comma-separated)</label>
                          <input
                            type="text"
                            value={knowledgeDraft.keywordsText}
                            onChange={(e) => setKnowledgeDraft({ ...knowledgeDraft, keywordsText: e.target.value })}
                          />
                        </div>
                        <div className="form-group">
                          <label>Policy Content</label>
                          <textarea
                            rows={2}
                            value={knowledgeDraft.content}
                            onChange={(e) => setKnowledgeDraft({ ...knowledgeDraft, content: e.target.value })}
                          />
                        </div>
                        <div className="kb-edit-actions">
                          <button
                            type="button"
                            className="btn-primary"
                            disabled={updatingKnowledge}
                            onClick={() => void handleSaveKnowledgeEdit(article.id)}
                          >
                            <Save size={13} />
                            <span>{updatingKnowledge ? 'Saving...' : 'Save Policy'}</span>
                          </button>
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => setEditingKnowledgeId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="template-row-main">
                          <div className="template-row-head">
                            <strong>{article.title}</strong>
                            <span className="tag category">{article.category}</span>
                          </div>
                          <p>{article.content}</p>
                          {article.keywords?.length > 0 && (
                            <div className="kb-keywords">
                              {article.keywords.map((kw) => (
                                <span key={kw} className="tag engine">
                                  #{kw}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        <div className="kb-row-actions">
                          {hasPerm('editDrafts') && (
                            <button
                              type="button"
                              className="btn-edit-draft"
                              onClick={() => handleStartEditKnowledge(article)}
                              title="Edit policy article"
                            >
                              <Edit3 size={13} />
                              <span>Edit</span>
                            </button>
                          )}
                          {hasPerm('manageRules') && (
                            <button
                              type="button"
                              className="btn-edit-draft"
                              onClick={() => void handleDeleteKnowledge(article.id)}
                              title="Delete policy article"
                            >
                              <Trash2 size={13} />
                              <span>Delete</span>
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                ))}
            </div>
          </section>
        ) : activeTab === 'webhooks' ? (
          /* VIEW 3.6: INBOUND WEBHOOK ENDPOINT & LIVE PAYLOAD DEBUGGER */
          <section className="card full-width">
            <div className="card-header space-between">
              <div>
                <h2>Inbound Webhook &amp; Live Payload Debugger</h2>
                <p>Connect Zapier, Make, Stripe, or custom backends directly into the FlowPilot triage pipeline.</p>
              </div>
              <div className="rules-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!hasPerm('manageWebhooks')}
                  onClick={() => void handleRotateWebhookToken()}
                >
                  <KeyRound size={14} />
                  <span>Rotate Token</span>
                </button>
                <button
                  type="button"
                  className="btn-primary rules-save-btn"
                  disabled={testingWebhook || !hasPerm('manageWebhooks')}
                  onClick={() => void handleSendTestWebhook()}
                >
                  <Play size={14} />
                  <span>{testingWebhook ? 'Sending...' : 'Send Test Webhook'}</span>
                </button>
              </div>
            </div>

            {!hasPerm('manageWebhooks') && (
              <div className="locked-approval-badge rules-locked-note">
                <Lock size={13} />
                <span>Secret token masked: Webhook management permission is required to reveal or rotate keys.</span>
              </div>
            )}

            <div className="webhook-grid">
              <div className="rule-card">
                <div className="rule-card-head">
                  <h3>Endpoint &amp; Authentication</h3>
                  <span className="rule-value-pill">POST JSON</span>
                </div>

                <div className="webhook-kv">
                  <span className="webhook-k-label">Endpoint URL</span>
                  <div className="webhook-k-box">
                    <code>{`${PUBLIC_API_URL}${webhookInfo.endpoint}`}</code>
                    <button
                      type="button"
                      className="chip"
                      onClick={() => void copyToClipboard('url', `${PUBLIC_API_URL}${webhookInfo.endpoint}`)}
                    >
                      <Copy size={12} /> {copiedKey === 'url' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>

                <div className="webhook-kv">
                  <span className="webhook-k-label">Header: x-webhook-token</span>
                  <div className="webhook-k-box">
                    <code>{webhookInfo.token || 'Loading...'}</code>
                    {!webhookInfo.isMasked && (
                      <button
                        type="button"
                        className="chip"
                        onClick={() => void copyToClipboard('token', webhookInfo.token)}
                      >
                        <Copy size={12} /> {copiedKey === 'token' ? 'Copied' : 'Copy'}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="rule-card">
                <div className="rule-card-head">
                  <h3>Quick Integration Snippet</h3>
                  <div className="chip-group">
                    <button
                      type="button"
                      className={`chip ${snippetMode === 'curl' ? 'active' : ''}`}
                      onClick={() => setSnippetMode('curl')}
                    >
                      cURL
                    </button>
                    <button
                      type="button"
                      className={`chip ${snippetMode === 'fetch' ? 'active' : ''}`}
                      onClick={() => setSnippetMode('fetch')}
                    >
                      JS Fetch
                    </button>
                  </div>
                </div>

                <div className="snippet-wrap">
                  <pre className="code-snippet">{getWebhookSnippet()}</pre>
                  <button
                    type="button"
                    className="chip snippet-copy-btn"
                    onClick={() => void copyToClipboard('snippet', getWebhookSnippet())}
                  >
                    <Copy size={12} /> {copiedKey === 'snippet' ? 'Copied!' : 'Copy Snippet'}
                  </button>
                </div>
              </div>
            </div>

            <div className="webhook-logs-section">
              <div className="rule-card-head">
                <h3>Recent Webhook Deliveries ({webhookInfo.recentLogs.length})</h3>
                <span className="time-ago">Newest first · Last 25 events retained</span>
              </div>

              {webhookInfo.recentLogs.length === 0 ? (
                <div className="empty-state">
                  <Terminal size={32} />
                  <p>No webhook deliveries recorded yet. Click "Send Test Webhook" to capture a live payload.</p>
                </div>
              ) : (
                <div className="webhook-log-list">
                  {webhookInfo.recentLogs.map((log) => (
                    <div className="webhook-log-item" key={log.id}>
                      <div className="webhook-log-top">
                        <div className="webhook-log-badges">
                          <span className={`http-badge ${log.status < 300 ? 'ok' : 'err'}`}>
                            HTTP {log.status}
                          </span>
                          <span className="tag category">{log.channel}</span>
                          <span className="tag engine">{log.latencyMs}ms</span>
                          <span className="time-ago">{log.outcome.replace('_', ' ')}</span>
                        </div>
                        <span className="audit-time">{new Date(log.at).toLocaleString()}</span>
                      </div>
                      {log.error && <p className="webhook-log-error">{log.error}</p>}
                      <pre className="webhook-payload-pre">{JSON.stringify(log.payload, null, 2)}</pre>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="webhook-logs-section" style={{ marginTop: 28, paddingTop: 20, borderTop: '1px solid var(--border)' }}>
              <div className="rule-card-head">
                <div className="draft-title">
                  <Globe size={15} />
                  <h3>Outbound Event Webhooks (HMAC-SHA256 Signed)</h3>
                </div>
                <span className="rule-value-pill">{outboundSubs.filter((s) => s.enabled).length} Active</span>
              </div>
              <p className="rule-desc">
                Stream real-time FlowPilot lifecycle events to external services with verified <code>X-FlowPilot-Signature</code> headers.
              </p>

              {revealedOutboundSecret && (
                <div className="kb-grounding-bar" style={{ justifyContent: 'space-between', marginTop: 10 }}>
                  <span>
                    One-time signing secret: <code>{revealedOutboundSecret}</code>
                  </span>
                  <button
                    type="button"
                    className="chip"
                    onClick={() => void copyToClipboard('outbound-secret', revealedOutboundSecret)}
                  >
                    <Copy size={12} /> {copiedKey === 'outbound-secret' ? 'Copied' : 'Copy Secret'}
                  </button>
                </div>
              )}

              {hasPerm('manageWebhooks') && (
                <form onSubmit={handleCreateOutboundWebhook} className="template-create-form">
                  <div className="create-user-grid">
                    <div className="form-group">
                      <label htmlFor="ob-name">Subscriber Name</label>
                      <input
                        id="ob-name"
                        required
                        minLength={2}
                        placeholder="e.g. CRM Sync Pipeline"
                        value={newOutboundHook.name}
                        onChange={(e) => setNewOutboundHook({ ...newOutboundHook, name: e.target.value })}
                      />
                    </div>
                    <div className="form-group">
                      <label htmlFor="ob-url">Target Webhook URL</label>
                      <input
                        id="ob-url"
                        type="url"
                        required
                        placeholder="https://hooks.example.com/flowpilot"
                        value={newOutboundHook.url}
                        onChange={(e) => setNewOutboundHook({ ...newOutboundHook, url: e.target.value })}
                      />
                    </div>
                    <div className="form-group">
                      <label htmlFor="ob-secret">Signing Secret (optional)</label>
                      <input
                        id="ob-secret"
                        placeholder="Auto-generates whsec_... if empty"
                        value={newOutboundHook.signingSecret}
                        onChange={(e) => setNewOutboundHook({ ...newOutboundHook, signingSecret: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="chip-group" style={{ marginTop: 10, flexWrap: 'wrap' }}>
                    <span className="chip-label">Events:</span>
                    {availableOutboundEvents.map((evt) => {
                      const active = newOutboundHook.events.includes(evt);
                      return (
                        <button
                          key={evt}
                          type="button"
                          className={`chip ${active ? 'active' : ''}`}
                          onClick={() =>
                            setNewOutboundHook((prev) => ({
                              ...prev,
                              events: active
                                ? prev.events.filter((x) => x !== evt)
                                : [...prev.events, evt],
                            }))
                          }
                        >
                          {evt}
                        </button>
                      );
                    })}
                  </div>
                  <div className="kb-form-actions">
                    <button
                      type="submit"
                      className="btn-primary rules-save-btn"
                      disabled={savingOutboundHook || newOutboundHook.events.length === 0}
                    >
                      <Zap size={13} />
                      <span>{savingOutboundHook ? 'Saving...' : 'Add Outbound Subscription'}</span>
                    </button>
                  </div>
                </form>
              )}

              <div className="templates-list">
                {outboundSubs.map((sub) => (
                  <div className="template-row" key={sub.id}>
                    {editingOutboundId === sub.id ? (
                      <div className="template-row-main kb-edit-inline">
                        <div className="sla-inputs">
                          <div className="form-group">
                            <label>Subscription Name</label>
                            <input
                              type="text"
                              value={outboundDraft.name}
                              onChange={(e) => setOutboundDraft({ ...outboundDraft, name: e.target.value })}
                            />
                          </div>
                          <div className="form-group">
                            <label>Target URL</label>
                            <input
                              type="url"
                              value={outboundDraft.url}
                              onChange={(e) => setOutboundDraft({ ...outboundDraft, url: e.target.value })}
                            />
                          </div>
                        </div>
                        <div className="category-toggle-chips" style={{ marginBottom: 8 }}>
                          {availableOutboundEvents.map((ev) => {
                            const checked = outboundDraft.events.includes(ev);
                            return (
                              <label className="rule-toggle" key={ev}>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setOutboundDraft((prev) => ({
                                      ...prev,
                                      events: checked
                                        ? prev.events.filter((x) => x !== ev)
                                        : [...prev.events, ev],
                                    }))
                                  }
                                />
                                <span>{ev}</span>
                              </label>
                            );
                          })}
                        </div>
                        <div className="kb-edit-actions">
                          <button
                            type="button"
                            className="btn-primary"
                            disabled={updatingOutboundId === sub.id || outboundDraft.events.length === 0}
                            onClick={() => void handleSaveOutboundWebhookEdit(sub.id)}
                          >
                            <Save size={13} />
                            <span>{updatingOutboundId === sub.id ? 'Saving...' : 'Save Subscription'}</span>
                          </button>
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => setEditingOutboundId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="template-row-main">
                          <div className="template-row-head">
                            <strong>{sub.name}</strong>
                            <span className="tag engine">{sub.signingSecretPreview || 'unsigned'}</span>
                            {!sub.enabled && <span className="status-chip rejected">Paused</span>}
                          </div>
                          <p>
                            {sub.url} · Events: {sub.events.join(', ')}
                          </p>
                        </div>
                        {hasPerm('manageWebhooks') && (
                          <div className="rules-actions">
                            <button
                              type="button"
                              className="btn-edit-draft"
                              onClick={() => handleStartEditOutboundWebhook(sub)}
                            >
                              <Edit3 size={13} />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              className="btn-edit-draft"
                              disabled={rotatingOutboundId === sub.id}
                              onClick={() => void handleRotateOutboundSecret(sub.id)}
                              title="Generate a new HMAC signing secret"
                            >
                              <KeyRound size={13} />
                              <span>{rotatingOutboundId === sub.id ? 'Rotating...' : 'Rotate Secret'}</span>
                            </button>
                            <button
                              type="button"
                              className="btn-edit-draft"
                              disabled={testingOutboundId === sub.id}
                              onClick={() => void handleTestOutboundWebhook(sub.id)}
                            >
                              <Play size={13} />
                              <span>{testingOutboundId === sub.id ? 'Pinging...' : 'Test Ping'}</span>
                            </button>
                            <button
                              type="button"
                              className="btn-edit-draft"
                              onClick={() => void handleToggleOutboundWebhook(sub.id, !sub.enabled)}
                            >
                              <span>{sub.enabled ? 'Pause' : 'Enable'}</span>
                            </button>
                            <button
                              type="button"
                              className="btn-edit-draft"
                              onClick={() => void handleDeleteOutboundWebhook(sub.id)}
                            >
                              <Trash2 size={13} />
                              <span>Delete</span>
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                ))}
              </div>

              {outboundDeliveries.length > 0 && (
                <div className="webhook-log-list" style={{ marginTop: 14 }}>
                  {outboundDeliveries.slice(0, 8).map((del) => (
                    <div className="webhook-log-card" key={del.id}>
                      <div className="webhook-log-top">
                        <div className="webhook-log-badges">
                          <span className={`status-chip ${del.ok ? 'sent' : 'rejected'}`}>
                            HTTP {del.status || 'ERR'}
                          </span>
                          <span className="tag category">{del.event}</span>
                          <span className="tag engine">{del.latencyMs}ms</span>
                          <span className="time-ago">{del.subscriptionName}</span>
                        </div>
                        <div className="rules-actions">
                          {hasPerm('manageWebhooks') && (
                            <button
                              type="button"
                              className="btn-edit-draft"
                              disabled={retryingDeliveryId === del.id}
                              onClick={() => void handleRetryOutboundDelivery(del.id)}
                              title="Replay this outbound webhook delivery"
                            >
                              <RefreshCw size={12} />
                              <span>{retryingDeliveryId === del.id ? 'Retrying...' : 'Retry'}</span>
                            </button>
                          )}
                          <span className="audit-time">{new Date(del.at).toLocaleString()}</span>
                        </div>
                      </div>
                      {del.error && <p className="webhook-log-error">{del.error}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        ) : activeTab === 'users' && hasPerm('manageUsers') ? (
          /* VIEW 3.7: ADMIN TEAM ACCOUNTS & GRANULAR PERMISSIONS PANEL */
          <section className="card full-width">
            <div className="card-header space-between">
              <div>
                <h2>Team Accounts &amp; Data Access Permissions</h2>
                <p>
                  Employees are restricted to tickets assigned to them by default. Grant or revoke data access live per person.
                </p>
              </div>
              <span className="rule-value-pill">{managedUsers.length} Accounts</span>
            </div>

            <form onSubmit={handleCreateUserAccount} className="create-user-panel">
              <h3>Add Team Member Account</h3>
              <div className="create-user-grid">
                <div className="form-group">
                  <label htmlFor="new-user-name">Full Name</label>
                  <input
                    id="new-user-name"
                    required
                    minLength={2}
                    placeholder="e.g. Jordan Lee"
                    value={newUserForm.name}
                    onChange={(e) => setNewUserForm({ ...newUserForm, name: e.target.value })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="new-user-email">Work Email</label>
                  <input
                    id="new-user-email"
                    type="email"
                    required
                    placeholder="jordan@flowpilot.ai"
                    value={newUserForm.email}
                    onChange={(e) => setNewUserForm({ ...newUserForm, email: e.target.value })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="new-user-password">Password</label>
                  <input
                    id="new-user-password"
                    type="password"
                    required
                    minLength={6}
                    placeholder="Min 6 characters"
                    value={newUserForm.password}
                    onChange={(e) => setNewUserForm({ ...newUserForm, password: e.target.value })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="new-user-role">Position</label>
                  <select
                    id="new-user-role"
                    value={newUserForm.role}
                    onChange={(e) => setNewUserForm({ ...newUserForm, role: e.target.value as UserRole })}
                  >
                    <option value="employee">Employee (Restricted by default)</option>
                    <option value="manager">Manager (Operations Lead)</option>
                    <option value="auditor">Auditor (Read-Only Compliance)</option>
                    <option value="admin">Admin (Full Control)</option>
                  </select>
                </div>
                <div className="form-group">
                  <label htmlFor="new-user-title">Department / Title</label>
                  <input
                    id="new-user-title"
                    placeholder="e.g. Support Specialist"
                    value={newUserForm.title}
                    onChange={(e) => setNewUserForm({ ...newUserForm, title: e.target.value })}
                  />
                </div>
              </div>
              <button type="submit" className="btn-primary rules-save-btn" disabled={creatingUser}>
                <UserPlus size={14} />
                <span>{creatingUser ? 'Creating Account...' : 'Create Account'}</span>
              </button>
            </form>

            <div className="users-permissions-grid">
              {managedUsers.map((u) => {
                const isSelf = currentUser?.id === u.id;
                const isSavingThis = savingUserId === u.id;
                return (
                  <div key={u.id} className={`user-access-card ${!u.active ? 'inactive' : ''}`}>
                    <div className="user-access-head">
                      <div>
                        <div className="user-access-title-row">
                          <strong>{u.name}</strong>
                          <span className={`role-pill role-${u.role}`}>{u.role.toUpperCase()}</span>
                          {!u.active && <span className="status-chip rejected">Suspended</span>}
                          {isSelf && <span className="tag category">You</span>}
                        </div>
                        <span className="user-access-sub">
                          {u.email} · {u.title} · {u.activeSessions ?? 0} active session(s) · {u.openTicketCount ?? 0} open ticket(s)
                        </span>
                      </div>

                      <div className="user-access-controls">
                        {(u.openTicketCount ?? 0) > 0 && (
                          <select
                            aria-label={`Hand off open tickets from ${u.name}`}
                            disabled={reassigningUserId === u.id}
                            value=""
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === '__unassign__') {
                                void handleReassignUserQueue(u.id, u.name, '');
                              } else if (val) {
                                void handleReassignUserQueue(u.id, u.name, val);
                              }
                            }}
                          >
                            <option value="">Hand Off Queue ({u.openTicketCount})...</option>
                            <option value="__unassign__">Return to Unassigned</option>
                            {teamMembers
                              .filter((m) => m.id !== u.id)
                              .map((m) => (
                                <option key={m.id} value={m.name}>
                                  Transfer to {m.name}
                                </option>
                              ))}
                          </select>
                        )}
                        <select
                          aria-label={`Position for ${u.name}`}
                          disabled={isSelf || isSavingThis}
                          value={u.role}
                          onChange={(e) =>
                            void handleUpdateUserAccess(u.id, {
                              role: e.target.value as UserRole,
                              resetToRoleDefaults: true,
                            })
                          }
                        >
                          <option value="admin">Admin</option>
                          <option value="manager">Manager</option>
                          <option value="employee">Employee</option>
                          <option value="auditor">Auditor</option>
                        </select>

                        <button
                          type="button"
                          className="btn-edit-draft"
                          disabled={isSelf || isSavingThis || u.role === 'admin'}
                          onClick={() => void handleUpdateUserAccess(u.id, { resetToRoleDefaults: true })}
                        >
                          <RotateCcw size={12} />
                          <span>Reset Defaults</span>
                        </button>

                        <button
                          type="button"
                          className="btn-edit-draft"
                          disabled={isSelf || isSavingThis}
                          onClick={() => {
                            setResetPwdError(null);
                            setResetPwdValue('');
                            setResetPwdTarget(u);
                          }}
                        >
                          <KeyRound size={12} />
                          <span>Reset Password</span>
                        </button>

                        <button
                          type="button"
                          className="btn-edit-draft"
                          disabled={isSelf || isSavingThis || !(u.activeSessions && u.activeSessions > 0)}
                          onClick={() => void handleRevokeUserSessions(u.id, u.name)}
                          title="Sign out all active sessions for this user immediately"
                        >
                          <Lock size={12} />
                          <span>Revoke Sessions</span>
                        </button>

                        <button
                          type="button"
                          className="btn-edit-draft"
                          disabled={isSelf || isSavingThis}
                          onClick={() => void handleUpdateUserAccess(u.id, { active: !u.active })}
                        >
                          <span>{u.active ? 'Suspend' : 'Reactivate'}</span>
                        </button>
                      </div>
                    </div>

                    <div className="perm-toggle-grid">
                      {PERMISSION_META.map((perm) => {
                        const checked = u.role === 'admin' ? true : Boolean(u.permissions?.[perm.key]);
                        const lockedAdmin = u.role === 'admin';
                        return (
                          <label
                            key={perm.key}
                            className={`perm-toggle-item ${checked ? 'granted' : 'denied'} ${
                              perm.key === 'viewAllTickets' ? 'highlight-scope' : ''
                            }`}
                            title={perm.hint}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={lockedAdmin || isSavingThis}
                              onChange={(e) =>
                                void handleUpdateUserAccess(u.id, {
                                  permissions: { [perm.key]: e.target.checked },
                                })
                              }
                            />
                            <div>
                              <span className="perm-label">{perm.label}</span>
                              <small>{perm.hint}</small>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ) : (
          /* VIEW 4: INQUIRIES & APPROVALS (DUAL COLUMN WITH RBAC CONTROLS) */
          <div className="content-columns">
            {/* Customer Intake & Simulator Panel */}
            <section className="card form-panel">
              <div className="card-header">
                <div>
                  <h2>Customer Intake</h2>
                  <p>Submit inquiries manually or test automated inbound channel ingestion.</p>
                </div>
              </div>

              {/* 1-Click Inbound Channel Simulator Strip */}
              <div className="simulator-banner">
                <div className="simulator-label">
                  <Radio size={14} className="pulse-icon" />
                  <span>Test Inbound Channels (1-Click):</span>
                </div>
                <div className="simulator-buttons">
                  {SIMULATED_EVENTS.map((sim) => (
                    <button
                      key={sim.channel}
                      type="button"
                      className={`sim-btn ${sim.channel}`}
                      disabled={submitting || !hasPerm('createInquiries')}
                      onClick={() => void triggerSimulation(sim)}
                      title={`Simulate instant intake via ${sim.badge}`}
                    >
                      {sim.channel === 'email' ? <Mail size={13} /> : sim.channel === 'whatsapp' ? <MessageSquare size={13} /> : <Zap size={13} />}
                      <span>{sim.badge}</span>
                    </button>
                  ))}
                </div>
              </div>

              <form onSubmit={handleSubmit} className="inquiry-form">
                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="name">Full Name</label>
                    <input
                      id="name"
                      required
                      minLength={2}
                      maxLength={120}
                      disabled={!hasPerm('createInquiries')}
                      placeholder="Alex Morgan"
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="email">Email Address</label>
                    <input
                      id="email"
                      type="email"
                      required
                      disabled={!hasPerm('createInquiries')}
                      placeholder="alex@example.com"
                      value={form.email}
                      onChange={(e) => setForm({ ...form, email: e.target.value })}
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label htmlFor="subject">Subject</label>
                  <input
                    id="subject"
                    required
                    minLength={3}
                    maxLength={200}
                    disabled={!hasPerm('createInquiries')}
                    placeholder="e.g. Urgent refund requested / Enterprise Pricing"
                    value={form.subject}
                    onChange={(e) => setForm({ ...form, subject: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="message">Message Details</label>
                  <textarea
                    id="message"
                    required
                    minLength={10}
                    rows={4}
                    disabled={!hasPerm('createInquiries')}
                    placeholder="Provide message details. (Tip: terms like 'urgent', 'refund', or 'lawsuit' escalate to human approval)."
                    value={form.message}
                    onChange={(e) => setForm({ ...form, message: e.target.value })}
                  />
                </div>

                <button type="submit" className="btn-primary" disabled={submitting || !hasPerm('createInquiries')}>
                  <Send size={16} />
                  <span>
                    {!hasPerm('createInquiries')
                      ? 'Intake Disabled (No Permission)'
                      : submitting
                      ? 'Analyzing with AI...'
                      : 'Process Inquiry'}
                  </span>
                </button>
              </form>
            </section>

            {/* Inquiries / Approvals List */}
            <section className="card list-panel">
              <div className="card-header space-between">
                <div>
                  <h2>
                    {activeTab === 'approvals'
                      ? 'Human Approval Queue'
                      : activeTab === 'archived'
                      ? 'Archived Tickets'
                      : selectedContactEmail
                      ? `Inquiries for ${selectedContactEmail}`
                      : 'Activity Stream'}
                  </h2>
                  <p>
                    Showing {displayedList.length} of {inquiries.length} {inquiries.length === 1 ? 'item' : 'items'}
                  </p>
                </div>
                {selectedContactEmail && (
                  <button className="btn-secondary" onClick={() => setSelectedContactEmail(null)}>
                    Clear Filter
                  </button>
                )}
              </div>

              {/* Search Bar & Filter Controls */}
              <div className="filter-toolbar">
                <div className="search-box">
                  <Search size={15} />
                  <input
                    type="text"
                    placeholder="Search by name, email, subject, or message..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                  {searchQuery && (
                    <button className="search-clear" onClick={() => setSearchQuery('')}>
                      <X size={13} />
                    </button>
                  )}
                </div>

                {activeTab !== 'approvals' && (
                  <div className="filter-chips">
                    <div className="chip-group">
                      <span className="chip-label">Quick View:</span>
                      {(
                        [
                          { key: 'all', label: 'All' },
                          { key: 'mine', label: 'Assigned to Me' },
                          { key: 'sla_risk', label: 'SLA At Risk / Breached' },
                          { key: 'unassigned', label: 'Unassigned' },
                          { key: 'low_csat', label: 'Low CSAT ≤ 2★' },
                          { key: 'snoozed', label: 'Snoozed' },
                        ] as { key: QuickViewKey; label: string }[]
                      ).map((preset) => (
                        <button
                          key={preset.key}
                          className={`chip ${quickView === preset.key ? 'active' : ''}`}
                          onClick={() => setQuickView(preset.key)}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>

                    <div className="chip-group">
                      <span className="chip-label">Category:</span>
                      {['all', 'billing', 'sales', 'support', 'account', 'general'].map((cat) => (
                        <button
                          key={cat}
                          className={`chip ${selectedCategory === cat ? 'active' : ''}`}
                          onClick={() => setSelectedCategory(cat)}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>

                    <div className="chip-group">
                      <span className="chip-label">Status:</span>
                      {['all', 'draft_ready', 'pending_approval', 'approved', 'rejected', 'sent'].map((st) => (
                        <button
                          key={st}
                          className={`chip ${selectedStatus === st ? 'active' : ''}`}
                          onClick={() => setSelectedStatus(st)}
                        >
                          {st.replace('_', ' ')}
                        </button>
                      ))}
                    </div>

                    <div className="chip-group">
                      <span className="chip-label">Owner:</span>
                      {['all', 'unassigned', ...teamOperatorNames].map((owner) => (
                        <button
                          key={owner}
                          className={`chip ${selectedOwner === owner ? 'active' : ''}`}
                          onClick={() => setSelectedOwner(owner)}
                        >
                          {owner === 'all' ? 'All' : owner === 'unassigned' ? 'Unassigned' : owner.split(' (')[0]}
                        </button>
                      ))}
                    </div>

                    {uniqueTags.length > 0 && (
                      <div className="chip-group">
                        <span className="chip-label">Tag:</span>
                        {['all', ...uniqueTags].map((tag) => (
                          <button
                            key={tag}
                            className={`chip ${selectedTag === tag ? 'active' : ''}`}
                            onClick={() => setSelectedTag(tag)}
                          >
                            {tag === 'all' ? 'All' : `#${tag}`}
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="chip-group" style={{ width: '100%', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span className="chip-label">Saved Views:</span>
                        {savedViews.length === 0 ? (
                          <span className="contact-info">No saved presets yet</span>
                        ) : (
                          savedViews.map((v) => (
                            <span key={v.id} className="custom-tag-pill">
                              <button
                                type="button"
                                className="tag-remove-btn"
                                style={{ fontSize: '0.74rem', fontWeight: 600 }}
                                onClick={() => applySavedView(v)}
                              >
                                {v.name}
                              </button>
                              <button
                                type="button"
                                className="tag-remove-btn"
                                aria-label={`Delete view ${v.name}`}
                                onClick={() => void handleDeleteSavedView(v.id)}
                              >
                                ×
                              </button>
                            </span>
                          ))
                        )}
                      </div>
                      <form onSubmit={handleSaveCurrentView} className="bulk-tag-inline">
                        <input
                          type="text"
                          minLength={2}
                          maxLength={40}
                          placeholder="Save view name..."
                          aria-label="New saved view name"
                          value={newViewName}
                          onChange={(e) => setNewViewName(e.target.value)}
                          style={{ width: 130 }}
                        />
                        <button
                          type="submit"
                          className="chip"
                          disabled={savingView || newViewName.trim().length < 2}
                        >
                          {savingView ? 'Saving...' : 'Save View'}
                        </button>
                      </form>
                    </div>
                  </div>
                )}

                {displayedList.length > 0 && (
                  <div className="bulk-toolbar">
                    <label className="bulk-select-all">
                      <input
                        type="checkbox"
                        checked={displayedList.length > 0 && displayedList.every((item) => selectedIds.includes(item.id))}
                        onChange={toggleSelectAllVisible}
                      />
                      <span>Select all visible ({displayedList.length})</span>
                    </label>

                    {selectedIds.length > 0 && (
                      <div className="bulk-actions">
                        <span className="bulk-count">{selectedIds.length} selected</span>
                        {hasPerm('approveDrafts') || hasPerm('dispatchEmails') || hasPerm('assignTickets') || hasPerm('archiveTickets') ? (
                          <>
                            {hasPerm('approveDrafts') && (
                              <button
                                type="button"
                                className="btn-bulk approve"
                                disabled={bulkLoading}
                                onClick={() => void handleBulkAction('approve')}
                              >
                                <Check size={13} />
                                <span>Approve Selected</span>
                              </button>
                            )}
                            {hasPerm('dispatchEmails') && (
                              <button
                                type="button"
                                className="btn-bulk send"
                                disabled={bulkLoading}
                                onClick={() => void handleBulkAction('send')}
                              >
                                <Mail size={13} />
                                <span>Dispatch Selected</span>
                              </button>
                            )}
                            {hasPerm('assignTickets') && (
                              <select
                                className="bulk-assign-select"
                                aria-label="Bulk assign selected tickets"
                                disabled={bulkLoading}
                                value=""
                                onChange={(e) => {
                                  const val = e.target.value;
                                  if (val === '__clear__') {
                                    void handleBulkAction('assign', '');
                                  } else if (val) {
                                    void handleBulkAction('assign', val);
                                  }
                                }}
                              >
                                <option value="">Assign Owner...</option>
                                <option value="__clear__">Unassigned</option>
                                {teamOperatorNames.map((op) => (
                                  <option key={op} value={op}>
                                    {op}
                                  </option>
                                ))}
                              </select>
                            )}
                            {hasPerm('archiveTickets') && (
                              <button
                                type="button"
                                className="chip"
                                disabled={bulkLoading}
                                onClick={() =>
                                  void handleBulkAction(activeTab === 'archived' ? 'restore' : 'archive')
                                }
                              >
                                {activeTab === 'archived' ? 'Restore Selected' : 'Archive Selected'}
                              </button>
                            )}
                            {hasPerm('editDrafts') && macros.length > 0 && (
                              <select
                                className="bulk-assign-select"
                                aria-label="Run macro on selected tickets"
                                disabled={bulkLoading}
                                value=""
                                onChange={(e) => {
                                  const val = e.target.value;
                                  if (val) void handleBulkAction('macro', val);
                                }}
                              >
                                <option value="">Run Macro on Selected...</option>
                                {macros.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.name}
                                  </option>
                                ))}
                              </select>
                            )}
                            {hasPerm('editDrafts') && (
                              <div className="bulk-tag-inline">
                                <input
                                  type="text"
                                  placeholder="#tag..."
                                  aria-label="Bulk add tag"
                                  value={bulkTagInput}
                                  onChange={(e) => setBulkTagInput(e.target.value)}
                                />
                                <button
                                  type="button"
                                  className="chip"
                                  disabled={bulkLoading || bulkTagInput.trim().length < 2}
                                  onClick={() => {
                                    const val = bulkTagInput.trim();
                                    setBulkTagInput('');
                                    void handleBulkAction('tag', val);
                                  }}
                                >
                                  Add Tag
                                </button>
                              </div>
                            )}
                            {hasPerm('editDrafts') && activeTab !== 'archived' && (
                              <>
                                <select
                                  className="bulk-assign-select"
                                  aria-label="Bulk snooze selected tickets"
                                  value=""
                                  disabled={bulkLoading}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    if (val === 'wake') void handleBulkAction('unsnooze');
                                    else if (val) void handleBulkAction('snooze', { snoozeMinutes: Number(val) });
                                  }}
                                >
                                  <option value="">Snooze Selected...</option>
                                  <option value="60">Snooze 1h</option>
                                  <option value="240">Snooze 4h</option>
                                  <option value="1440">Snooze 24h</option>
                                  <option value="wake">Wake Up Selected</option>
                                </select>
                                <select
                                  className="bulk-assign-select"
                                  aria-label="Bulk set priority"
                                  value=""
                                  disabled={bulkLoading}
                                  onChange={(e) => {
                                    const val = e.target.value as '' | 'high' | 'normal';
                                    if (val) void handleBulkAction('triage', { priority: val });
                                  }}
                                >
                                  <option value="">Set Priority...</option>
                                  <option value="high">High Priority</option>
                                  <option value="normal">Normal Priority</option>
                                </select>
                                <select
                                  className="bulk-assign-select"
                                  aria-label="Bulk set category"
                                  value=""
                                  disabled={bulkLoading}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    if (val) void handleBulkAction('triage', { category: val });
                                  }}
                                >
                                  <option value="">Set Category...</option>
                                  {ALL_CATEGORIES.map((cat) => (
                                    <option key={cat} value={cat}>
                                      {cat}
                                    </option>
                                  ))}
                                </select>
                              </>
                            )}
                          </>
                        ) : (
                          <span className="bulk-locked">Admin or Manager permission required for batch actions</span>
                        )}
                        <button
                          type="button"
                          className="chip"
                          disabled={bulkLoading}
                          onClick={() => setSelectedIds([])}
                        >
                          Clear
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="items-list">
                {displayedList.length === 0 ? (
                  <div className="empty-state">
                    <Inbox size={36} />
                    <p>
                      {searchQuery || selectedCategory !== 'all' || selectedStatus !== 'all' || selectedOwner !== 'all'
                        ? 'No inquiries match your current search/filter criteria.'
                        : activeTab === 'approvals'
                        ? 'No inquiries pending approval. All caught up!'
                        : activeTab === 'archived'
                        ? 'No archived tickets yet.'
                        : 'No inquiries recorded yet. Submit your first inquiry to test.'}
                    </p>
                  </div>
                ) : (
                  displayedList.map((item) => {
                    const isExpanded = expandedId === item.id;
                    const isEditingThisDraft = editingDraftId === item.id;
                    const relatedOpen = findRelatedOpenTickets(item, inquiries);
                    const selectedMergeSourceId = mergeSourceByTarget[item.id] || relatedOpen[0]?.id || '';

                    return (
                      <article
                        className={`inquiry-card ${selectedIds.includes(item.id) ? 'selected' : ''}`}
                        key={item.id}
                      >
                        <div className="inquiry-header">
                          <div className="inquiry-title-row">
                            <input
                              type="checkbox"
                              className="inquiry-checkbox"
                              aria-label={`Select inquiry ${item.subject}`}
                              checked={selectedIds.includes(item.id)}
                              onChange={() => toggleSelectId(item.id)}
                            />
                            <div>
                              <h4>{item.subject}</h4>
                              <span className="contact-info">
                                {item.name} · {item.email}
                              </span>
                            </div>
                          </div>
                          <span className={`status-badge ${item.status}`}>
                            {item.status.replace('_', ' ')}
                          </span>
                        </div>

                        <div className="tag-row">
                          {renderChannelBadge(item.channel)}
                          {item.csat && (
                            <span
                              className={`csat-pill ${item.csat.rating <= 2 ? 'low' : 'good'}`}
                              title={item.csat.comment || `Rated ${item.csat.rating}/5 by customer`}
                            >
                              <Star size={11} />
                              <span>{item.csat.rating}/5</span>
                            </span>
                          )}
                          {(() => {
                            const matched = contacts.find((c) => c.email.toLowerCase() === item.email.toLowerCase());
                            const tier = matched?.tier || 'standard';
                            return tier !== 'standard' ? (
                              <span className={`tier-pill ${tier}`}>
                                {tier === 'vip' && <Crown size={11} />}
                                <span>{tier.toUpperCase()}</span>
                              </span>
                            ) : null;
                          })()}
                          <span className="tag category">{item.classification.category}</span>
                          {(item.tags || []).map((tag) => (
                            <span className="custom-tag-pill" key={tag}>
                              #{tag}
                            </span>
                          ))}
                          <span className={`tag priority ${item.classification.priority}`}>
                            {item.classification.priority} priority
                          </span>
                          {item.classification.method && (
                            <span className="tag engine">{item.classification.method}</span>
                          )}
                          {item.isEdited && <span className="tag edited">Human Edited</span>}
                          {(item.thread?.length || 1) > 1 && (
                            <span className="tag category">{item.thread?.length} turns</span>
                          )}
                          <span className={`owner-pill ${item.assignee ? 'assigned' : 'unassigned'}`}>
                            <UserPlus size={11} />
                            <span>{item.assignee || 'Unassigned'}</span>
                          </span>
                          {(item.notes?.length || 0) > 0 && (
                            <span className="notes-count-pill">
                              <StickyNote size={11} />
                              <span>{item.notes?.length} {item.notes?.length === 1 ? 'note' : 'notes'}</span>
                            </span>
                          )}
                          {relatedOpen.length > 0 && !item.archivedAt && (
                            <span
                              className="duplicate-pill"
                              title="Customer has other open tickets that can be merged"
                            >
                              <Copy size={11} />
                              <span>{relatedOpen.length} related</span>
                            </span>
                          )}
                          {(() => {
                            const peers = (presenceByTicket[item.id] || []).filter((p) => p.userId !== currentUser?.id);
                            if (peers.length === 0) return null;
                            const isEditingPeer = peers.some((p) => p.mode === 'editing');
                            return (
                              <span
                                className={`presence-pill ${isEditingPeer ? 'editing' : 'viewing'}`}
                                title={peers.map((p) => `${p.userName} (${p.mode})`).join(', ')}
                              >
                                <Eye size={11} />
                                <span>
                                  {peers[0].userName.split(' ')[0]} {isEditingPeer ? 'editing' : 'viewing'}
                                  {peers.length > 1 ? ` +${peers.length - 1}` : ''}
                                </span>
                              </span>
                            );
                          })()}
                          {renderSlaBadge(item)}
                          {(() => {
                            const prog = computeChecklistProgress(item.checklist);
                            return prog.total > 0 ? (
                              <span
                                className={`checklist-pill ${prog.completed === prog.total ? 'complete' : ''}`}
                                title={`${prog.completed} of ${prog.total} verification steps completed`}
                              >
                                <CheckCircle2 size={11} />
                                <span>
                                  {prog.completed}/{prog.total} checks
                                </span>
                              </span>
                            ) : null;
                          })()}
                          {isTicketSnoozed(item) && item.snooze?.until && (
                            <span
                              className="snooze-pill"
                              title={
                                item.snooze.reason
                                  ? `Snoozed until ${new Date(item.snooze.until).toLocaleString()} — ${item.snooze.reason}`
                                  : `Snoozed until ${new Date(item.snooze.until).toLocaleString()}`
                              }
                            >
                              <Clock size={11} />
                              <span>Snoozed {formatSnoozeCountdown(item.snooze.until)}</span>
                            </span>
                          )}
                          <span className="time-ago">
                            {new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>

                        {/* Accordion Preview */}
                        <div className="preview-container">
                          <button
                            type="button"
                            className="accordion-toggle"
                            onClick={() => setExpandedId(isExpanded ? null : item.id)}
                          >
                            <span>{isExpanded ? 'Hide details & draft' : 'View customer message & AI draft'}</span>
                            {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                          </button>

                          {isExpanded && (
                            <div className="expanded-body">
                              <div className="thread-panel">
                                <div className="thread-panel-head">
                                  <MessageSquare size={14} />
                                  <strong>
                                    Conversation Thread ({item.thread?.length || 1}{' '}
                                    {(item.thread?.length || 1) === 1 ? 'message' : 'messages'})
                                  </strong>
                                </div>
                                <div className="thread-timeline">
                                  {(item.thread && item.thread.length > 0
                                    ? item.thread
                                    : [
                                        {
                                          id: `${item.id}-seed`,
                                          sender: 'customer' as const,
                                          author: item.name,
                                          body: item.message,
                                          channel: item.channel,
                                          at: item.createdAt,
                                        },
                                      ]
                                  ).map((msg) => (
                                    <div key={msg.id} className={`thread-bubble ${msg.sender}`}>
                                      <div className="thread-bubble-meta">
                                        <strong>{msg.sender === 'customer' ? msg.author : `${msg.author} (Team)`}</strong>
                                        <span>
                                          {msg.provider ? `via ${msg.provider.toUpperCase()} · ` : ''}
                                          {new Date(msg.at).toLocaleString([], {
                                            month: 'short',
                                            day: 'numeric',
                                            hour: '2-digit',
                                            minute: '2-digit',
                                          })}
                                        </span>
                                      </div>
                                      <p>{msg.body}</p>
                                    </div>
                                  ))}
                                </div>

                                {hasPerm('createInquiries') && (
                                  <div className="note-composer" style={{ marginTop: 10 }}>
                                    <input
                                      type="text"
                                      placeholder="Log customer follow-up reply (generates fresh AI response draft)..."
                                      value={replyTextById[item.id] || ''}
                                      onChange={(e) =>
                                        setReplyTextById((prev) => ({ ...prev, [item.id]: e.target.value }))
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          void handleLogCustomerReply(item.id);
                                        }
                                      }}
                                    />
                                    <button
                                      type="button"
                                      className="btn-add-note"
                                      disabled={
                                        savingReplyId === item.id || (replyTextById[item.id] || '').trim().length < 2
                                      }
                                      onClick={() => void handleLogCustomerReply(item.id)}
                                    >
                                      {savingReplyId === item.id ? 'Generating...' : 'Log Customer Reply'}
                                    </button>
                                  </div>
                                )}
                              </div>

                              <div className="draft-box">
                                {(() => {
                                  const editingPeers = (presenceByTicket[item.id] || []).filter(
                                    (p) => p.userId !== currentUser?.id && p.mode === 'editing'
                                  );
                                  if (editingPeers.length === 0) return null;
                                  return (
                                    <div className="pii-warning-bar" style={{ background: '#fff7ed', borderColor: '#fed7aa', color: '#9a3412' }}>
                                      <div className="duplicate-merge-info">
                                        <AlertTriangle size={14} />
                                        <span>
                                          <strong>Collision Warning:</strong>{' '}
                                          {editingPeers.map((p) => p.userName).join(', ')} is currently editing this draft.
                                        </span>
                                      </div>
                                    </div>
                                  );
                                })()}
                                <div className="draft-header">
                                  <div className="draft-title">
                                    <Sparkles size={14} />
                                    <span>AI Generated Response Draft</span>
                                  </div>
                                  {item.status !== 'approved' &&
                                    item.status !== 'sent' &&
                                    !isEditingThisDraft &&
                                    hasPerm('editDrafts') && (
                                      <div className="draft-controls">
                                        <select
                                          className="tone-select"
                                          aria-label="Select AI draft tone"
                                          value={draftTone}
                                          onChange={(e) => setDraftTone(e.target.value as DraftTone)}
                                          disabled={regeneratingId === item.id}
                                        >
                                          <option value="professional">Professional</option>
                                          <option value="empathetic">Empathetic</option>
                                          <option value="concise">Concise</option>
                                        </select>
                                        <button
                                          type="button"
                                          className="btn-regenerate-draft"
                                          disabled={regeneratingId === item.id}
                                          onClick={() => void handleRegenerateDraft(item.id)}
                                        >
                                          <Wand2 size={13} />
                                          <span>{regeneratingId === item.id ? 'Rewriting...' : 'Regenerate'}</span>
                                        </button>
                                        <button
                                          type="button"
                                          className="btn-edit-draft"
                                          onClick={() => startEditingDraft(item)}
                                        >
                                          <Edit3 size={13} />
                                          <span>Edit Draft</span>
                                        </button>
                                      </div>
                                    )}
                                </div>

                                {(() => {
                                  const piiFindings = item.status !== 'sent' ? scanSensitiveContent(isEditingThisDraft ? draftEditText : item.draft) : [];
                                  if (piiFindings.length === 0) return null;
                                  return (
                                    <div className="pii-warning-bar">
                                      <div className="duplicate-merge-info">
                                        <ShieldCheck size={14} />
                                        <span>
                                          <strong>Sensitive data detected:</strong>{' '}
                                          {piiFindings.map((f) => `${f.label} (${f.preview})`).join(', ')}
                                        </span>
                                      </div>
                                      {hasPerm('editDrafts') && (
                                        <button
                                          type="button"
                                          className="btn-secondary"
                                          disabled={redactingId === item.id}
                                          onClick={() => void handleRedactDraft(item.id)}
                                        >
                                          {redactingId === item.id ? 'Redacting...' : 'Redact Sensitive Data'}
                                        </button>
                                      )}
                                    </div>
                                  );
                                })()}

                                {(item.classification.matchedArticles?.length || 0) > 0 && (
                                  <div className="kb-grounding-bar">
                                    <BookOpen size={13} />
                                    <span>
                                      Grounded by Knowledge Base:{' '}
                                      {item.classification.matchedArticles!.map((a) => a.title).join(' · ')}
                                    </span>
                                  </div>
                                )}

                                {(item.classification.matchedPlaybooks?.length || 0) > 0 && (
                                  <div className="kb-grounding-bar" style={{ background: '#fff7ed', borderColor: '#fed7aa', color: '#9a3412' }}>
                                    <Zap size={13} />
                                    <span>
                                      Playbooks Applied:{' '}
                                      {item.classification.matchedPlaybooks!.map((p) => p.name).join(' · ')}
                                    </span>
                                  </div>
                                )}

                                {isEditingThisDraft ? (
                                  <div className="draft-editor">
                                    {/* Quick Templates Selector */}
                                    <div className="template-picker">
                                      <div className="template-picker-label">
                                        <BookOpen size={13} />
                                        <span>Quick Templates:</span>
                                      </div>
                                      <div className="template-chips">
                                        {templates.map((tmpl) => (
                                          <button
                                            key={tmpl.id}
                                            type="button"
                                            className="template-chip"
                                            onClick={() => insertTemplate(tmpl.text, item)}
                                            title="Click to apply this template"
                                          >
                                            {tmpl.name}
                                          </button>
                                        ))}
                                      </div>
                                    </div>

                                    <textarea
                                      className="draft-textarea"
                                      rows={6}
                                      value={draftEditText}
                                      onChange={(e) => setDraftEditText(e.target.value)}
                                    />

                                    <div className="editor-actions">
                                      <button
                                        type="button"
                                        className="btn-save-draft"
                                        disabled={savingDraft}
                                        onClick={() => void handleSaveDraft(item.id)}
                                      >
                                        <Save size={13} />
                                        <span>{savingDraft ? 'Saving...' : 'Save Draft'}</span>
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-cancel-draft"
                                        onClick={() => setEditingDraftId(null)}
                                      >
                                        <RotateCcw size={13} />
                                        <span>Cancel</span>
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <pre>{item.draft}</pre>
                                )}
                              </div>

                              {item.decisionReason && (
                                <div className="rejection-box">
                                  <strong>Rejection Reason:</strong> {item.decisionReason}
                                </div>
                              )}

                              {/* Ticket Ownership & Internal Team Notes */}
                              <div className="team-collab-box">
                                <div className="collab-header">
                                  <div className="collab-title">
                                    <StickyNote size={14} />
                                    <span>Internal Team Notes &amp; Assignment</span>
                                  </div>
                                  <div className="assign-control">
                                    {!item.archivedAt && item.status !== 'sent' && (
                                      <>
                                        <label htmlFor={`triage-cat-${item.id}`}>Category:</label>
                                        <select
                                          id={`triage-cat-${item.id}`}
                                          disabled={!hasPerm('editDrafts') || savingTriageId === item.id}
                                          value={item.classification.category}
                                          onChange={(e) =>
                                            void handleTriageOverride(item.id, { category: e.target.value })
                                          }
                                        >
                                          {['billing', 'support', 'sales', 'account', 'general'].map((cat) => (
                                            <option key={cat} value={cat}>
                                              {cat}
                                            </option>
                                          ))}
                                        </select>
                                        <label htmlFor={`triage-pri-${item.id}`}>Priority:</label>
                                        <select
                                          id={`triage-pri-${item.id}`}
                                          disabled={!hasPerm('editDrafts') || savingTriageId === item.id}
                                          value={item.classification.priority}
                                          onChange={(e) =>
                                            void handleTriageOverride(item.id, {
                                              priority: e.target.value as 'high' | 'normal',
                                            })
                                          }
                                        >
                                          <option value="normal">normal</option>
                                          <option value="high">high</option>
                                        </select>
                                      </>
                                    )}
                                    <label htmlFor={`assign-${item.id}`}>Owner:</label>
                                    <select
                                      id={`assign-${item.id}`}
                                      disabled={!hasPerm('assignTickets')}
                                      value={item.assignee || ''}
                                      onChange={(e) => void handleAssignTicket(item.id, e.target.value)}
                                    >
                                      <option value="">Unassigned</option>
                                      {teamOperatorNames.map((op) => (
                                        <option key={op} value={op}>
                                          {op}
                                        </option>
                                      ))}
                                    </select>
                                    {hasPerm('archiveTickets') && (
                                      <button
                                        type="button"
                                        className="btn-edit-draft"
                                        onClick={() => void handleToggleArchive(item.id, !item.archivedAt)}
                                      >
                                        {item.archivedAt ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                                        <span>{item.archivedAt ? 'Restore' : 'Archive'}</span>
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {relatedOpen.length > 0 && !item.archivedAt && (
                                  <div className="duplicate-merge-banner">
                                    <div className="duplicate-merge-info">
                                      <Copy size={14} />
                                      <span>
                                        Customer has <strong>{relatedOpen.length}</strong> other open ticket
                                        {relatedOpen.length === 1 ? '' : 's'}
                                      </span>
                                    </div>
                                    <div className="duplicate-merge-controls">
                                      <select
                                        aria-label={`Select duplicate ticket to merge into ${item.subject}`}
                                        value={selectedMergeSourceId}
                                        onChange={(e) =>
                                          setMergeSourceByTarget((prev) => ({
                                            ...prev,
                                            [item.id]: e.target.value,
                                          }))
                                        }
                                      >
                                        {relatedOpen.map((rel) => (
                                          <option key={rel.id} value={rel.id}>
                                            #{rel.id.slice(0, 8)} · {rel.subject}
                                          </option>
                                        ))}
                                      </select>
                                      {hasPerm('editDrafts') && (
                                        <button
                                          type="button"
                                          className="btn-secondary"
                                          disabled={mergingTargetId === item.id || !selectedMergeSourceId}
                                          onClick={() => void handleMergeTicket(item.id, selectedMergeSourceId)}
                                        >
                                          {mergingTargetId === item.id ? 'Merging...' : 'Merge into This Ticket'}
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                )}

                                {hasPerm('editDrafts') && !item.archivedAt && macros.length > 0 && (
                                  <div className="macro-runner-bar">
                                    <div className="duplicate-merge-info">
                                      <Play size={13} />
                                      <span>Quick Macro:</span>
                                    </div>
                                    <div className="duplicate-merge-controls">
                                      <select
                                        aria-label={`Select macro for ${item.subject}`}
                                        value={selectedMacroByTicket[item.id] || macros[0]?.id || ''}
                                        onChange={(e) =>
                                          setSelectedMacroByTicket((prev) => ({
                                            ...prev,
                                            [item.id]: e.target.value,
                                          }))
                                        }
                                      >
                                        {macros.map((m) => (
                                          <option key={m.id} value={m.id}>
                                            {m.name} ({m.action.replaceAll('_', ' ')})
                                          </option>
                                        ))}
                                      </select>
                                      <button
                                        type="button"
                                        className="btn-secondary"
                                        disabled={runningMacroFor === item.id}
                                        onClick={() =>
                                          void handleRunMacro(item.id, selectedMacroByTicket[item.id] || macros[0]?.id || '')
                                        }
                                      >
                                        {runningMacroFor === item.id ? 'Running...' : 'Run Macro →'}
                                      </button>
                                    </div>
                                  </div>
                                )}

                                {(item.notes || []).length > 0 && (
                                  <div className="notes-thread">
                                    {(item.notes || []).map((note) => (
                                      <div className="note-item" key={note.id}>
                                        <div className="note-meta">
                                          <strong>{note.author}</strong>
                                          <span className="note-role">{note.role}</span>
                                          {(note.mentions || []).map((m) => (
                                            <span className="note-mention-pill" key={m}>
                                              @{m.split(' ')[0]}
                                            </span>
                                          ))}
                                          <span className="time-ago">
                                            {new Date(note.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                          </span>
                                        </div>
                                        <p>{note.text}</p>
                                      </div>
                                    ))}
                                  </div>
                                )}

                                {hasPerm('editDrafts') && (
                                  <>
                                    {teamMembers.some((m) => m.name !== currentUser?.name && m.mentionHandle) && (
                                      <div className="mention-chips-row">
                                        <span className="mention-chips-label">Notify teammate:</span>
                                        {teamMembers
                                          .filter((m) => m.name !== currentUser?.name && m.mentionHandle)
                                          .map((m) => (
                                            <button
                                              key={m.id}
                                              type="button"
                                              className="mention-insert-btn"
                                              onClick={() =>
                                                setNoteTextById((prev) => {
                                                  const cur = prev[item.id] || '';
                                                  const handle = `@${m.mentionHandle}`;
                                                  if (cur.includes(handle)) return prev;
                                                  const sep = cur.trim().length > 0 && !cur.endsWith(' ') ? ' ' : '';
                                                  return { ...prev, [item.id]: `${cur}${sep}${handle} ` };
                                                })
                                              }
                                            >
                                              @{m.mentionHandle}
                                            </button>
                                          ))}
                                      </div>
                                    )}
                                    <div className="note-composer">
                                      <input
                                        type="text"
                                        placeholder="Add internal note (use @sarah, @marcus to mention teammates)..."
                                        value={noteTextById[item.id] || ''}
                                      onChange={(e) =>
                                        setNoteTextById((prev) => ({ ...prev, [item.id]: e.target.value }))
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          void handleAddNote(item.id);
                                        }
                                      }}
                                    />
                                    <button
                                      type="button"
                                      className="btn-add-note"
                                      disabled={savingNoteId === item.id || (noteTextById[item.id] || '').trim().length < 2}
                                      onClick={() => void handleAddNote(item.id)}
                                    >
                                      {savingNoteId === item.id ? 'Saving...' : 'Add Note'}
                                    </button>
                                  </div>
                                  </>
                                )}

                                {(hasPerm('editDrafts') || (item.checklist || []).length > 0) && (
                                  <div className="ticket-checklist-box">
                                    {(() => {
                                      const prog = computeChecklistProgress(item.checklist);
                                      return (
                                        <div className="checklist-head">
                                          <div className="collab-title">
                                            <ShieldCheck size={13} />
                                            <span>Verification Checklist</span>
                                          </div>
                                          {prog.total > 0 && (
                                            <span className="checklist-summary-text">
                                              {prog.completed}/{prog.total} done ({prog.pct}%)
                                            </span>
                                          )}
                                        </div>
                                      );
                                    })()}
                                    {(item.checklist || []).length > 0 && (
                                      <div className="checklist-items">
                                        {(item.checklist || []).map((step) => (
                                          <div key={step.id} className={`checklist-row ${step.done ? 'done' : ''}`}>
                                            <label className="checklist-label">
                                              <input
                                                type="checkbox"
                                                disabled={!hasPerm('editDrafts')}
                                                checked={step.done}
                                                onChange={(e) =>
                                                  void handleToggleChecklistItem(item.id, step.id, e.target.checked)
                                                }
                                              />
                                              <span>{step.text}</span>
                                            </label>
                                            {hasPerm('editDrafts') && (
                                              <button
                                                type="button"
                                                className="tag-remove-btn"
                                                aria-label={`Remove checklist item ${step.text}`}
                                                onClick={() => void handleRemoveChecklistItem(item.id, step.id)}
                                              >
                                                ×
                                              </button>
                                            )}
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                    {hasPerm('editDrafts') && (
                                      <div className="note-composer" style={{ marginTop: 6 }}>
                                        <input
                                          type="text"
                                          placeholder="Add SOP verification step (e.g. Confirm invoice ID)..."
                                          value={checklistTextById[item.id] || ''}
                                          onChange={(e) =>
                                            setChecklistTextById((prev) => ({ ...prev, [item.id]: e.target.value }))
                                          }
                                          onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                              e.preventDefault();
                                              void handleAddChecklistItem(item.id);
                                            }
                                          }}
                                        />
                                        <button
                                          type="button"
                                          className="btn-secondary"
                                          disabled={
                                            savingChecklistId === item.id ||
                                            (checklistTextById[item.id] || '').trim().length < 2
                                          }
                                          onClick={() => void handleAddChecklistItem(item.id)}
                                        >
                                          {savingChecklistId === item.id ? 'Adding...' : 'Add Step'}
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                )}

                                <div className="ticket-tags-editor">
                                  <div className="ticket-tags-list">
                                    {(item.tags || []).map((tag) => (
                                      <span className="custom-tag-pill" key={tag}>
                                        <span>#{tag}</span>
                                        {hasPerm('editDrafts') && (
                                          <button
                                            type="button"
                                            className="tag-remove-btn"
                                            aria-label={`Remove tag ${tag}`}
                                            disabled={savingTagsId === item.id}
                                            onClick={() =>
                                              void handleUpdateInquiryTags(
                                                item.id,
                                                (item.tags || []).filter((t) => t !== tag),
                                              )
                                            }
                                          >
                                            ×
                                          </button>
                                        )}
                                      </span>
                                    ))}
                                  </div>
                                  {hasPerm('editDrafts') && (
                                    <div className="note-composer">
                                      <input
                                        type="text"
                                        placeholder="Add custom tag (e.g. vip-escalation, bug-confirmed)..."
                                        value={tagInputById[item.id] || ''}
                                        onChange={(e) =>
                                          setTagInputById((prev) => ({ ...prev, [item.id]: e.target.value }))
                                        }
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            e.preventDefault();
                                            const raw = (tagInputById[item.id] || '').trim();
                                            if (raw.length >= 2) {
                                              void handleUpdateInquiryTags(item.id, [...(item.tags || []), raw]);
                                            }
                                          }
                                        }}
                                      />
                                      <button
                                        type="button"
                                        className="btn-secondary"
                                        disabled={savingTagsId === item.id || (tagInputById[item.id] || '').trim().length < 2}
                                        onClick={() => {
                                          const raw = (tagInputById[item.id] || '').trim();
                                          if (raw.length >= 2) {
                                            void handleUpdateInquiryTags(item.id, [...(item.tags || []), raw]);
                                          }
                                        }}
                                      >
                                        {savingTagsId === item.id ? 'Saving...' : 'Add Tag'}
                                      </button>
                                    </div>
                                  )}
                                </div>

                                {!item.archivedAt && hasPerm('editDrafts') && (
                                  <div className="ticket-snooze-bar">
                                    {isTicketSnoozed(item) && item.snooze?.until ? (
                                      <div className="snooze-active-row">
                                        <div className="snooze-active-info">
                                          <Clock size={13} />
                                          <span>
                                            Snoozed until{' '}
                                            <strong>{new Date(item.snooze.until).toLocaleString()}</strong>
                                            {item.snooze.reason ? ` — ${item.snooze.reason}` : ''}
                                          </span>
                                        </div>
                                        <button
                                          type="button"
                                          className="btn-secondary"
                                          disabled={snoozingId === item.id}
                                          onClick={() => void handleWakeTicket(item.id)}
                                        >
                                          <BellRing size={12} />
                                          <span>{snoozingId === item.id ? 'Waking...' : 'Wake Up Now'}</span>
                                        </button>
                                      </div>
                                    ) : (
                                      <div className="snooze-controls-row">
                                        <input
                                          type="text"
                                          placeholder="Snooze follow-up reason (optional)..."
                                          value={snoozeReasonById[item.id] || ''}
                                          onChange={(e) =>
                                            setSnoozeReasonById((prev) => ({ ...prev, [item.id]: e.target.value }))
                                          }
                                        />
                                        <div className="snooze-preset-btns">
                                          {[
                                            { label: '1h', minutes: 60 },
                                            { label: '4h', minutes: 240 },
                                            { label: '24h', minutes: 1440 },
                                          ].map((opt) => (
                                            <button
                                              key={opt.label}
                                              type="button"
                                              className="btn-secondary"
                                              disabled={snoozingId === item.id}
                                              onClick={() => void handleSnoozeTicket(item.id, opt.minutes)}
                                            >
                                              <Clock size={12} />
                                              <span>{opt.label}</span>
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                )}

                                <div className="ticket-activity-box">
                                  <div className="ticket-activity-head">
                                    <button
                                      type="button"
                                      className="btn-secondary"
                                      onClick={() => void handleToggleTicketActivity(item.id)}
                                    >
                                      <Activity size={13} />
                                      <span>
                                        {activityOpenByTicket[item.id] ? 'Hide Activity Timeline' : 'View Activity Timeline'}
                                      </span>
                                    </button>
                                    {activityOpenByTicket[item.id] && (
                                      <button
                                        type="button"
                                        className="btn-secondary"
                                        disabled={loadingActivityId === item.id}
                                        onClick={() => void handleToggleTicketActivity(item.id, true)}
                                      >
                                        <RefreshCw size={12} />
                                        <span>{loadingActivityId === item.id ? 'Syncing...' : 'Refresh'}</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="btn-secondary"
                                      onClick={() => void handleCopyTicketBriefing(item)}
                                    >
                                      <Copy size={12} />
                                      <span>Copy Briefing</span>
                                    </button>
                                  </div>
                                  {activityOpenByTicket[item.id] && (
                                    <div className="ticket-activity-list">
                                      {(activityByTicket[item.id] || []).length === 0 ? (
                                        <p className="activity-empty">
                                          {loadingActivityId === item.id ? 'Loading ticket history...' : 'No audit events logged yet.'}
                                        </p>
                                      ) : (
                                        (activityByTicket[item.id] || []).map((evt) => (
                                          <div className="ticket-activity-item" key={evt.id}>
                                            <span className="activity-dot" />
                                            <div className="activity-body">
                                              <strong>{formatAuditEventSummary(evt)}</strong>
                                              <span className="activity-meta">
                                                {evt.detail?.actor ? `${evt.detail.actor} · ` : ''}
                                                {new Date(evt.at).toLocaleString()}
                                              </span>
                                            </div>
                                          </div>
                                        ))
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Approval Queue Controls with RBAC protection */}
                        {(item.status === 'pending_approval' || item.status === 'draft_ready') && (
                          <div className="decision-actions">
                            {hasPerm('approveDrafts') ? (
                              <>
                                <button
                                  type="button"
                                  className="btn-approve"
                                  onClick={() => void handleDecision(item.id, 'approve')}
                                >
                                  <Check size={15} />
                                  <span>Approve Draft</span>
                                </button>
                                <button
                                  type="button"
                                  className="btn-reject"
                                  onClick={() => {
                                    setRejectModalInquiry(item);
                                    setRejectReason('');
                                  }}
                                >
                                  <X size={15} />
                                  <span>Reject</span>
                                </button>
                              </>
                            ) : (
                              <div className="locked-approval-badge">
                                <Lock size={13} />
                                <span>Manager / Admin Approval Required</span>
                              </div>
                            )}
                          </div>
                        )}

                        {/* Outbound Delivery Action Trigger */}
                        {item.status === 'approved' && (
                          <div className="decision-actions">
                            {hasPerm('dispatchEmails') ? (
                              <button
                                type="button"
                                className="btn-send-customer"
                                onClick={() => setSendModalInquiry(item)}
                              >
                                <Mail size={15} />
                                <span>Preview & Send Email</span>
                              </button>
                            ) : (
                              <div className="locked-approval-badge">
                                <Lock size={13} />
                                <span>Dispatch Permission Required</span>
                              </div>
                            )}
                            {!item.archivedAt && hasPerm('editDrafts') && (
                              <button
                                type="button"
                                className="btn-secondary"
                                disabled={reopeningId === item.id}
                                onClick={() => void handleReopenTicket(item)}
                              >
                                <RotateCcw size={14} />
                                <span>{reopeningId === item.id ? 'Reopening...' : 'Recall to Review'}</span>
                              </button>
                            )}
                          </div>
                        )}

                        {/* Resubmit Rejected Draft or Reopen Sent Ticket */}
                        {(item.status === 'rejected' || item.status === 'sent') &&
                          !item.archivedAt &&
                          hasPerm('editDrafts') && (
                            <div className="decision-actions">
                              <button
                                type="button"
                                className={item.status === 'rejected' ? 'btn-approve' : 'btn-secondary'}
                                disabled={reopeningId === item.id}
                                onClick={() => void handleReopenTicket(item)}
                              >
                                <RotateCcw size={14} />
                                <span>
                                  {reopeningId === item.id
                                    ? 'Updating...'
                                    : item.status === 'rejected'
                                      ? 'Resubmit for Approval'
                                      : 'Reopen for Follow-Up'}
                                </span>
                              </button>
                            </div>
                          )}
                      </article>
                    );
                  })
                )}
              </div>
            </section>
          </div>
        )}

        {/* OUTBOUND EMAIL DISPATCH MODAL */}
        {sendModalInquiry && (
          <div className="modal-overlay" onClick={() => !sendingId && setSendModalInquiry(null)}>
            <div className="modal-container email-modal" onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <div className="modal-title">
                  <Mail size={18} />
                  <h3>Outbound Email Dispatch Preview</h3>
                </div>
                <button
                  className="modal-close"
                  onClick={() => !sendingId && setSendModalInquiry(null)}
                  disabled={Boolean(sendingId)}
                >
                  <X size={16} />
                </button>
              </div>

              <div className="modal-body">
                {sendSuccessReceipt ? (
                  <div className="dispatch-success">
                    <CheckCircle2 size={44} />
                    <h4>Response Delivered!</h4>
                    <p>{sendSuccessReceipt}</p>
                    <span className="dispatch-badge">
                      {mailerInfo.configured ? `${mailerInfo.provider.toUpperCase()} Delivered` : 'Local Sandbox Simulation'}
                    </span>
                  </div>
                ) : (
                  <>
                    <div className="email-meta-card">
                      <div className="email-meta-row">
                        <span className="email-meta-label">From:</span>
                        <span className="email-meta-value">FlowPilot Support &lt;support@flowpilot.ai&gt;</span>
                      </div>
                      <div className="email-meta-row">
                        <span className="email-meta-label">To:</span>
                        <span className="email-meta-value">
                          {sendModalInquiry.name} &lt;{sendModalInquiry.email}&gt;
                        </span>
                      </div>
                      <div className="email-meta-row">
                        <span className="email-meta-label">Subject:</span>
                        <span className="email-meta-value font-medium">
                          Re: {sendModalInquiry.subject} [Ref #{sendModalInquiry.id.slice(0, 8)}]
                        </span>
                      </div>
                    </div>

                    <div className="email-preview-envelope">
                      {(() => {
                        const modalDraft = interpolateDraft(sendModalInquiry.draft, sendModalInquiry);
                        const modalFindings = scanSensitiveContent(modalDraft);
                        if (modalFindings.length === 0) return null;
                        return (
                          <div className="pii-warning-bar" style={{ margin: '10px 14px 0' }}>
                            <div className="duplicate-merge-info">
                              <ShieldCheck size={14} />
                              <span>
                                <strong>Blocked by Compliance Guard:</strong>{' '}
                                {modalFindings.map((f) => f.label).join(', ')}
                              </span>
                            </div>
                            {hasPerm('editDrafts') && (
                              <button
                                type="button"
                                className="btn-secondary"
                                disabled={redactingId === sendModalInquiry.id}
                                onClick={() => void handleRedactDraft(sendModalInquiry.id)}
                              >
                                {redactingId === sendModalInquiry.id ? 'Redacting...' : 'Redact Now'}
                              </button>
                            )}
                          </div>
                        );
                      })()}
                      <div className="email-preview-header">
                        <div className="email-logo">FlowPilot</div>
                        <span className="email-secure-badge">
                          {mailerInfo.configured ? `Live ${mailerInfo.provider.toUpperCase()} Transport` : 'TLS Preview (Simulated)'}
                        </span>
                      </div>

                      <div className="email-preview-content">
                        <pre>{interpolateDraft(sendModalInquiry.draft, sendModalInquiry)}</pre>
                      </div>

                      <div className="email-preview-footer">
                        <p>© 2026 FlowPilot AI Operations · 100% Human-Approved Dispatch</p>
                      </div>
                    </div>
                  </>
                )}
              </div>

              {!sendSuccessReceipt && (
                <div className="modal-footer">
                  <button
                    type="button"
                    className="btn-cancel"
                    onClick={() => setSendModalInquiry(null)}
                    disabled={Boolean(sendingId)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn-confirm-send"
                    disabled={Boolean(sendingId)}
                    onClick={() => void handleConfirmSend(sendModalInquiry.id)}
                  >
                    <Send size={15} />
                    <span>{sendingId ? 'Connecting to Mail Server...' : 'Confirm & Send to Customer'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* REJECT DRAFT MODAL */}
        {rejectModalInquiry && (
          <div className="modal-overlay" onClick={() => !rejecting && setRejectModalInquiry(null)}>
            <div className="modal-container" onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <div className="modal-title">
                  <AlertTriangle size={18} />
                  <h3>Reject AI Draft</h3>
                </div>
                <button
                  className="modal-close"
                  onClick={() => !rejecting && setRejectModalInquiry(null)}
                  disabled={rejecting}
                >
                  <X size={16} />
                </button>
              </div>

              <div className="modal-body">
                <p className="rule-desc" style={{ marginBottom: 12 }}>
                  Provide a compliance or quality reason for rejecting <strong>{rejectModalInquiry.subject}</strong>.
                </p>
                <div className="form-group">
                  <label htmlFor="reject-reason-input">Rejection Reason</label>
                  <textarea
                    id="reject-reason-input"
                    className="draft-textarea"
                    rows={4}
                    placeholder="e.g. Refund amount needs billing verification before replying."
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                  />
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-cancel"
                  onClick={() => setRejectModalInquiry(null)}
                  disabled={rejecting}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn-reject"
                  disabled={rejecting || !rejectReason.trim()}
                  onClick={() => void handleDecision(rejectModalInquiry.id, 'reject', rejectReason)}
                >
                  <X size={15} />
                  <span>{rejecting ? 'Rejecting...' : 'Confirm Rejection'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Change Own Password Modal */}
        {changePwdOpen && (
          <div className="modal-overlay" onClick={() => !changingPwd && setChangePwdOpen(false)}>
            <div className="modal-container" onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <div className="modal-title">
                  <KeyRound size={18} />
                  <h3>Account Security &amp; Password</h3>
                </div>
                <button
                  className="modal-close"
                  onClick={() => !changingPwd && setChangePwdOpen(false)}
                  disabled={changingPwd}
                >
                  <X size={16} />
                </button>
              </div>

              <form onSubmit={handleChangePasswordSubmit}>
                <div className="modal-body">
                  {sessionExpiresAt && (
                    <div className="session-ttl-note">
                      <Timer size={14} />
                      <span>
                        Active session expires: <strong>{new Date(sessionExpiresAt).toLocaleString()}</strong>
                      </span>
                    </div>
                  )}

                  {pwdError && (
                    <div className="alert-banner error" style={{ marginBottom: 12 }}>
                      <AlertTriangle size={16} />
                      <span>{pwdError}</span>
                    </div>
                  )}

                  <div className="login-form">
                    <div className="form-group">
                      <label htmlFor="pwd-current">Current Password</label>
                      <input
                        id="pwd-current"
                        type="password"
                        required
                        autoComplete="current-password"
                        value={pwdForm.currentPassword}
                        onChange={(e) => setPwdForm({ ...pwdForm, currentPassword: e.target.value })}
                      />
                    </div>
                    <div className="form-group">
                      <label htmlFor="pwd-new">New Password (min 6 characters)</label>
                      <input
                        id="pwd-new"
                        type="password"
                        required
                        minLength={6}
                        autoComplete="new-password"
                        value={pwdForm.newPassword}
                        onChange={(e) => setPwdForm({ ...pwdForm, newPassword: e.target.value })}
                      />
                    </div>
                    <div className="form-group">
                      <label htmlFor="pwd-confirm">Confirm New Password</label>
                      <input
                        id="pwd-confirm"
                        type="password"
                        required
                        minLength={6}
                        autoComplete="new-password"
                        value={pwdForm.confirmPassword}
                        onChange={(e) => setPwdForm({ ...pwdForm, confirmPassword: e.target.value })}
                      />
                    </div>
                  </div>
                </div>

                <div className="modal-footer">
                  <button
                    type="button"
                    className="btn-cancel"
                    onClick={() => setChangePwdOpen(false)}
                    disabled={changingPwd}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn-primary rules-save-btn" disabled={changingPwd}>
                    <Save size={14} />
                    <span>{changingPwd ? 'Updating...' : 'Update Password'}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Admin Reset User Password Modal */}
        {resetPwdTarget && (
          <div className="modal-overlay" onClick={() => !resettingPwd && setResetPwdTarget(null)}>
            <div className="modal-container" onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <div className="modal-title">
                  <KeyRound size={18} />
                  <h3>Reset Password: {resetPwdTarget.name}</h3>
                </div>
                <button
                  className="modal-close"
                  onClick={() => !resettingPwd && setResetPwdTarget(null)}
                  disabled={resettingPwd}
                >
                  <X size={16} />
                </button>
              </div>

              <form onSubmit={handleAdminResetPasswordSubmit}>
                <div className="modal-body">
                  <p className="rule-desc" style={{ marginBottom: 12 }}>
                    Set a new password for <strong>{resetPwdTarget.email}</strong>. All existing sessions for this user will be signed out immediately.
                  </p>

                  {resetPwdError && (
                    <div className="alert-banner error" style={{ marginBottom: 12 }}>
                      <AlertTriangle size={16} />
                      <span>{resetPwdError}</span>
                    </div>
                  )}

                  <div className="form-group">
                    <label htmlFor="admin-reset-pwd">New Temporary Password</label>
                    <input
                      id="admin-reset-pwd"
                      type="password"
                      required
                      minLength={6}
                      placeholder="Min 6 characters"
                      value={resetPwdValue}
                      onChange={(e) => setResetPwdValue(e.target.value)}
                    />
                  </div>
                </div>

                <div className="modal-footer">
                  <button
                    type="button"
                    className="btn-cancel"
                    onClick={() => setResetPwdTarget(null)}
                    disabled={resettingPwd}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn-primary rules-save-btn" disabled={resettingPwd}>
                    <Save size={14} />
                    <span>{resettingPwd ? 'Resetting...' : 'Confirm Password Reset'}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Global Command Palette Modal (Ctrl+K / Cmd+K) */}
        {paletteOpen && (
          <div className="modal-backdrop" onClick={() => setPaletteOpen(false)}>
            <div className="cmd-palette-modal" onClick={(e) => e.stopPropagation()}>
              <div className="cmd-palette-input-row">
                <Search size={16} />
                <input
                  autoFocus
                  type="text"
                  placeholder="Jump to ticket #ref, contact, tab, Quick View, or action..."
                  value={paletteQuery}
                  onChange={(e) => {
                    setPaletteQuery(e.target.value);
                    setPaletteActiveIdx(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setPaletteActiveIdx((i) => Math.min(i + 1, Math.max(0, paletteResults.length - 1)));
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setPaletteActiveIdx((i) => Math.max(i - 1, 0));
                    } else if (e.key === 'Enter' && paletteResults[paletteActiveIdx]) {
                      e.preventDefault();
                      executePaletteItem(paletteResults[paletteActiveIdx]);
                    }
                  }}
                />
                <button type="button" className="chip" onClick={() => setPaletteOpen(false)}>
                  ESC
                </button>
              </div>
              <div className="cmd-palette-list">
                {paletteResults.length === 0 ? (
                  <p className="contact-info" style={{ padding: '16px 18px' }}>
                    No matching commands, tickets, or contacts found.
                  </p>
                ) : (
                  paletteResults.map((item, idx) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`cmd-palette-row ${idx === paletteActiveIdx ? 'active' : ''}`}
                      onMouseEnter={() => setPaletteActiveIdx(idx)}
                      onClick={() => executePaletteItem(item)}
                    >
                      <div>
                        <strong>{item.title}</strong>
                        <span>{item.subtitle}</span>
                      </div>
                      <span className="tag category">{item.group}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* Keyboard Triage Shortcuts Help Modal (?) */}
        {shortcutsOpen && (
          <div className="modal-backdrop" onClick={() => setShortcutsOpen(false)}>
            <div className="cmd-palette-modal" style={{ width: 'min(440px, 92vw)' }} onClick={(e) => e.stopPropagation()}>
              <div className="notif-dropdown-head" style={{ padding: '14px 18px' }}>
                <strong>Keyboard Triage Shortcuts</strong>
                <button type="button" className="chip" onClick={() => setShortcutsOpen(false)}>
                  ESC
                </button>
              </div>
              <div className="cmd-palette-list" style={{ padding: '8px 18px 16px' }}>
                <div className="shortcut-row">
                  <span>Open Global Command Palette</span>
                  <kbd className="kbd-hint">Ctrl+K / Cmd+K</kbd>
                </div>
                <div className="shortcut-row">
                  <span>Expand Next Visible Ticket</span>
                  <kbd className="kbd-hint">]</kbd>
                </div>
                <div className="shortcut-row">
                  <span>Expand Previous Visible Ticket</span>
                  <kbd className="kbd-hint">[</kbd>
                </div>
                <div className="shortcut-row">
                  <span>Toggle Shortcuts Help</span>
                  <kbd className="kbd-hint">?</kbd>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Footer */}
        <footer className="footer-credits">
          FlowPilot Enterprise Automation · {storageEngine.toUpperCase()} Relational Storage Active
        </footer>
      </main>
    </div>
  );
}

const rootElement = document.getElementById('root');
if (rootElement) {
  createRoot(rootElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}
