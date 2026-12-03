/** Patterns that look like credentials. Applied to every log line and outgoing message. */
const PATTERNS: RegExp[] = [
  /(?:bot)?\d{6,}:[A-Za-z0-9_-]{30,}/g, // Telegram bot token (also inside .../bot<token>/sendMessage URLs)
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g, // Anthropic/OpenAI style keys
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\b(ZMP_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|GITHUB_TOKEN|TELEGRAM_BOT_TOKEN|GITHUB_WEBHOOK_SECRET)\s*[=:]\s*\S+/g,
];

export const REDACTED = '[REDACTED]';

export type Redactor = (text: string) => string;

/** Build a redactor that also removes the exact secret values it is given. */
export function createRedactor(secretValues: Array<string | undefined>): Redactor {
  const exact = secretValues.filter((v): v is string => typeof v === 'string' && v.length >= 6);
  return (text: string): string => {
    let out = text;
    for (const s of exact) out = out.split(s).join(REDACTED);
    for (const p of PATTERNS) {
      out = out.replace(p, (m, g1?: string) => {
        if (g1 && /^bearer$/i.test(g1)) return `${g1} ${REDACTED}`;
        const eq = m.match(/^([A-Z_]+)\s*([=:])/);
        return eq ? `${eq[1]}${eq[2]}${REDACTED}` : REDACTED;
      });
    }
    return out;
  };
}

export function secretValuesOf(secrets: Record<string, string | undefined>): string[] {
  return Object.values(secrets).filter((v): v is string => !!v);
}
