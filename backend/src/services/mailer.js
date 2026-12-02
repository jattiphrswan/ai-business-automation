import crypto from 'node:crypto';
import nodemailer from 'nodemailer';

/**
 * Replaces supported {{variable}} placeholders in drafts or templates.
 */
export function interpolateTemplate(text, inquiry) {
  const vars = {
    name: inquiry.name || 'Customer',
    email: inquiry.email || '',
    subject: inquiry.subject || '',
    category: inquiry.classification?.category || 'general',
    refid: (inquiry.id || '').slice(0, 8),
  };

  return String(text || '').replace(/\{\{\s*(name|email|subject|category|refId)\s*\}\}/gi, (_match, key) => {
    return vars[key.toLowerCase()] ?? '';
  });
}

export function getMailerStatus() {
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    return { provider: 'smtp', configured: true };
  }
  if (process.env.RESEND_API_KEY) {
    return { provider: 'resend', configured: true };
  }
  return { provider: 'simulated', configured: false };
}

/**
 * Dispatches an approved response via SMTP (Nodemailer), Resend API,
 * or local simulation mode when outbound mail credentials are unset.
 */
export async function sendCustomerEmail(inquiry) {
  const from = process.env.SMTP_FROM || 'FlowPilot Support <support@flowpilot.ai>';
  const subject = `Re: ${inquiry.subject} [Ref #${inquiry.id.slice(0, 8)}]`;
  const text = interpolateTemplate(inquiry.draft, inquiry);
  const status = getMailerStatus();

  if (status.provider === 'smtp') {
    const port = Number(process.env.SMTP_PORT || 587);
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });

    const info = await transporter.sendMail({ from, to: inquiry.email, subject, text });
    return { provider: 'smtp', messageId: info.messageId, renderedBody: text };
  }

  if (status.provider === 'resend') {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      },
      body: JSON.stringify({ from, to: [inquiry.email], subject, text }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.message || `Resend API error (${res.status})`);
    }
    return { provider: 'resend', messageId: data.id || `resend_${crypto.randomUUID().slice(0, 8)}`, renderedBody: text };
  }

  return {
    provider: 'simulated',
    messageId: `sim_${crypto.randomUUID().slice(0, 12)}`,
    renderedBody: text,
  };
}
