/**
 * Outbound Alert Service:
 * Sends Slack, Discord, or structured JSON webhook notifications on escalations,
 * high-priority tickets, or customer dispatches without blocking request latency.
 */

export function formatAlertPayload(provider, eventType, details) {
  const titleMap = {
    escalation_required: '⚠️ FlowPilot Escalation Required',
    high_priority_inquiry: '🚨 High-Priority Customer Inquiry',
    response_dispatched: '✉️ Customer Response Dispatched',
    sla_breach_alert: '⏰ FlowPilot SLA Breach Alert',
    low_csat_alert: '⭐ Low Customer Satisfaction Rating',
    test_alert: '🔔 FlowPilot Test Alert',
  };

  const title = titleMap[eventType] || 'FlowPilot Notification';
  const summary = details.subject
    ? `${title}\n*Customer:* ${details.name} (${details.email})\n*Category:* ${details.category} · *Status:* ${details.status}\n*Subject:* ${details.subject}`
    : `${title}\n${details.message || 'Alert channel verified cleanly.'}`;

  if (provider === 'discord') {
    return { content: summary.replace(/\*/g, '**') };
  }
  if (provider === 'slack') {
    return { text: summary };
  }
  return {
    event: eventType,
    service: 'FlowPilot',
    timestamp: new Date().toISOString(),
    ...details,
  };
}

export async function sendAlertNotification(alertsConfig, eventType, details, forceSend = false) {
  const url = String(alertsConfig?.webhookUrl || '').trim();
  if (!url || (!alertsConfig?.enabled && !forceSend)) {
    return { sent: false, skipped: true };
  }
  if (!/^https?:\/\//i.test(url)) {
    return { sent: false, error: 'Webhook URL must start with http:// or https://' };
  }

  const payload = formatAlertPayload(alertsConfig.provider || 'slack', eventType, details);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      return { sent: false, status: res.status, error: `Endpoint responded with HTTP ${res.status}` };
    }
    return { sent: true, status: res.status };
  } catch (err) {
    return { sent: false, error: err.message };
  }
}
