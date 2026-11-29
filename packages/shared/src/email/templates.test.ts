import { describe, expect, it } from 'vitest';

import { EMAIL_TEMPLATES, renderEmail } from './templates.js';

/**
 * Email rendering (P3-T7, extended in P8-T2).
 *
 * An email has exactly one job — deliver a working link — so the tests are about
 * the link and about what the reader is told. Two properties matter for every
 * template, not just the auth ones: the direction follows the locale, and both
 * languages actually say different things rather than sharing one body with a
 * translated subject.
 */
describe('renderEmail', () => {
  it('names the new address in the mail sent to the old one', () => {
    const rendered = renderEmail({
      template: 'email-change-old',
      locale: 'en',
      data: {
        confirmUrl: 'https://app.fixflow.test/confirm-email-change?token=old-side',
        detail: 'new@example.test',
      },
    });

    expect(rendered.text).toContain('https://app.fixflow.test/confirm-email-change?token=old-side');
    expect(rendered.text).toContain('new@example.test');
    expect(rendered.html).toContain('new@example.test');
  });

  it('renders the new-address confirmation in Arabic, right to left', () => {
    const rendered = renderEmail({
      template: 'email-change-new',
      locale: 'ar',
      data: { confirmUrl: 'https://app.fixflow.test/confirm-email-change?token=new-side' },
    });

    expect(rendered.html).toContain('dir="rtl"');
    expect(rendered.html).toContain('https://app.fixflow.test/confirm-email-change?token=new-side');
    expect(rendered.subject).not.toContain('undefined');
  });

  it('escapes both the link and the detail line', () => {
    const rendered = renderEmail({
      template: 'password-reset',
      locale: 'en',
      data: {
        resetUrl: 'https://app.fixflow.test/reset-password?token=a&b=<c>',
        detail: '<img src=x onerror=alert(1)>',
      },
    });

    expect(rendered.html).not.toContain('<img src=x onerror=alert(1)>');
    expect(rendered.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(rendered.html).toContain('token=a&amp;b=&lt;c&gt;');
  });

  it('omits the detail paragraph when the template did not ask for one', () => {
    const rendered = renderEmail({
      template: 'password-reset',
      locale: 'en',
      data: { resetUrl: 'https://app.fixflow.test/reset-password?token=abc' },
    });

    expect(rendered.text).toBe(
      [
        'You asked to reset your password. Use the link below to choose a new one.',
        '',
        'https://app.fixflow.test/reset-password?token=abc',
        '',
        'This link expires shortly. If you did not ask for it, no action is needed.',
      ].join('\n'),
    );
  });

  it('has a distinct, translated body and direction for every template', () => {
    for (const template of EMAIL_TEMPLATES) {
      const arabic = renderEmail({
        template,
        locale: 'ar',
        data: { verifyUrl: 'u', resetUrl: 'u', confirmUrl: 'u', actionUrl: 'u' },
      });
      const english = renderEmail({
        template,
        locale: 'en',
        data: { verifyUrl: 'u', resetUrl: 'u', confirmUrl: 'u', actionUrl: 'u' },
      });

      expect(arabic.html, template).toContain('dir="rtl"');
      expect(english.html, template).toContain('dir="ltr"');
      expect(arabic.subject, template).not.toBe(english.subject);
      expect(arabic.text, template).not.toBe(english.text);
      expect(arabic.subject, template).not.toContain('undefined');
      expect(english.subject, template).not.toContain('undefined');
    }
  });

  it('refuses to render a mail whose only link is missing', () => {
    // A template that renders an empty call to action is worse than a failed job:
    // the recipient sees a button that goes nowhere and cannot tell whose fault it
    // is. The guard turns a producer bug into a failure at the source.
    expect(() => renderEmail({ template: 'verify-email', locale: 'en', data: {} })).toThrow(
      /requires data\.verifyUrl/,
    );
  });

  it('renders the operational templates with their action link', () => {
    const rendered = renderEmail({
      template: 'work-order-assigned',
      locale: 'ar',
      data: {
        actionUrl: 'https://app.fixflow.test/app/work-orders/wo-1',
        detail: 'WO-000012 · إصلاح تسريب',
      },
    });

    expect(rendered.text).toContain('WO-000012');
    expect(rendered.html).toContain('https://app.fixflow.test/app/work-orders/wo-1');
    expect(rendered.html).toContain('dir="rtl"');
  });
});
