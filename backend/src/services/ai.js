/**
 * AI Provider Service:
 * Automatically uses Google Gemini or OpenAI when an API key is configured.
 * Seamlessly falls back to local rules-based engine if no keys are present.
 */

// Local fallback rules
const categoryKeywords = [
  { category: 'billing', terms: ['invoice', 'refund', 'payment', 'charged', 'billing', 'chargeback', 'subscription'] },
  { category: 'sales', terms: ['pricing', 'quote', 'demo', 'purchase', 'buy', 'enterprise', 'discount', 'contract'] },
  { category: 'support', terms: ['broken', 'error', 'bug', 'not working', 'help', 'crash', 'down', 'issue'] },
  { category: 'account', terms: ['password', 'login', 'access', 'account', '2fa', 'reset'] },
];

const sensitiveTerms = ['refund', 'legal', 'lawsuit', 'lawyer', 'delete my data', 'security breach', 'chargeback', 'cancel contract'];
const urgentTerms = ['urgent', 'asap', 'emergency', 'outage', 'critical', 'immediately', 'down'];

/**
 * Matches relevant Knowledge Base articles using keyword overlap and category relevance.
 */
export function matchKnowledgeArticles(text, category = '', knowledgeBase = []) {
  if (!Array.isArray(knowledgeBase) || knowledgeBase.length === 0) return [];
  const haystack = String(text || '').toLowerCase();
  const scored = [];

  for (const article of knowledgeBase) {
    if (!article || !article.title || !article.content) continue;
    const keywords = Array.isArray(article.keywords) ? article.keywords : [];
    const hits = keywords.filter((kw) => kw && haystack.includes(String(kw).toLowerCase())).length;
    const catMatch = category && article.category === category ? 1 : 0;
    const score = hits * 3 + catMatch;
    if (hits > 0 || (catMatch && haystack.length > 0)) {
      scored.push({ article, score, hits });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .filter((entry) => entry.hits > 0 || scored[0]?.hits === 0)
    .slice(0, 2)
    .map((entry) => entry.article);
}

function localAnalyze(name, subject, message, knowledgeBase = []) {
  const text = `${subject} ${message}`.toLowerCase();
  const category = categoryKeywords.find((group) => group.terms.some((term) => text.includes(term)))?.category || 'general';
  const isSensitive = sensitiveTerms.some((term) => text.includes(term));
  const isUrgent = urgentTerms.some((term) => text.includes(term));
  const priority = isUrgent || isSensitive ? 'high' : 'normal';
  const requiresApproval = isUrgent || isSensitive;

  const categoryLines = {
    billing: 'Our billing team is currently reviewing your account and will follow up shortly.',
    sales: 'Our team will review your requirements and share tailored options with you.',
    support: 'Our technical support team is investigating this issue and will be in touch.',
    account: 'Our security and account team will assist you with verifying and restoring access.',
    general: 'We have received your message and our team will follow up as soon as possible.',
  };

  const matched = matchKnowledgeArticles(text, category, knowledgeBase);
  const policyBlock = matched.length > 0 ? `\n\nReference Policy (${matched[0].title}): ${matched[0].content}` : '';
  const draft = `Hi ${name},\n\nThank you for reaching out regarding "${subject}".\n\n${categoryLines[category] || categoryLines.general}${policyBlock}\n\nBest regards,\nCustomer Operations Team`;

  return {
    category,
    priority,
    requiresApproval,
    sentiment: isSensitive || isUrgent ? 'negative' : 'neutral',
    confidence: 0.75,
    method: 'rules-engine',
    draft,
    matchedArticles: matched.map((m) => ({ id: m.id, title: m.title, category: m.category })),
  };
}

// Call Google Gemini API
async function callGemini(apiKey, name, subject, message, matched = []) {
  const kbContext = matched.length
    ? `\nCompany Knowledge Base Policies to reference accurately:\n${matched.map((m) => `- ${m.title}: ${m.content}`).join('\n')}`
    : '';
  const prompt = `You are an AI customer operations assistant. Analyze the incoming customer inquiry and draft a helpful, professional response.

Customer Name: ${name}
Subject: ${subject}
Message: ${message}${kbContext}

Respond ONLY with valid JSON in this exact structure:
{
  "category": "billing" | "sales" | "support" | "account" | "general",
  "priority": "high" | "normal",
  "requiresApproval": boolean (set true if user asks for refund, mentions legal action, reports severe outage, or expresses extreme urgency),
  "sentiment": "positive" | "neutral" | "negative",
  "confidence": number between 0.8 and 0.99,
  "draft": "polite, personalized email response addressing their specific points directly"
}`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json' },
    }),
  });

  if (!response.ok) {
    throw new Error(`Gemini API error: ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  const parsed = JSON.parse(rawText);

  return {
    category: parsed.category || 'general',
    priority: parsed.priority === 'high' ? 'high' : 'normal',
    requiresApproval: Boolean(parsed.requiresApproval),
    sentiment: parsed.sentiment || 'neutral',
    confidence: parsed.confidence || 0.95,
    method: 'gemini-2.0-flash',
    draft: parsed.draft,
    matchedArticles: matched.map((m) => ({ id: m.id, title: m.title, category: m.category })),
  };
}

// Call OpenAI API
async function callOpenAI(apiKey, name, subject, message, matched = []) {
  const kbContext = matched.length
    ? `\nRelevant Company Policies:\n${matched.map((m) => `- ${m.title}: ${m.content}`).join('\n')}`
    : '';
  const prompt = `Analyze this customer inquiry and return JSON with keys: category (billing|sales|support|account|general), priority (high|normal), requiresApproval (boolean, true for refunds, legal, severe bugs), sentiment (positive|neutral|negative), draft (professional email reply).

Customer: ${name}
Subject: ${subject}
Message: ${message}${kbContext}`;

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: prompt }],
    }),
  });

  if (!response.ok) {
    throw new Error(`OpenAI API error: ${response.status}`);
  }

  const data = await response.json();
  const parsed = JSON.parse(data.choices[0].message.content);

  return {
    category: parsed.category || 'general',
    priority: parsed.priority === 'high' ? 'high' : 'normal',
    requiresApproval: Boolean(parsed.requiresApproval),
    sentiment: parsed.sentiment || 'neutral',
    confidence: 0.96,
    method: 'gpt-4o-mini',
    draft: parsed.draft,
    matchedArticles: matched.map((m) => ({ id: m.id, title: m.title, category: m.category })),
  };
}

function isUsableKey(key) {
  return Boolean(key && !['disabled', 'none', 'placeholder'].includes(String(key).trim().toLowerCase()));
}

/**
 * Main export: Analyzes the inquiry and drafts a response grounded in Knowledge Base policies.
 */
export async function analyzeAndDraft(name, subject, message, knowledgeBase = []) {
  const geminiKey = process.env.GEMINI_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;
  const text = `${subject} ${message}`.toLowerCase();
  const predictedCat = categoryKeywords.find((group) => group.terms.some((term) => text.includes(term)))?.category || 'general';
  const matched = matchKnowledgeArticles(text, predictedCat, knowledgeBase);

  if (isUsableKey(geminiKey)) {
    try {
      return await callGemini(geminiKey, name, subject, message, matched);
    } catch (err) {
      console.warn('Gemini call failed, falling back to local engine:', err.message);
    }
  }

  if (isUsableKey(openaiKey)) {
    try {
      return await callOpenAI(openaiKey, name, subject, message, matched);
    } catch (err) {
      console.warn('OpenAI call failed, falling back to local engine:', err.message);
    }
  }

  return localAnalyze(name, subject, message, knowledgeBase);
}

function localRegenerate(inquiry, tone, matched = []) {
  const name = inquiry.name || 'Customer';
  const subject = inquiry.subject || 'your request';
  const category = inquiry.classification?.category || 'general';

  const bodies = {
    professional: {
      billing: `Thank you for contacting us regarding "${subject}". Our billing specialists have queued your account for immediate verification and will provide a status update shortly.`,
      sales: `Thank you for your interest in FlowPilot regarding "${subject}". Our solutions team is preparing pricing and deployment details tailored to your requirements.`,
      support: `Thank you for reporting the issue with "${subject}". Our engineering support team is investigating the root cause and will update you with next steps.`,
      account: `Thank you for reaching out about "${subject}". Our account security team is reviewing verification options so we can safely restore full access.`,
      general: `Thank you for contacting us regarding "${subject}". Your request is being reviewed by our operations team and we will follow up promptly.`,
    },
    empathetic: {
      billing: `I completely understand how frustrating billing concerns around "${subject}" can be. We are prioritizing your account review right now and will make sure this gets sorted out quickly for you.`,
      sales: `We really appreciate you considering us for "${subject}". We'd love to make evaluating FlowPilot effortless for your team and will share clear options soon.`,
      support: `I'm sorry for the disruption caused by "${subject}". Our technical team is actively looking into this right away so we can get things running smoothly for you again.`,
      account: `Being locked out or stuck with "${subject}" is never fun—we're on it. Our team is checking your account right now to help get you back in safely.`,
      general: `Thanks so much for reaching out about "${subject}". We hear you and our team is taking a close look so we can help right away.`,
    },
    concise: {
      billing: `We're reviewing "${subject}" with our billing team and will follow up with an update shortly.`,
      sales: `Thanks for asking about "${subject}". We'll send pricing and next steps over shortly.`,
      support: `We've logged "${subject}" with technical support and will report back once verified.`,
      account: `Our account team is reviewing "${subject}" and will send verification steps shortly.`,
      general: `We've received "${subject}" and will follow up with an update soon.`,
    },
  };

  const selected = bodies[tone] || bodies.professional;
  const paragraph = selected[category] || selected.general;
  const kbLine = matched.length > 0 ? `\n\n${tone === 'concise' ? matched[0].title : `Reference Policy (${matched[0].title})`}: ${matched[0].content}` : '';
  const greeting = tone === 'concise' ? `Hi ${name},` : `Hi ${name},\n`;
  const closing = tone === 'concise' ? 'Best,\nFlowPilot Ops' : 'Best regards,\nCustomer Operations Team';

  return {
    draft: `${greeting}\n${paragraph}${kbLine}\n\n${closing}`,
    method: `rules-${tone}`,
    matchedArticles: matched.map((m) => ({ id: m.id, title: m.title, category: m.category })),
  };
}

/**
 * Regenerates a draft response using the requested tone, grounded in Knowledge Base policies.
 */
export async function regenerateDraft(inquiry, tone = 'professional', knowledgeBase = []) {
  const geminiKey = process.env.GEMINI_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;
  const category = inquiry.classification?.category || 'general';
  const matched = matchKnowledgeArticles(`${inquiry.subject} ${inquiry.message}`, category, knowledgeBase);
  const kbNote = matched.length
    ? `\nCompany Policies:\n${matched.map((m) => `- ${m.title}: ${m.content}`).join('\n')}`
    : '';
  const prompt = `Rewrite a customer support reply in a ${tone} tone. Keep it accurate, polite, and concise.

Customer Name: ${inquiry.name}
Subject: ${inquiry.subject}
Original Message: ${inquiry.message}
Category: ${category}${kbNote}

Respond ONLY with JSON: { "draft": "..." }`;

  if (isUsableKey(geminiKey)) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${geminiKey}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json' },
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const parsed = JSON.parse(data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}');
        if (parsed.draft) {
          return {
            draft: parsed.draft,
            method: `gemini-${tone}`,
            matchedArticles: matched.map((m) => ({ id: m.id, title: m.title, category: m.category })),
          };
        }
      }
    } catch (err) {
      console.warn('Gemini regenerate failed, falling back locally:', err.message);
    }
  }

  if (isUsableKey(openaiKey)) {
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${openaiKey}` },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          response_format: { type: 'json_object' },
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const parsed = JSON.parse(data?.choices?.[0]?.message?.content || '{}');
        if (parsed.draft) {
          return {
            draft: parsed.draft,
            method: `openai-${tone}`,
            matchedArticles: matched.map((m) => ({ id: m.id, title: m.title, category: m.category })),
          };
        }
      }
    } catch (err) {
      console.warn('OpenAI regenerate failed, falling back locally:', err.message);
    }
  }

  return localRegenerate(inquiry, tone, matched);
}
