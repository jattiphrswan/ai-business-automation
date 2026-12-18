/**
 * Compliance & Sensitive Data Scanner:
 * Detects and redacts unmasked payment cards (Luhn-verified), SSNs,
 * API/webhook secret keys, and Bearer tokens before outbound customer delivery.
 */

const CARD_CANDIDATE_RE = /\b(?:\d[ -]*?){13,19}\b/g;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const SECRET_KEY_RE =
  /\b(?:sk_(?:live|test)_[A-Za-z0-9]{10,}|whsec_[A-Za-z0-9]{10,}|fp_wh_[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,})\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._-]{16,}\b/g;

export function passesLuhn(digits) {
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

export function scanSensitiveContent(text) {
  const input = String(text || '');
  const findings = [];

  for (const match of input.matchAll(CARD_CANDIDATE_RE)) {
    const raw = match[0];
    const digits = raw.replace(/\D/g, '');
    if (passesLuhn(digits)) {
      findings.push({
        type: 'payment_card',
        label: 'Payment Card Number',
        preview: `••••${digits.slice(-4)}`,
      });
    }
  }

  for (const match of input.matchAll(SSN_RE)) {
    findings.push({
      type: 'ssn',
      label: 'Social Security Number',
      preview: `•••-••-${match[0].slice(-4)}`,
    });
  }

  for (const match of input.matchAll(SECRET_KEY_RE)) {
    findings.push({
      type: 'api_secret',
      label: 'API / Webhook Secret Key',
      preview: `${match[0].slice(0, 8)}••••`,
    });
  }

  for (const match of input.matchAll(BEARER_RE)) {
    findings.push({
      type: 'bearer_token',
      label: 'Authorization Bearer Token',
      preview: 'Bearer ••••',
    });
  }

  return findings;
}

export function redactSensitiveContent(text) {
  let out = String(text || '');
  let redactedCount = 0;

  out = out.replace(CARD_CANDIDATE_RE, (raw) => {
    const digits = raw.replace(/\D/g, '');
    if (passesLuhn(digits)) {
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
