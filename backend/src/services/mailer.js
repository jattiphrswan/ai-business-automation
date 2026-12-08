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
  const from = process.env.SMTP_FROM || 'FlowPilot Support <support@flowpilot.ai>';
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    return { provider: 'smtp', configured: true, from };
  }
  if (process.env.RESEND_API_KEY) {
    return { provider: 'resend', configured: true, from };
  }
  return { provider: 'simulated', configured: false, from };
}

function buildSmtpTransport() {
  const port = Number(process.env.SMTP_PORT || 587);
  return {
    port,
    transporter: nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    }),
  };
}

export async function verifyMailerConnection() {
  const status = getMailerStatus();
  if (status.provider === 'smtp') {
    const { port, transporter } = buildSmtpTransport();
    await transporter.verify();
    return {
      ok: true,
      provider: 'smtp',
      simulated: false,
      details: `SMTP handshake verified (${process.env.SMTP_HOST}:${port}).`,
    };
  }
  if (status.provider === 'resend') {
    return {
      ok: true,
      provider: 'resend',
      simulated: false,
      details: 'Resend API key configured and ready for outbound dispatch.',
    };
  }
  return {
    ok: true,
    provider: 'simulated',
    simulated: true,
    details: 'Simulated mode active (set SMTP_HOST/SMTP_USER/SMTP_PASS or RESEND_API_KEY for live delivery).',
  };
}

export async function sendTestEmail(toEmail, actorName = 'Administrator') {
  const testInquiry = {
    id: `verify-${crypto.randomUUID().slice(0, 8)}`,
    name: actorName,
    email: toEmail,
    subject: 'FlowPilot Outbound Email Verification',
    classification: { category: 'general' },
    draft: `Hi ${actorName},\n\nThis is a verified outbound email test from FlowPilot Operations.\n\nDelivery timestamp: ${new Date().toISOString()}`,
  };
  return sendCustomerEmail(testInquiry);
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
    const { transporter } = buildSmtpTransport();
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
