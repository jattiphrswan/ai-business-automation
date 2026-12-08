export const DEFAULT_PLAYBOOKS = [
  {
    id: 'pb-chargeback',
    name: 'Legal & Chargeback Immediate Escalation',
    enabled: true,
    matchField: 'text',
    matchOperator: 'contains',
    matchValue: 'chargeback',
    actions: {
      setPriority: 'high',
      forceApproval: true,
      assignTo: 'Sarah Chen (Billing)',
      upgradeContactTier: '',
      addNote: 'Playbook auto-escalated potential chargeback dispute for priority billing review.',
    },
    hitCount: 0,
    lastTriggeredAt: null,
  },
  {
    id: 'pb-vip-enterprise',
    name: 'VIP Enterprise Domain Fast-Track',
    enabled: true,
    matchField: 'email_domain',
    matchOperator: 'contains',
    matchValue: 'enterprise',
    actions: {
      setPriority: 'high',
      forceApproval: true,
      assignTo: '',
      upgradeContactTier: 'vip',
      addNote: 'Enterprise domain detected — contact upgraded to VIP SLA.',
    },
    hitCount: 0,
    lastTriggeredAt: null,
  },
];

function matchesCondition(playbook, inquiryData, category) {
  const needle = String(playbook.matchValue || '').toLowerCase().trim();
  if (!needle) return false;

  let haystack = '';
  switch (playbook.matchField) {
    case 'category':
      haystack = String(category || '').toLowerCase();
      break;
    case 'channel':
      haystack = String(inquiryData.channel || 'web_form').toLowerCase();
      break;
    case 'email_domain': {
      const email = String(inquiryData.email || '').toLowerCase();
      haystack = email.includes('@') ? email.split('@')[1] : email;
      break;
    }
    case 'text':
    default:
      haystack = `${inquiryData.subject || ''} ${inquiryData.message || ''}`.toLowerCase();
      break;
  }

  if (playbook.matchOperator === 'equals') {
    return haystack === needle;
  }
  return haystack.includes(needle);
}

/**
 * Evaluates active conditional playbooks against an incoming inquiry and
 * returns merged priority, approval, routing, CRM tier, and note actions.
 */
export function evaluatePlaybooks({ inquiryData, category, playbooks = [] }) {
  const matchedPlaybooks = [];
  let setPriority = '';
  let forceApproval = false;
  let assignTo = '';
  let upgradeContactTier = '';
  const autoNotes = [];

  for (const pb of playbooks) {
    if (!pb || !pb.enabled) continue;
    if (!matchesCondition(pb, inquiryData, category)) continue;

    matchedPlaybooks.push({ id: pb.id, name: pb.name });
    const actions = pb.actions || {};

    if (actions.setPriority === 'high') setPriority = 'high';
    else if (actions.setPriority === 'normal' && setPriority !== 'high') setPriority = 'normal';

    if (actions.forceApproval) forceApproval = true;
    if (actions.assignTo) assignTo = actions.assignTo;
    if (actions.upgradeContactTier === 'vip') upgradeContactTier = 'vip';
    else if (actions.upgradeContactTier === 'enterprise' && upgradeContactTier !== 'vip') {
      upgradeContactTier = 'enterprise';
    }
    if (actions.addNote) autoNotes.push({ playbookName: pb.name, text: actions.addNote });
  }

  return {
    matchedPlaybooks,
    setPriority,
    forceApproval,
    assignTo,
    upgradeContactTier,
    autoNotes,
  };
}
