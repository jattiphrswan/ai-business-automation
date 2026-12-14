import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  hasPermissionForUser,
  interpolateTemplateVars,
  computeSlaBadge,
  filterInquiriesList,
  computeAnalyticsSummary,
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
});
