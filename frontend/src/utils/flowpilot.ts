export type ChannelType = 'web_form' | 'email' | 'whatsapp' | 'stripe_webhook';
export type UserRole = 'admin' | 'manager' | 'employee' | 'auditor';
export type PermissionKey =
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

export interface PermissionCheckUser {
  role: UserRole;
  active?: boolean;
  permissions?: Partial<Record<PermissionKey, boolean>>;
}

export interface FlowInquiry {
  id: string;
  name: string;
  email: string;
  subject: string;
  message: string;
  channel?: ChannelType;
  status: 'draft_ready' | 'pending_approval' | 'approved' | 'rejected' | 'sent';
  assignee?: string;
  archivedAt?: string;
  slaTargetHours?: number;
  slaDeadline?: string;
  csat?: {
    rating: number;
    comment?: string;
    ratedAt: string;
  };
  tags?: string[];
  sentAt?: string;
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
  createdAt: string;
  classification: {
    category: string;
    priority: 'high' | 'normal';
    requiresApproval: boolean;
    confidence: number;
  };
}

export interface FlowRules {
  slaHighPriorityHours: number;
  slaNormalPriorityHours: number;
}

export interface InquiryFilterOptions {
  activeTab: string;
  selectedContactEmail: string | null;
  selectedStatus: string;
  selectedCategory: string;
  selectedOwner: string;
  selectedTag?: string;
  searchQuery: string;
}

export function hasPermissionForUser(user: PermissionCheckUser | null | undefined, perm: PermissionKey): boolean {
  if (!user) return false;
  if (user.active === false) return false;
  if (user.role === 'admin') return true;
  return Boolean(user.permissions?.[perm]);
}

export function interpolateTemplateVars(
  text: string,
  item: Pick<FlowInquiry, 'id' | 'name' | 'email' | 'subject' | 'classification'>
): string {
  const vars: Record<string, string> = {
    name: item.name || 'Customer',
    email: item.email || '',
    subject: item.subject || '',
    category: item.classification?.category || 'general',
    refid: item.id.slice(0, 8),
  };
  return text.replace(/\{\{\s*(name|email|subject|category|refId)\s*\}\}/gi, (_m, k: string) => vars[k.toLowerCase()] ?? '');
}

export function computeSlaBadge(
  item: Pick<FlowInquiry, 'status' | 'slaTargetHours' | 'slaDeadline' | 'createdAt' | 'classification'>,
  rules: FlowRules,
  nowMs = Date.now()
): { label: string; state: 'met' | 'breached' | 'at-risk' | 'on-track' } {
  if (item.status === 'sent' || item.status === 'rejected') {
    return { label: item.status === 'sent' ? 'SLA Met' : 'Closed', state: 'met' };
  }
  const targetHours =
    item.slaTargetHours ||
    (item.classification.priority === 'high' ? rules.slaHighPriorityHours : rules.slaNormalPriorityHours);
  const createdMs = new Date(item.createdAt).getTime();
  const deadlineMs = item.slaDeadline ? new Date(item.slaDeadline).getTime() : createdMs + targetHours * 3600 * 1000;
  const remainingMs = deadlineMs - nowMs;
  const totalMs = targetHours * 3600 * 1000;

  if (remainingMs <= 0) {
    const overdueHrs = Math.max(1, Math.ceil(Math.abs(remainingMs) / (3600 * 1000)));
    return { label: `Breached ${overdueHrs}h`, state: 'breached' };
  }
  const minsLeft = Math.ceil(remainingMs / 60000);
  const timeLabel = minsLeft < 60 ? `${minsLeft}m left` : `${Math.ceil(remainingMs / (3600 * 1000))}h left`;
  return {
    label: `SLA ${timeLabel}`,
    state: remainingMs <= totalMs * 0.25 ? 'at-risk' : 'on-track',
  };
}

export function filterInquiriesList<T extends FlowInquiry>(inquiries: T[], opts: InquiryFilterOptions): T[] {
  let list =
    opts.activeTab === 'archived'
      ? inquiries.filter((item) => Boolean(item.archivedAt))
      : inquiries.filter((item) => !item.archivedAt);

  if (opts.activeTab === 'approvals') {
    list = list.filter((item) => item.status === 'pending_approval');
  } else if (opts.selectedContactEmail) {
    list = list.filter((item) => item.email.toLowerCase() === opts.selectedContactEmail!.toLowerCase());
  }

  if (opts.selectedStatus !== 'all' && opts.activeTab !== 'approvals') {
    list = list.filter((item) => item.status === opts.selectedStatus);
  }

  if (opts.selectedCategory !== 'all') {
    list = list.filter((item) => item.classification.category.toLowerCase() === opts.selectedCategory.toLowerCase());
  }

  if (opts.selectedOwner === 'unassigned') {
    list = list.filter((item) => !item.assignee);
  } else if (opts.selectedOwner !== 'all') {
    list = list.filter((item) => item.assignee === opts.selectedOwner);
  }

  if (opts.selectedTag && opts.selectedTag !== 'all') {
    const tagLower = opts.selectedTag.toLowerCase();
    list = list.filter((item) => (item.tags || []).some((t) => t.toLowerCase() === tagLower));
  }

  if (opts.searchQuery.trim()) {
    const q = opts.searchQuery.toLowerCase().trim();
    list = list.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.email.toLowerCase().includes(q) ||
        item.subject.toLowerCase().includes(q) ||
        item.message.toLowerCase().includes(q) ||
        (item.tags || []).some((t) => t.toLowerCase().includes(q))
    );
  }

  return list;
}

export function collectUniqueTags(inquiries: Pick<FlowInquiry, 'tags'>[]): string[] {
  const counts = new Map<string, number>();
  for (const item of inquiries) {
    for (const tag of item.tags || []) {
      const clean = tag.trim().toLowerCase();
      if (clean) counts.set(clean, (counts.get(clean) || 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag]) => tag);
}

export interface OperationsDigestSnapshot {
  periodHours: number;
  generatedAt: string;
  generatedBy: string;
  receivedInWindow: number;
  sentInWindow: number;
  pendingApprovalCount: number;
  unassignedOpenCount: number;
  slaBreachedCount: number;
  slaAtRiskCount: number;
  csatCount: number;
  avgCsat: number | null;
  avgResolutionHours?: number | null;
  topCategories: { name: string; count: number }[];
  topTags: { name: string; count: number }[];
}

export function buildOperationsDigestMarkdown(d: OperationsDigestSnapshot): string {
  const cats = d.topCategories.length
    ? d.topCategories.map((c) => `${c.name} (${c.count})`).join(', ')
    : 'None';
  const tags = d.topTags.length ? d.topTags.map((t) => `#${t.name} (${t.count})`).join(', ') : 'None';
  const csatLine = d.avgCsat != null ? `${d.avgCsat}/5 across ${d.csatCount} response(s)` : 'No ratings recorded yet';
  const resLine = d.avgResolutionHours != null ? `${d.avgResolutionHours}h average` : null;
  return [
    `# FlowPilot Operations Digest (Last ${d.periodHours}h)`,
    `Generated: ${d.generatedAt} by ${d.generatedBy}`,
    '',
    `- **Tickets Received (${d.periodHours}h):** ${d.receivedInWindow}`,
    `- **Responses Sent (${d.periodHours}h):** ${d.sentInWindow}`,
    `- **Pending Manager Approval:** ${d.pendingApprovalCount}`,
    `- **Unassigned Open Queue:** ${d.unassignedOpenCount}`,
    `- **SLA Status:** ${d.slaBreachedCount} breached · ${d.slaAtRiskCount} at risk`,
    `- **CSAT Score:** ${csatLine}`,
    ...(resLine ? [`- **Avg Resolution Speed:** ${resLine}`] : []),
    `- **Top Categories:** ${cats}`,
    `- **Top Tags:** ${tags}`,
  ].join('\n');
}

export function computeAvgResolutionHours(inquiries: Pick<FlowInquiry, 'createdAt' | 'sentAt'>[]): number | null {
  let count = 0;
  let totalHours = 0;
  for (const item of inquiries || []) {
    if (!item.sentAt || !item.createdAt) continue;
    const startMs = Date.parse(item.createdAt);
    const endMs = Date.parse(item.sentAt);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      totalHours += (endMs - startMs) / (3600 * 1000);
      count++;
    }
  }
  return count > 0 ? Number((totalHours / count).toFixed(2)) : null;
}

export function computeDailyTrend(
  inquiries: Pick<FlowInquiry, 'createdAt' | 'sentAt'>[],
  days = 7,
  nowMs = Date.now(),
): { date: string; received: number; sent: number }[] {
  const safeDays = Math.max(1, Math.min(30, days));
  const buckets = new Map<string, { date: string; received: number; sent: number }>();
  const dayMs = 24 * 3600 * 1000;
  for (let i = safeDays - 1; i >= 0; i--) {
    const key = new Date(nowMs - i * dayMs).toISOString().slice(0, 10);
    buckets.set(key, { date: key, received: 0, sent: 0 });
  }
  for (const item of inquiries || []) {
    if (item.createdAt) {
      const createdKey = new Date(item.createdAt).toISOString().slice(0, 10);
      const bucket = buckets.get(createdKey);
      if (bucket) bucket.received++;
    }
    if (item.sentAt) {
      const sentKey = new Date(item.sentAt).toISOString().slice(0, 10);
      const bucket = buckets.get(sentKey);
      if (bucket) bucket.sent++;
    }
  }
  return Array.from(buckets.values());
}

export function computeAnalyticsSummary(inquiries: FlowInquiry[], rules: FlowRules, nowMs = Date.now()) {
  const total = inquiries.length;
  const dailyTrend = computeDailyTrend(inquiries, 7, nowMs);
  const avgResolutionHours = computeAvgResolutionHours(inquiries);
  if (total === 0) {
    return {
      categories: [] as { name: string; count: number; pct: number }[],
      highPriorityPct: 0,
      escalationRate: 0,
      approvedTotal: 0,
      sentTotal: 0,
      rejectionCount: 0,
      avgConfidence: 0,
      slaBreachedCount: 0,
      csatCount: 0,
      avgCsat: null as number | null,
      positiveCsatPct: null as number | null,
      avgResolutionHours: null as number | null,
      dailyTrend,
      csatDistribution: [5, 4, 3, 2, 1].map((stars) => ({ stars, count: 0, pct: 0 })),
      channels: [] as { name: string; count: number; pct: number }[],
    };
  }

  const categoriesCount: Record<string, number> = {};
  const channelCount: Record<string, number> = {};
  const csatCounts: Record<number, number> = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  let highPriorityCount = 0;
  let escalationCount = 0;
  let confidenceSum = 0;
  let slaBreachedCount = 0;
  let csatCount = 0;
  let csatSum = 0;
  let csatPositive = 0;

  for (const item of inquiries) {
    const cat = item.classification.category.toLowerCase();
    const ch = item.channel || 'web_form';
    categoriesCount[cat] = (categoriesCount[cat] || 0) + 1;
    channelCount[ch] = (channelCount[ch] || 0) + 1;

    if (item.classification.priority === 'high') highPriorityCount++;
    if (item.classification.requiresApproval) escalationCount++;
    if (computeSlaBadge(item, rules, nowMs).state === 'breached') slaBreachedCount++;
    confidenceSum += item.classification.confidence || 0.75;
    if (typeof item.csat?.rating === 'number' && item.csat.rating >= 1 && item.csat.rating <= 5) {
      csatCount++;
      csatSum += item.csat.rating;
      if (item.csat.rating >= 4) csatPositive++;
      csatCounts[item.csat.rating] = (csatCounts[item.csat.rating] || 0) + 1;
    }
  }

  const categories = Object.entries(categoriesCount).map(([name, count]) => ({
    name,
    count,
    pct: Math.round((count / total) * 100),
  }));

  const channels = Object.entries(channelCount).map(([name, count]) => ({
    name,
    count,
    pct: Math.round((count / total) * 100),
  }));

  const rejectedCount = inquiries.filter((x) => x.status === 'rejected').length;
  const approvedTotal = inquiries.filter((x) => x.status === 'approved' || x.status === 'sent').length;
  const sentTotal = inquiries.filter((x) => x.status === 'sent').length;

  return {
    categories,
    channels,
    highPriorityPct: Math.round((highPriorityCount / total) * 100),
    escalationRate: Math.round((escalationCount / total) * 100),
    approvedTotal,
    sentTotal,
    rejectedCount,
    avgConfidence: Math.round((confidenceSum / total) * 100),
    slaBreachedCount,
    csatCount,
    avgCsat: csatCount ? Number((csatSum / csatCount).toFixed(2)) : null,
    positiveCsatPct: csatCount ? Math.round((csatPositive / csatCount) * 100) : null,
    avgResolutionHours,
    dailyTrend,
    csatDistribution: [5, 4, 3, 2, 1].map((stars) => ({
      stars,
      count: csatCounts[stars] || 0,
      pct: csatCount ? Math.round(((csatCounts[stars] || 0) / csatCount) * 100) : 0,
    })),
  };
}

export interface AgentPerformanceRow {
  name: string;
  activeCount: number;
  sentCount: number;
  breachedCount: number;
  csatCount: number;
  avgCsat: number | null;
  totalHandled: number;
}

export function computeAgentLeaderboard(
  inquiries: FlowInquiry[],
  rules: FlowRules,
  teamNames: string[] = [],
  nowMs = Date.now(),
): { unassignedOpen: number; agents: AgentPerformanceRow[] } {
  const byAgent = new Map<
    string,
    { activeCount: number; sentCount: number; breachedCount: number; csatCount: number; csatSum: number; totalHandled: number }
  >();

  const ensureAgent = (name: string) => {
    if (!byAgent.has(name)) {
      byAgent.set(name, { activeCount: 0, sentCount: 0, breachedCount: 0, csatCount: 0, csatSum: 0, totalHandled: 0 });
    }
    return byAgent.get(name)!;
  };

  for (const name of teamNames) {
    if (name.trim()) ensureAgent(name.trim());
  }

  let unassignedOpen = 0;

  for (const item of inquiries) {
    const isOpen = !item.archivedAt && item.status !== 'sent' && item.status !== 'rejected';
    if (!item.assignee) {
      if (isOpen) unassignedOpen++;
      continue;
    }

    const row = ensureAgent(item.assignee);
    row.totalHandled++;
    if (isOpen) row.activeCount++;
    if (item.status === 'sent') row.sentCount++;
    if (!item.archivedAt && computeSlaBadge(item, rules, nowMs).state === 'breached') {
      row.breachedCount++;
    }
    if (typeof item.csat?.rating === 'number' && item.csat.rating >= 1 && item.csat.rating <= 5) {
      row.csatCount++;
      row.csatSum += item.csat.rating;
    }
  }

  const agents: AgentPerformanceRow[] = Array.from(byAgent.entries())
    .map(([name, m]) => ({
      name,
      activeCount: m.activeCount,
      sentCount: m.sentCount,
      breachedCount: m.breachedCount,
      csatCount: m.csatCount,
      avgCsat: m.csatCount > 0 ? Number((m.csatSum / m.csatCount).toFixed(2)) : null,
      totalHandled: m.totalHandled,
    }))
    .sort((a, b) => b.activeCount - a.activeCount || b.sentCount - a.sentCount || a.name.localeCompare(b.name));

  return { unassignedOpen, agents };
}

export function findRelatedOpenTickets<
  T extends Pick<FlowInquiry, 'id' | 'email' | 'subject' | 'status' | 'archivedAt' | 'createdAt'>,
>(target: T, allInquiries: T[]): T[] {
  const emailLower = String(target.email || '').trim().toLowerCase();
  if (!emailLower) return [];
  return allInquiries
    .filter(
      (item) =>
        item.id !== target.id &&
        !item.archivedAt &&
        item.email.trim().toLowerCase() === emailLower &&
        item.status !== 'rejected',
    )
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export type QuickViewKey = 'all' | 'mine' | 'sla_risk' | 'unassigned' | 'low_csat' | 'snoozed';

export function isTicketSnoozed(item: Pick<FlowInquiry, 'snooze'>, nowMs = Date.now()): boolean {
  if (!item.snooze?.until) return false;
  const dueMs = Date.parse(item.snooze.until);
  return Number.isFinite(dueMs) && dueMs > nowMs;
}

export function formatSnoozeCountdown(untilIso: string, nowMs = Date.now()): string {
  const diffMs = Date.parse(untilIso) - nowMs;
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 'Due now';
  const mins = Math.ceil(diffMs / 60000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.ceil(diffMs / (3600 * 1000));
  if (hrs < 48) return `${hrs}h`;
  const days = Math.ceil(diffMs / (24 * 3600 * 1000));
  return `${days}d`;
}

export function applyQuickViewPreset<T extends FlowInquiry>(
  list: T[],
  preset: QuickViewKey,
  currentUserName: string,
  rules: FlowRules,
  nowMs = Date.now(),
): T[] {
  if (preset === 'all') return list;
  if (preset === 'mine') {
    return list.filter((item) => item.assignee === currentUserName);
  }
  if (preset === 'unassigned') {
    return list.filter((item) => !item.assignee);
  }
  if (preset === 'low_csat') {
    return list.filter((item) => typeof item.csat?.rating === 'number' && item.csat.rating <= 2);
  }
  if (preset === 'snoozed') {
    return list.filter((item) => isTicketSnoozed(item, nowMs));
  }
  if (preset === 'sla_risk') {
    return list.filter((item) => {
      if (isTicketSnoozed(item, nowMs)) return false;
      const state = computeSlaBadge(item, rules, nowMs).state;
      return state === 'breached' || state === 'at-risk';
    });
  }
  return list;
}

export interface SavedInboxView {
  id: string;
  name: string;
  activeTab: 'inquiries' | 'approvals' | 'archived';
  selectedCategory: string;
  selectedStatus: string;
  selectedOwner: string;
  selectedTag: string;
  quickView: QuickViewKey;
  searchQuery: string;
  createdAt?: string;
}

export interface CommandPaletteItem {
  id: string;
  group: 'Navigation' | 'Saved Views' | 'Quick Views' | 'Actions' | 'Inquiries' | 'Contacts';
  title: string;
  subtitle: string;
  tabTarget?: string;
  quickViewTarget?: QuickViewKey;
  savedView?: SavedInboxView;
  inquiryId?: string;
  contactEmail?: string;
  actionId?: 'rebalance' | 'sla_scan' | 'export_csv' | 'refresh' | 'logout';
}

export function buildCommandPaletteResults(
  query: string,
  opts: {
    user: PermissionCheckUser | null;
    inquiries: FlowInquiry[];
    contacts?: { id: string; name: string; email: string; tier?: string }[];
    savedViews?: SavedInboxView[];
  },
): CommandPaletteItem[] {
  const perm = (key: PermissionKey) => hasPermissionForUser(opts.user, key);
  const items: CommandPaletteItem[] = [
    { id: 'nav-inquiries', group: 'Navigation', title: 'Go to Inbox / Activity Stream', subtitle: 'Active customer requests', tabTarget: 'inquiries' },
    { id: 'nav-approvals', group: 'Navigation', title: 'Go to Approval Queue', subtitle: 'Pending manager review', tabTarget: 'approvals' },
    { id: 'nav-archived', group: 'Navigation', title: 'Go to Archived Tickets', subtitle: 'Closed & merged threads', tabTarget: 'archived' },
    { id: 'nav-knowledge', group: 'Navigation', title: 'Go to Knowledge Base', subtitle: 'Policy docs for AI grounding', tabTarget: 'knowledge' },
    { id: 'nav-rules', group: 'Navigation', title: 'Go to Rules, Playbooks & Macros', subtitle: 'Automation & SLA thresholds', tabTarget: 'rules' },
  ];

  if (perm('viewContacts')) items.push({ id: 'nav-contacts', group: 'Navigation', title: 'Go to CRM Contacts', subtitle: 'Customer profiles & VIP tiers', tabTarget: 'contacts' });
  if (perm('viewAnalytics')) items.push({ id: 'nav-analytics', group: 'Navigation', title: 'Go to Analytics & Leaderboard', subtitle: 'SLA, CSAT & team workload', tabTarget: 'analytics' });
  if (perm('manageWebhooks') || perm('viewAudit')) items.push({ id: 'nav-webhooks', group: 'Navigation', title: 'Go to Webhooks & Integrations', subtitle: 'Inbound & HMAC outbound hooks', tabTarget: 'webhooks' });
  if (perm('viewAudit')) items.push({ id: 'nav-audit', group: 'Navigation', title: 'Go to Audit Trail', subtitle: 'Security & compliance logs', tabTarget: 'audit' });
  if (perm('manageUsers')) items.push({ id: 'nav-users', group: 'Navigation', title: 'Go to Team & Permissions', subtitle: 'Staff access & session control', tabTarget: 'users' });

  for (const v of opts.savedViews || []) {
    items.push({
      id: `view-${v.id}`,
      group: 'Saved Views',
      title: `View: ${v.name}`,
      subtitle: `${v.activeTab} · ${v.selectedCategory}/${v.selectedStatus}${v.selectedTag !== 'all' ? ` · #${v.selectedTag}` : ''}`,
      savedView: v,
    });
  }

  items.push(
    { id: 'qv-mine', group: 'Quick Views', title: 'Filter: Assigned to Me', subtitle: 'Show tickets owned by you', quickViewTarget: 'mine' },
    { id: 'qv-sla', group: 'Quick Views', title: 'Filter: SLA At Risk / Breached', subtitle: 'Urgent approaching deadlines', quickViewTarget: 'sla_risk' },
    { id: 'qv-unassigned', group: 'Quick Views', title: 'Filter: Unassigned Tickets', subtitle: 'Tickets awaiting owner', quickViewTarget: 'unassigned' },
    { id: 'qv-csat', group: 'Quick Views', title: 'Filter: Low CSAT (<= 2★)', subtitle: 'Detractor follow-ups', quickViewTarget: 'low_csat' },
    { id: 'qv-snoozed', group: 'Quick Views', title: 'Filter: Snoozed Reminders', subtitle: 'Tickets paused for scheduled follow-up', quickViewTarget: 'snoozed' },
  );

  items.push({ id: 'act-refresh', group: 'Actions', title: 'Refresh Workspace Data', subtitle: 'Sync live tickets & metrics', actionId: 'refresh' });
  if (perm('assignTickets') && perm('viewAllTickets')) {
    items.push({ id: 'act-rebalance', group: 'Actions', title: 'Auto-Balance Unassigned Tickets', subtitle: 'Least-loaded team assignment', actionId: 'rebalance' });
  }
  if (perm('manageRules')) {
    items.push({ id: 'act-sla', group: 'Actions', title: 'Run SLA Breach Scan', subtitle: 'Detect overdue deadlines now', actionId: 'sla_scan' });
  }
  if (perm('exportCsv')) {
    items.push({ id: 'act-csv', group: 'Actions', title: 'Export Inquiries CSV', subtitle: 'Download scoped compliance CSV', actionId: 'export_csv' });
  }
  items.push({ id: 'act-logout', group: 'Actions', title: 'Sign Out', subtitle: 'End current staff session', actionId: 'logout' });

  for (const inq of opts.inquiries.slice(0, 40)) {
    items.push({
      id: `inq-${inq.id}`,
      group: 'Inquiries',
      title: `#${inq.id.slice(0, 8)} · ${inq.subject}`,
      subtitle: `${inq.name} (${inq.email}) · ${inq.status.replace('_', ' ')}`,
      inquiryId: inq.id,
    });
  }

  if (perm('viewContacts')) {
    for (const c of (opts.contacts || []).slice(0, 25)) {
      items.push({
        id: `contact-${c.id}`,
        group: 'Contacts',
        title: `${c.name}${c.tier && c.tier !== 'standard' ? ` [${c.tier.toUpperCase()}]` : ''}`,
        subtitle: `${c.email} · Open customer tickets`,
        contactEmail: c.email,
      });
    }
  }

  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, 14);
  return items
    .filter((item) => `${item.group} ${item.title} ${item.subtitle}`.toLowerCase().includes(q))
    .slice(0, 14);
}

export interface SensitiveFinding {
  type: 'payment_card' | 'ssn' | 'api_secret' | 'bearer_token';
  label: string;
  preview: string;
}

const CARD_CANDIDATE_RE = /\b(?:\d[ -]*?){13,19}\b/g;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const SECRET_KEY_RE =
  /\b(?:sk_(?:live|test)_[A-Za-z0-9]{10,}|whsec_[A-Za-z0-9]{10,}|fp_wh_[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,})\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._-]{16,}\b/g;

export function passesLuhnCheck(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits) || /^(\d)\1+$/.test(digits)) return false;
  let sum = 0;
  let doubleDigit = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (doubleDigit) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

export function scanSensitiveContent(text: string): SensitiveFinding[] {
  const input = String(text || '');
  const findings: SensitiveFinding[] = [];

  for (const match of input.matchAll(CARD_CANDIDATE_RE)) {
    const digits = match[0].replace(/\D/g, '');
    if (passesLuhnCheck(digits)) {
      findings.push({ type: 'payment_card', label: 'Payment Card Number', preview: `••••${digits.slice(-4)}` });
    }
  }
  for (const match of input.matchAll(SSN_RE)) {
    findings.push({ type: 'ssn', label: 'Social Security Number', preview: `•••-••-${match[0].slice(-4)}` });
  }
  for (const match of input.matchAll(SECRET_KEY_RE)) {
    findings.push({ type: 'api_secret', label: 'API / Webhook Secret Key', preview: `${match[0].slice(0, 8)}••••` });
  }
  for (const _match of input.matchAll(BEARER_RE)) {
    findings.push({ type: 'bearer_token', label: 'Authorization Bearer Token', preview: 'Bearer ••••' });
  }
  return findings;
}

export function redactSensitiveContent(text: string): { text: string; redactedCount: number } {
  let out = String(text || '');
  let redactedCount = 0;
  out = out.replace(CARD_CANDIDATE_RE, (raw) => {
    const digits = raw.replace(/\D/g, '');
    if (passesLuhnCheck(digits)) {
      redactedCount++;
      return `[REDACTED_CARD_${digits.slice(-4)}]`;
    }
    return raw;
  });
  out = out.replace(SSN_RE, () => {
    redactedCount++;
    return '[REDACTED_SSN]';
  });
  out = out.replace(SECRET_KEY_RE, () => {
    redactedCount++;
    return '[REDACTED_SECRET]';
  });
  out = out.replace(BEARER_RE, () => {
    redactedCount++;
    return 'Bearer [REDACTED_TOKEN]';
  });
  return { text: out, redactedCount };
}

export function getMentionHandle(user: { name: string; email?: string }): string {
  if (user.email && user.email.includes('@')) {
    return user.email.split('@')[0].trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
  }
  return user.name.trim().split(/\s+/)[0].toLowerCase().replace(/[^a-z0-9_-]/g, '');
}

export function extractMentionedUsers<T extends { id?: string; name: string; email?: string; active?: boolean }>(
  text: string,
  users: T[],
  excludeUserName?: string,
): T[] {
  const input = String(text || '');
  const tokens = new Set<string>();
  for (const m of input.matchAll(/(?:^|[\s(])@([a-z0-9._-]{2,40})/gi)) {
    tokens.add(m[1].toLowerCase());
  }
  if (tokens.size === 0) return [];

  const matched: T[] = [];
  const seen = new Set<string>();
  for (const u of users || []) {
    if (u.active === false) continue;
    if (excludeUserName && u.name === excludeUserName) continue;
    const emailLocal = u.email && u.email.includes('@') ? u.email.split('@')[0].trim().toLowerCase() : '';
    const firstWord = u.name.trim().split(/\s+/)[0].toLowerCase().replace(/[^a-z0-9]/g, '');
    const collapsed = u.name.toLowerCase().replace(/[^a-z0-9]/g, '');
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

export function formatAuditEventSummary(entry: { type: string; detail?: Record<string, any> }): string {
  const d = entry.detail || {};
  switch (entry.type) {
    case 'inquiry_created':
      return `Created via ${d.source || 'UI'} (${d.priority || 'normal'} priority)`;
    case 'inquiry_approved':
    case 'draft_approved':
      return 'Approved draft for customer dispatch';
    case 'inquiry_rejected':
    case 'draft_rejected':
      return d.reason ? `Rejected draft: ${d.reason}` : 'Rejected draft';
    case 'draft_regenerated':
      return d.tone ? `Regenerated AI draft (${d.tone} tone)` : 'Regenerated AI draft';
    case 'ticket_reopened':
      return d.fromStatus === 'rejected'
        ? 'Resubmitted revised draft for approval'
        : d.fromStatus
          ? `Reopened ticket from ${String(d.fromStatus).replace('_', ' ')} to pending review`
          : 'Reopened ticket for review';
    case 'sla_priority_escalated':
      return d.overdueHours
        ? `Auto-escalated overdue ticket to HIGH priority (${d.overdueHours}h overdue)`
        : 'Auto-escalated overdue ticket to HIGH priority';
    case 'email_dispatched':
      return `Dispatched customer reply (${d.provider || 'mailer'})`;
    case 'draft_edited':
      return 'Edited reply draft';
    case 'ticket_assigned':
      return d.assignee ? `Assigned to ${d.assignee}` : 'Unassigned ticket';
    case 'internal_note_added':
      return Array.isArray(d.mentions) && d.mentions.length > 0
        ? `Added internal note (@mentioned ${d.mentions.join(', ')})`
        : 'Added internal note';
    case 'ticket_tags_updated':
      return Array.isArray(d.tags) && d.tags.length > 0 ? `Updated tags: #${d.tags.join(', #')}` : 'Cleared ticket tags';
    case 'ticket_triaged':
      return d.to ? `Re-triaged to ${d.to.category} · ${d.to.priority} priority` : 'Updated triage classification';
    case 'ticket_snoozed':
      return d.reason ? `Snoozed (${d.reason})` : 'Snoozed follow-up reminder';
    case 'ticket_unsnoozed':
      return 'Woken early from snooze';
    case 'ticket_snooze_woken':
      return 'Snoozed timer expired — returned to active queue';
    case 'ticket_archived':
      return 'Archived ticket';
    case 'ticket_restored':
      return 'Restored ticket from Archive';
    case 'ticket_merged':
      return d.sourceSubject ? `Merged duplicate ticket "${d.sourceSubject}"` : 'Merged duplicate ticket';
    case 'macro_executed':
      return d.macroName ? `Ran macro "${d.macroName}"` : 'Executed support macro';
    case 'draft_redacted':
      return `Redacted ${d.redactedCount ?? 1} sensitive item(s) in draft`;
    case 'customer_reply_received':
      return `Customer reply received (turn ${d.turnCount ?? 2})`;
    case 'ticket_rated':
      return `Customer submitted ${d.rating}/5 ★ CSAT rating`;
    case 'checklist_item_added':
      return d.text ? `Added checklist step: "${d.text}"` : 'Added verification checklist step';
    case 'checklist_item_updated':
      return d.done ? `Completed checklist step: "${d.text || ''}"` : `Reopened checklist step: "${d.text || ''}"`;
    case 'checklist_item_removed':
      return 'Removed checklist step';
    default:
      return entry.type.replace(/_/g, ' ');
  }
}

export interface PublicHelpArticle {
  id: string;
  title: string;
  category: string;
  keywords: string[];
  content: string;
}

export function filterPublicHelpArticles<T extends PublicHelpArticle>(
  articles: T[],
  query = '',
  category = 'all',
): T[] {
  const catLower = String(category || 'all').trim().toLowerCase();
  const base =
    catLower === 'all'
      ? articles
      : articles.filter((a) => String(a.category || 'general').toLowerCase() === catLower);

  const q = String(query || '').trim().toLowerCase();
  if (!q) return base;

  const words = q
    .split(/[^a-z0-9-]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);
  if (words.length === 0) return base;

  const scored: { article: T; score: number }[] = [];
  for (const article of base) {
    const titleLower = String(article.title || '').toLowerCase();
    const contentLower = String(article.content || '').toLowerCase();
    const kwList = (article.keywords || []).map((k) => String(k).toLowerCase());
    let score = 0;

    if (titleLower.includes(q)) score += 6;
    for (const w of words) {
      if (kwList.some((k) => k === w || k.includes(w))) score += 4;
      if (titleLower.includes(w)) score += 3;
      if (contentLower.includes(w)) score += 1;
    }
    if (score > 0) scored.push({ article, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.article);
}

export function computeChecklistProgress(
  checklist?: { done?: boolean }[] | null,
): { total: number; completed: number; pct: number } {
  const list = Array.isArray(checklist) ? checklist : [];
  const total = list.length;
  if (total === 0) return { total: 0, completed: 0, pct: 0 };
  const completed = list.filter((item) => Boolean(item?.done)).length;
  return { total, completed, pct: Math.round((completed / total) * 100) };
}

export interface AuditEntryLike {
  id: string;
  type: string;
  entityId: string;
  detail?: Record<string, any>;
  at: string;
}

export type AuditGroupKey = 'all' | 'inquiries' | 'approvals' | 'dispatch' | 'governance' | 'collaboration';

export function filterAuditLogsList<T extends AuditEntryLike>(
  logs: T[],
  opts: {
    group?: AuditGroupKey;
    role?: string;
    query?: string;
    fromDate?: string;
    toDate?: string;
  },
): T[] {
  const groupMatchers: Record<Exclude<AuditGroupKey, 'all'>, (t: string) => boolean> = {
    inquiries: (t) => t === 'inquiry_created' || t === 'customer_reply_received' || t === 'ticket_rated',
    approvals: (t) =>
      t.includes('draft_') ||
      t === 'bulk_approved' ||
      t === 'inquiry_approved' ||
      t === 'inquiry_rejected' ||
      t === 'ticket_reopened',
    dispatch: (t) => t.includes('send') || t.includes('sent') || t.includes('alert_') || t.includes('dispatched'),
    governance: (t) =>
      t.startsWith('rules_') ||
      t.startsWith('alerts_') ||
      t.startsWith('webhook_') ||
      t.startsWith('outbound_webhook_') ||
      t.startsWith('template_') ||
      t.startsWith('knowledge_') ||
      t.startsWith('playbook_') ||
      t.startsWith('macro_') ||
      t.startsWith('sla_') ||
      t.startsWith('contact_') ||
      t.startsWith('user_'),
    collaboration: (t) =>
      t.includes('assign') ||
      t.includes('note') ||
      t.includes('archive') ||
      t.includes('restore') ||
      t.includes('snooze') ||
      t.includes('triaged') ||
      t.includes('checklist') ||
      t.includes('tags_updated'),
  };

  const fromMs = opts.fromDate ? Date.parse(`${opts.fromDate.trim()}T00:00:00.000Z`) : NaN;
  const toMs = opts.toDate ? Date.parse(`${opts.toDate.trim()}T23:59:59.999Z`) : NaN;
  const roleLower = String(opts.role || 'all').trim().toLowerCase();
  const qLower = String(opts.query || '').trim().toLowerCase();

  return (logs || []).filter((log) => {
    if (opts.group && opts.group !== 'all') {
      const matchFn = groupMatchers[opts.group];
      if (matchFn && !matchFn(log.type)) return false;
    }
    if (roleLower && roleLower !== 'all') {
      const actorRole = String(log.detail?.role || '').toLowerCase();
      if (actorRole !== roleLower) return false;
    }
    const atMs = Date.parse(log.at);
    if (Number.isFinite(fromMs) && (!Number.isFinite(atMs) || atMs < fromMs)) return false;
    if (Number.isFinite(toMs) && (!Number.isFinite(atMs) || atMs > toMs)) return false;

    if (qLower) {
      const hay = `${log.type} ${log.entityId} ${JSON.stringify(log.detail || {})}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  });
}

export interface ContactHealthSummary {
  totalTickets: number;
  openTickets: number;
  breachedTickets: number;
  csatCount: number;
  avgCsat: number | null;
  lastTicketAt: string | null;
}

export function computeContactHealthSummary(
  email: string,
  inquiries: FlowInquiry[],
  rules: FlowRules,
  nowMs = Date.now(),
): ContactHealthSummary {
  const emailLower = String(email || '').trim().toLowerCase();
  if (!emailLower) {
    return { totalTickets: 0, openTickets: 0, breachedTickets: 0, csatCount: 0, avgCsat: null, lastTicketAt: null };
  }
  const matched = (inquiries || []).filter((inq) => inq.email.trim().toLowerCase() === emailLower);
  let openTickets = 0;
  let breachedTickets = 0;
  let csatCount = 0;
  let csatSum = 0;
  let lastMs = 0;
  let lastTicketAt: string | null = null;

  for (const inq of matched) {
    const isOpen = !inq.archivedAt && inq.status !== 'sent' && inq.status !== 'rejected';
    if (isOpen) {
      openTickets++;
      if (computeSlaBadge(inq, rules, nowMs).state === 'breached') {
        breachedTickets++;
      }
    }
    if (typeof inq.csat?.rating === 'number' && inq.csat.rating >= 1 && inq.csat.rating <= 5) {
      csatCount++;
      csatSum += inq.csat.rating;
    }
    const ts = Date.parse(inq.createdAt);
    if (Number.isFinite(ts) && ts > lastMs) {
      lastMs = ts;
      lastTicketAt = inq.createdAt;
    }
  }

  return {
    totalTickets: matched.length,
    openTickets,
    breachedTickets,
    csatCount,
    avgCsat: csatCount > 0 ? Number((csatSum / csatCount).toFixed(2)) : null,
    lastTicketAt,
  };
}

export function buildTicketBriefingMarkdown(
  item: FlowInquiry & { draft?: string; checklist?: { text: string; done?: boolean }[] },
  rules: FlowRules,
  nowMs = Date.now(),
): string {
  const sla = computeSlaBadge(item, rules, nowMs);
  const prog = computeChecklistProgress(item.checklist);
  const tagsLine = item.tags?.length ? item.tags.map((t) => `#${t}`).join(', ') : 'None';
  const checklistLines =
    item.checklist && item.checklist.length > 0
      ? item.checklist.map((c) => `- [${c.done ? 'x' : ' '}] ${c.text}`).join('\n')
      : '- No verification steps logged';

  return [
    `# Ticket #${item.id.slice(0, 8)} — ${item.subject}`,
    `- **Customer:** ${item.name} (${item.email})`,
    `- **Channel:** ${item.channel || 'web_form'} · **Status:** ${item.status}`,
    `- **Category / Priority:** ${item.classification.category} · ${item.classification.priority}`,
    `- **Owner:** ${item.assignee || 'Unassigned'} · **SLA:** ${sla.label}`,
    `- **Tags:** ${tagsLine}`,
    ...(prog.total > 0 ? [`- **Checklist:** ${prog.completed}/${prog.total} done (${prog.pct}%)`] : []),
    '',
    '## Latest Customer Message',
    item.message,
    '',
    '## Verification Checklist',
    checklistLines,
    ...(item.draft ? ['', '## Current Reply Draft', item.draft] : []),
  ].join('\n');
}
