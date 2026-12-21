/**
 * Outbound Alert Service:
 * Sends Slack, Discord, or structured JSON webhook notifications on escalations,
 * high-priority tickets, or customer dispatches, plus HMAC-signed outbound event webhooks.
 */
import crypto from 'node:crypto';

export function formatAlertPayload(provider, eventType, details) {
  const titleMap = {
    escalation_required: '⚠️ FlowPilot Escalation Required',
    high_priority_inquiry: '🚨 High-Priority Customer Inquiry',
    response_dispatched: '✉️ Customer Response Dispatched',
    sla_breach_alert: '⏰ FlowPilot SLA Breach Alert',
    low_csat_alert: '⭐ Low Customer Satisfaction Rating',
    operations_digest: '📊 FlowPilot Operations Digest',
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

export function signWebhookPayload(secret, rawBody) {
  return `sha256=${crypto.createHmac('sha256', String(secret || '')).update(String(rawBody || '')).digest('hex')}`;
}

export async function dispatchOutboundEventWebhooks(store, eventName, data = {}, options = {}) {
  const subs = Array.isArray(store?.outboundWebhooks) ? store.outboundWebhooks : [];
  const targets = subs.filter((sub) => {
    if (options.targetId && sub.id !== options.targetId) return false;
    if (!options.force && !sub.enabled) return false;
    if (!options.targetId && Array.isArray(sub.events) && !sub.events.includes(eventName)) return false;
    return true;
  });

  if (targets.length === 0) return [];
  if (!Array.isArray(store.outboundWebhookLogs)) store.outboundWebhookLogs = [];

  const results = [];
  for (const sub of targets) {
    const deliveryId = crypto.randomUUID();
    const at = new Date().toISOString();
    const envelope = {
      id: deliveryId,
      event: eventName,
      timestamp: at,
      service: 'FlowPilot',
      data,
    };
    const rawBody = JSON.stringify(envelope);
    const headers = {
      'Content-Type': 'application/json',
      'X-FlowPilot-Event': eventName,
      'X-FlowPilot-Delivery': deliveryId,
    };
    if (sub.signingSecret) {
      headers['X-FlowPilot-Signature'] = signWebhookPayload(sub.signingSecret, rawBody);
    }

    const started = Date.now();
    let status = 0;
    let ok = false;
    let error = null;

    try {
      const res = await fetch(sub.url, {
        method: 'POST',
        headers,
        body: rawBody,
        signal: AbortSignal.timeout(4000),
      });
      status = res.status;
      ok = res.ok;
      if (!res.ok) error = `HTTP ${res.status}`;
    } catch (err) {
      error = err?.message || 'Delivery failed';
    }

    const logEntry = {
      id: deliveryId,
      subscriptionId: sub.id,
      subscriptionName: sub.name,
      url: sub.url,
      event: eventName,
      status,
      ok,
      latencyMs: Date.now() - started,
      payloadData: data,
      ...(error ? { error } : {}),
      at,
    };
    store.outboundWebhookLogs.unshift(logEntry);
    results.push(logEntry);
  }

  store.outboundWebhookLogs = store.outboundWebhookLogs.slice(0, 30);
  return results;
}
