import { describe, expect, it } from 'vitest';

import { renderEmail } from './email-templates.js';

/**
 * Email rendering (P3-T7).
 *
 * An auth email has exactly one job — deliver a working link — so the tests are
 * about the link and about what the reader is told. The old-address side of an
 * email change is the one place a person is asked to *consent* to a change, so
 * it must name the address being added: "someone changed your email" without
 * saying to what is a message nobody can act on.
 */
describe('renderEmail', () => {
  it('names the new address in the mail sent to the old one', () => {
    const rendered = renderEmail({
      to: 'old@example.test',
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
      to: 'new@example.test',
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
      to: 'x@example.test',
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
      to: 'x@example.test',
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
});
