import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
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
  redactSensitiveContent,
  collectUniqueTags,
  buildOperationsDigestMarkdown,
  isTicketSnoozed,
  formatSnoozeCountdown,
  getMentionHandle,
  extractMentionedUsers,
  formatAuditEventSummary,
  filterPublicHelpArticles,
  computeChecklistProgress,
  filterAuditLogsList,
  computeContactHealthSummary,
  buildTicketBriefingMarkdown,
  computeAvgResolutionHours,
  computeDailyTrend,
} from '../src/utils/flowpilot.ts';
import type { FlowInquiry } from '../src/utils/flowpilot.ts';

const rules = { slaHighPriorityHours: 2, slaNormalPriorityHours: 24 };
const baseNow = Date.parse('2026-12-08T12:00:00.000Z');

const sampleInquiries: FlowInquiry[] = [
  {
    id: 'abcdef12-0000-0000-0000-000000000001',
    name: 'Ada Lovelace',
    email: 'ada@analytical.io',
    subject: 'Enterprise SLA Quote',
    message: 'Need pricing for 100 seats ASAP.',
    channel: 'email',
    status: 'pending_approval',
    assignee: 'Sarah Chen (Billing)',
    createdAt: '2026-12-08T08:00:00.000Z',
    slaDeadline: '2026-12-08T10:00:00.000Z',
    classification: { category: 'billing', priority: 'high', requiresApproval: true, confidence: 0.9 },
  },
  {
    id: 'abcdef12-0000-0000-0000-000000000002',
    name: 'Linus Torvalds',
    email: 'linus@kernel.org',
    subject: '2FA Reset',
    message: 'Locked out of workspace.',
    channel: 'web_form',
    status: 'draft_ready',
    createdAt: '2026-12-08T11:30:00.000Z',
    slaDeadline: '2026-12-08T12:20:00.000Z',
    slaTargetHours: 2,
    classification: { category: 'account', priority: 'high', requiresApproval: false, confidence: 0.8 },
  },
  {
    id: 'abcdef12-0000-0000-0000-000000000003',
    name: 'Grace Hopper',
    email: 'grace@navy.mil',
    subject: 'Resolved Ticket',
    message: 'Everything works now.',
    channel: 'whatsapp',
    status: 'sent',
    assignee: 'Marcus Vance (Tech Ops)',
    archivedAt: '2026-12-08T11:00:00.000Z',
    createdAt: '2026-12-08T06:00:00.000Z',
    classification: { category: 'support', priority: 'normal', requiresApproval: false, confidence: 0.95 },
  },
];

describe('FlowPilot Frontend Utilities Suite', () => {
  it('enforces admin, employee, and inactive account permissions', () => {
    assert.equal(hasPermissionForUser(null, 'viewAllTickets'), false);
    assert.equal(hasPermissionForUser({ role: 'admin', active: false }, 'manageUsers'), false);
    assert.equal(hasPermissionForUser({ role: 'admin', active: true }, 'manageUsers'), true);
    assert.equal(
      hasPermissionForUser({ role: 'employee', active: true, permissions: { viewAllTickets: false, editDrafts: true } }, 'viewAllTickets'),
      false
    );
    assert.equal(
      hasPermissionForUser({ role: 'employee', active: true, permissions: { viewAllTickets: true } }, 'viewAllTickets'),
      true
    );
  });

  it('interpolates template placeholders cleanly', () => {
    const out = interpolateTemplateVars(
      'Hi {{name}} ({{email}}), Ref {{refId}} for {{subject}} in {{category}}.',
      sampleInquiries[0]
    );
    assert.equal(
      out,
      'Hi Ada Lovelace (ada@analytical.io), Ref abcdef12 for Enterprise SLA Quote in billing.'
    );
  });

  it('computes breached, at-risk, on-track, and met SLA badges', () => {
    assert.equal(computeSlaBadge(sampleInquiries[0], rules, baseNow).state, 'breached');
    assert.equal(computeSlaBadge(sampleInquiries[0], rules, baseNow).label, 'Breached 2h');
    assert.equal(computeSlaBadge(sampleInquiries[1], rules, baseNow).state, 'at-risk');
    assert.equal(computeSlaBadge(sampleInquiries[2], rules, baseNow).state, 'met');
  });

  it('filters inquiries across archived, approval queue, unassigned, owner, and search', () => {
    const active = filterInquiriesList(sampleInquiries, {
      activeTab: 'inquiries',
      selectedContactEmail: null,
      selectedStatus: 'all',
      selectedCategory: 'all',
      selectedOwner: 'all',
      searchQuery: '',
    });
    assert.equal(active.length, 2);

    const archived = filterInquiriesList(sampleInquiries, {
      activeTab: 'archived',
      selectedContactEmail: null,
      selectedStatus: 'all',
      selectedCategory: 'all',
      selectedOwner: 'all',
      searchQuery: '',
    });
    assert.equal(archived.length, 1);
    assert.equal(archived[0].email, 'grace@navy.mil');

    const unassigned = filterInquiriesList(sampleInquiries, {
      activeTab: 'inquiries',
      selectedContactEmail: null,
      selectedStatus: 'all',
      selectedCategory: 'all',
      selectedOwner: 'unassigned',
      searchQuery: 'linus',
    });
    assert.equal(unassigned.length, 1);
    assert.equal(unassigned[0].email, 'linus@kernel.org');
  });

  it('computes accurate SLA analytics summary metrics', () => {
    const summary = computeAnalyticsSummary(sampleInquiries, rules, baseNow);
    assert.equal(summary.highPriorityPct, 67);
    assert.equal(summary.escalationRate, 33);
    assert.equal(summary.approvedTotal, 1);
    assert.equal(summary.sentTotal, 1);
    assert.equal(summary.slaBreachedCount, 1);
    assert.equal(summary.avgConfidence, 88);
    assert.equal(summary.csatCount, 0);
    assert.equal(summary.avgCsat, null);
  });

  it('computes CSAT average, positive rate, and star distribution metrics', () => {
    const ratedInquiries: FlowInquiry[] = [
      { ...sampleInquiries[0], csat: { rating: 5, comment: 'Fast help', ratedAt: '2026-12-08T12:00:00.000Z' } },
      { ...sampleInquiries[1], csat: { rating: 4, ratedAt: '2026-12-08T12:05:00.000Z' } },
      { ...sampleInquiries[2], csat: { rating: 2, comment: 'Took too long', ratedAt: '2026-12-08T12:10:00.000Z' } },
    ];
    const summary = computeAnalyticsSummary(ratedInquiries, rules, baseNow);
    assert.equal(summary.csatCount, 3);
    assert.equal(summary.avgCsat, 3.67);
    assert.equal(summary.positiveCsatPct, 67);
    assert.equal(summary.csatDistribution.find((d) => d.stars === 5)?.count, 1);
    assert.equal(summary.csatDistribution.find((d) => d.stars === 4)?.count, 1);
    assert.equal(summary.csatDistribution.find((d) => d.stars === 2)?.count, 1);
    assert.equal(summary.csatDistribution.find((d) => d.stars === 1)?.count, 0);
  });

  it('computes per-agent workload, breaches, CSAT, and unassigned open count', () => {
    const withCsat: FlowInquiry[] = [
      { ...sampleInquiries[0], csat: { rating: 5, ratedAt: '2026-12-08T12:00:00.000Z' } },
      sampleInquiries[1],
      { ...sampleInquiries[2], csat: { rating: 4, ratedAt: '2026-12-08T12:05:00.000Z' } },
    ];
    const lb = computeAgentLeaderboard(withCsat, rules, ['Sarah Chen (Billing)', 'Priya Patel (Support)'], baseNow);
    assert.equal(lb.unassignedOpen, 1);
    const sarah = lb.agents.find((a) => a.name === 'Sarah Chen (Billing)')!;
    assert.equal(sarah.activeCount, 1);
    assert.equal(sarah.breachedCount, 1);
    assert.equal(sarah.avgCsat, 5);
    const marcus = lb.agents.find((a) => a.name === 'Marcus Vance (Tech Ops)')!;
    assert.equal(marcus.activeCount, 0);
    assert.equal(marcus.sentCount, 1);
    assert.equal(marcus.avgCsat, 4);
    const priya = lb.agents.find((a) => a.name === 'Priya Patel (Support)')!;
    assert.equal(priya.totalHandled, 0);
  });

  it('finds related non-archived, non-rejected sibling tickets for the same customer', () => {
    const dupPool: FlowInquiry[] = [
      ...sampleInquiries,
      {
        ...sampleInquiries[0],
        id: 'abcdef12-0000-0000-0000-000000000099',
        subject: 'Follow-up Enterprise Seat Question',
        createdAt: '2026-12-08T10:30:00.000Z',
        status: 'draft_ready',
      },
      {
        ...sampleInquiries[0],
        id: 'abcdef12-0000-0000-0000-000000000098',
        subject: 'Rejected Old Quote',
        createdAt: '2026-12-08T07:00:00.000Z',
        status: 'rejected',
      },
    ];
    const related = findRelatedOpenTickets(sampleInquiries[0], dupPool);
    assert.equal(related.length, 1);
    assert.equal(related[0].id, 'abcdef12-0000-0000-0000-000000000099');
  });

  it('filters tickets cleanly with Quick View presets', () => {
    const withLowCsat: FlowInquiry[] = [
      sampleInquiries[0],
      sampleInquiries[1],
      { ...sampleInquiries[2], csat: { rating: 2, ratedAt: '2026-12-08T12:00:00.000Z' } },
    ];
    assert.equal(applyQuickViewPreset(withLowCsat, 'mine', 'Sarah Chen (Billing)', rules, baseNow).length, 1);
    assert.equal(applyQuickViewPreset(withLowCsat, 'unassigned', 'Sarah Chen (Billing)', rules, baseNow).length, 1);
    assert.equal(applyQuickViewPreset(withLowCsat, 'sla_risk', 'Sarah Chen (Billing)', rules, baseNow).length, 2);
    assert.equal(applyQuickViewPreset(withLowCsat, 'low_csat', 'Sarah Chen (Billing)', rules, baseNow).length, 1);
  });

  it('builds RBAC-filtered Command Palette items and searches across inquiries and contacts', () => {
    const restricted = buildCommandPaletteResults('', {
      user: { role: 'employee', active: true, permissions: { editDrafts: true } },
      inquiries: sampleInquiries,
      contacts: [{ id: 'c1', name: 'Ada Lovelace', email: 'ada@analytical.io', tier: 'vip' }],
    });
    assert.equal(restricted.some((x) => x.tabTarget === 'users'), false);
    assert.equal(restricted.some((x) => x.actionId === 'rebalance'), false);

    const adminMatch = buildCommandPaletteResults('enterprise', {
      user: { role: 'admin', active: true },
      inquiries: sampleInquiries,
      contacts: [{ id: 'c1', name: 'Ada Lovelace', email: 'ada@analytical.io', tier: 'vip' }],
    });
    assert.ok(adminMatch.some((x) => x.inquiryId === sampleInquiries[0].id));

    const contactMatch = buildCommandPaletteResults('ada@analytical.io', {
      user: { role: 'admin', active: true },
      inquiries: sampleInquiries,
      contacts: [{ id: 'c1', name: 'Ada Lovelace', email: 'ada@analytical.io', tier: 'vip' }],
    });
    assert.ok(contactMatch.some((x) => x.contactEmail === 'ada@analytical.io'));
  });

  it('detects and redacts Luhn cards, SSNs, and API/Bearer secrets without flagging normal invoice text', () => {
    assert.equal(scanSensitiveContent('Invoice #INV-9042 total is $1200 for order 1234567890123.').length, 0);

    const dirty =
      'Card 4111-1111-1111-1111, SSN 123-45-6789, key sk_live_9876543210abcdef, Bearer abcdefghijklmnopqrstuvwx';
    const findings = scanSensitiveContent(dirty);
    assert.equal(findings.length, 4);

    const redacted = redactSensitiveContent(dirty);
    assert.equal(redacted.redactedCount, 4);
    assert.match(redacted.text, /\[REDACTED_CARD_1111\]/);
    assert.match(redacted.text, /\[REDACTED_SSN\]/);
    assert.match(redacted.text, /\[REDACTED_SECRET\]/);
    assert.match(redacted.text, /Bearer \[REDACTED_TOKEN\]/);
    assert.equal(scanSensitiveContent(redacted.text).length, 0);
  });

  it('collects unique tags sorted by frequency and filters inquiries by selectedTag', () => {
    const tagged: FlowInquiry[] = [
      { ...sampleInquiries[0], tags: ['vip-escalation', 'billing-audit'] },
      { ...sampleInquiries[1], tags: ['vip-escalation', '2fa'] },
      sampleInquiries[2],
    ];
    const tags = collectUniqueTags(tagged);
    assert.deepEqual(tags, ['vip-escalation', '2fa', 'billing-audit']);

    const byTag = filterInquiriesList(tagged, {
      activeTab: 'inquiries',
      selectedContactEmail: null,
      selectedStatus: 'all',
      selectedCategory: 'all',
      selectedOwner: 'all',
      selectedTag: '2fa',
      searchQuery: '',
    });
    assert.equal(byTag.length, 1);
    assert.equal(byTag[0].id, sampleInquiries[1].id);
  });

  it('formats Operations Digest snapshot cleanly into Markdown', () => {
    const md = buildOperationsDigestMarkdown({
      periodHours: 24,
      generatedAt: '2026-12-18T10:00:00.000Z',
      generatedBy: 'Operations Manager',
      receivedInWindow: 12,
      sentInWindow: 9,
      pendingApprovalCount: 2,
      unassignedOpenCount: 1,
      slaBreachedCount: 0,
      slaAtRiskCount: 1,
      csatCount: 4,
      avgCsat: 4.75,
      topCategories: [{ name: 'billing', count: 6 }],
      topTags: [{ name: 'vip-escalation', count: 3 }],
    });
    assert.match(md, /# FlowPilot Operations Digest \(Last 24h\)/);
    assert.match(md, /Tickets Received \(24h\):\*\* 12/);
    assert.match(md, /4\.75\/5 across 4 response\(s\)/);
    assert.match(md, /#vip-escalation \(3\)/);
  });

  it('includes per-user Saved Views inside Command Palette results', () => {
    const res = buildCommandPaletteResults('vip billing', {
      user: { role: 'employee', active: true, permissions: {} },
      inquiries: [],
      savedViews: [
        {
          id: 'view-1',
          name: 'VIP Billing Escalations',
          activeTab: 'inquiries',
          selectedCategory: 'billing',
          selectedStatus: 'pending_approval',
          selectedOwner: 'all',
          selectedTag: 'vip-escalation',
          quickView: 'sla_risk',
          searchQuery: '',
        },
      ],
    });
    assert.equal(res.length, 1);
    assert.equal(res[0].group, 'Saved Views');
    assert.equal(res[0].savedView?.id, 'view-1');
  });

  it('handles snooze helpers, Quick View filtering, and SLA exclusion cleanly', () => {
    const snoozedInq: FlowInquiry = {
      ...sampleInquiries[0],
      id: 'snooze-inq-1',
      snooze: {
        until: new Date(baseNow + 90 * 60 * 1000).toISOString(),
        reason: 'Waiting on carrier verification',
      },
    };
    const expiredSnoozeInq: FlowInquiry = {
      ...sampleInquiries[1],
      id: 'snooze-inq-2',
      snooze: {
        until: new Date(baseNow - 60 * 1000).toISOString(),
        reason: 'Already due',
      },
    };

    assert.equal(isTicketSnoozed(snoozedInq, baseNow), true);
    assert.equal(isTicketSnoozed(expiredSnoozeInq, baseNow), false);
    assert.equal(formatSnoozeCountdown(new Date(baseNow + 30 * 60000).toISOString(), baseNow), '30m');
    assert.equal(formatSnoozeCountdown(new Date(baseNow + 3 * 3600000).toISOString(), baseNow), '3h');
    assert.equal(formatSnoozeCountdown(new Date(baseNow - 5000).toISOString(), baseNow), 'Due now');

    const mixed = [snoozedInq, expiredSnoozeInq];
    assert.deepEqual(
      applyQuickViewPreset(mixed, 'snoozed', 'Sarah Chen (Billing)', rules, baseNow).map((x) => x.id),
      ['snooze-inq-1'],
    );
    assert.equal(
      applyQuickViewPreset(mixed, 'sla_risk', 'Sarah Chen (Billing)', rules, baseNow).some((x) => x.id === 'snooze-inq-1'),
      false,
    );
  });

  it('extracts unique active teammate @mentions while ignoring email domains and inactive users', () => {
    const team = [
      { id: 'u1', name: 'Sarah Chen (Billing)', email: 'sarah@flowpilot.ai', active: true },
      { id: 'u2', name: 'Marcus Vance (Tech Ops)', email: 'marcus@flowpilot.ai', active: true },
      { id: 'u3', name: 'Former Agent', email: 'former@flowpilot.ai', active: false },
    ];
    assert.equal(getMentionHandle(team[0]), 'sarah');
    const matched = extractMentionedUsers(
      'Hey @sarah please check customer@example.com with @Marcus and @former!',
      team,
      'Marcus Vance (Tech Ops)',
    );
    assert.deepEqual(matched.map((u) => u.id), ['u1']);
  });

  it('formats audit event summaries clearly across lifecycle event types', () => {
    assert.equal(
      formatAuditEventSummary({ type: 'ticket_triaged', detail: { to: { category: 'billing', priority: 'high' } } }),
      'Re-triaged to billing · high priority',
    );
    assert.equal(
      formatAuditEventSummary({ type: 'internal_note_added', detail: { mentions: ['Sarah Chen (Billing)'] } }),
      'Added internal note (@mentioned Sarah Chen (Billing))',
    );
    assert.equal(
      formatAuditEventSummary({ type: 'macro_executed', detail: { macroName: 'Escalate Billing Review' } }),
      'Ran macro "Escalate Billing Review"',
    );
    assert.equal(formatAuditEventSummary({ type: 'custom_sync_event' }), 'custom sync event');
  });

  it('ranks and filters public Help Center articles for self-service ticket deflection', () => {
    const articles = [
      { id: '1', title: 'Refund & Chargeback SLA Policy', category: 'billing', keywords: ['refund', 'invoice'], content: 'Refunds take 3-5 business days.' },
      { id: '2', title: '2FA Lockout Recovery', category: 'account', keywords: ['2fa', 'password', 'login'], content: 'Reset authenticator tokens securely.' },
    ];
    assert.equal(filterPublicHelpArticles(articles, 'refund invoice').length, 1);
    assert.equal(filterPublicHelpArticles(articles, 'refund invoice')[0].id, '1');
    assert.equal(filterPublicHelpArticles(articles, '', 'account').map((a) => a.id).join(','), '2');
  });

  it('computes checklist progress counts and percentages accurately', () => {
    assert.deepEqual(computeChecklistProgress([]), { total: 0, completed: 0, pct: 0 });
    assert.deepEqual(
      computeChecklistProgress([{ done: true }, { done: false }, { done: true }]),
      { total: 3, completed: 2, pct: 67 },
    );
  });

  it('filters audit trail entries by group, role, query, and inclusive date range', () => {
    const entries = [
      { id: '1', type: 'ticket_triaged', entityId: 'e1', detail: { role: 'manager', actor: 'Ops' }, at: '2026-12-10T10:00:00.000Z' },
      { id: '2', type: 'rules_updated', entityId: 'e2', detail: { role: 'admin', actor: 'SysAdmin' }, at: '2026-12-20T15:30:00.000Z' },
      { id: '3', type: 'checklist_item_added', entityId: 'e3', detail: { role: 'employee', actor: 'Sarah' }, at: '2026-12-22T23:50:00.000Z' },
    ];
    assert.deepEqual(
      filterAuditLogsList(entries, { fromDate: '2026-12-15', toDate: '2026-12-21' }).map((e) => e.id),
      ['2'],
    );
    assert.deepEqual(
      filterAuditLogsList(entries, { group: 'collaboration', role: 'employee' }).map((e) => e.id),
      ['3'],
    );
  });

  it('computes CRM contact health summary across open, breached, and CSAT metrics', () => {
    const adaHealth = computeContactHealthSummary('ada@analytical.io', sampleInquiries, rules, baseNow);
    assert.equal(adaHealth.totalTickets, 1);
    assert.equal(adaHealth.openTickets, 1);
    assert.equal(adaHealth.breachedTickets, 1);
    assert.equal(adaHealth.avgCsat, null);
  });

  it('builds complete Markdown case briefing snapshots per ticket', () => {
    const md = buildTicketBriefingMarkdown(
      {
        ...sampleInquiries[0],
        tags: ['vip-escalation'],
        checklist: [{ text: 'Confirm contract SLA', done: true }],
        draft: 'Hi Ada, we are preparing your quote.',
      },
      rules,
      baseNow,
    );
    assert.match(md, /# Ticket #abcdef12 — Enterprise SLA Quote/);
    assert.match(md, /#vip-escalation/);
    assert.match(md, /- \[x\] Confirm contract SLA/);
    assert.match(md, /## Current Reply Draft/);
  });

  it('computes resolution latency and 7-day volume/dispatch trend buckets accurately', () => {
    const items = [
      { createdAt: '2026-12-08T08:00:00.000Z', sentAt: '2026-12-08T10:00:00.000Z' },
      { createdAt: '2026-12-07T09:00:00.000Z', sentAt: '2026-12-08T09:00:00.000Z' },
      { createdAt: '2026-12-08T11:00:00.000Z' },
    ];
    assert.equal(computeAvgResolutionHours(items), 13);
    const trend = computeDailyTrend(items, 7, baseNow);
    assert.equal(trend.length, 7);
    const todayBucket = trend.find((b) => b.date === '2026-12-08');
    assert.deepEqual(todayBucket, { date: '2026-12-08', received: 2, sent: 2 });
  });

  it('summarizes draft rejections, reopen events, and includes ticket_reopened in approvals audit group', () => {
    assert.equal(
      formatAuditEventSummary({ type: 'draft_rejected', detail: { reason: 'Missing ETA' } }),
      'Rejected draft: Missing ETA',
    );
    assert.equal(
      formatAuditEventSummary({ type: 'ticket_reopened', detail: { fromStatus: 'rejected' } }),
      'Resubmitted revised draft for approval',
    );
    assert.equal(
      formatAuditEventSummary({ type: 'ticket_reopened', detail: { fromStatus: 'sent' } }),
      'Reopened ticket from sent to pending review',
    );
    const logs = [
      { id: '1', type: 'ticket_reopened', entityId: 'i1', detail: { role: 'employee' }, at: '2026-12-22T10:00:00.000Z' },
      { id: '2', type: 'contact_updated', entityId: 'c1', detail: { role: 'admin' }, at: '2026-12-22T10:05:00.000Z' },
    ];
    assert.deepEqual(
      filterAuditLogsList(logs, { group: 'approvals' }).map((l) => l.id),
      ['1'],
    );
    assert.equal(
      formatAuditEventSummary({ type: 'sla_priority_escalated', detail: { overdueHours: 4 } }),
      'Auto-escalated overdue ticket to HIGH priority (4h overdue)',
    );
  });
});
