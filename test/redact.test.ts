import { describe, expect, it } from 'vitest';
import { createRedactor } from '../src/config/redact.js';

describe('redactor', () => {
  const r = createRedactor(['super-secret-value']);
  it('removes exact secret values', () => expect(r('x super-secret-value y')).toBe('x [REDACTED] y'));
  it('removes telegram tokens', () => expect(r('bot123456789:FAKExFAKExFAKExFAKExFAKExFAKExFAKE ok')).not.toContain('FAKEx'));
  it('removes github tokens and bearer headers', () => {
    expect(r('ghp_abcdefghijklmnopqrstuvwxyz0123')).toBe('[REDACTED]');
    expect(r('Authorization: Bearer abcdef1234567890xyz')).toContain('Bearer [REDACTED]');
  });
  it('removes env style assignments', () => expect(r('ZMP_TOKEN=abc123xyz')).toBe('ZMP_TOKEN=[REDACTED]'));
  it('leaves normal text', () => expect(r('job 12 failed at step analyze')).toBe('job 12 failed at step analyze'));
});
