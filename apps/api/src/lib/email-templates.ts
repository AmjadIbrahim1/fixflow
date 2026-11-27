import type { EmailMessage } from './email-queue.js';
import type { Locale } from '@fixflow/shared';

/**
 * Email rendering, kept separate from transport.
 *
 * Templates are plain text plus a minimal HTML body. There is no design system
 * here on purpose: an auth email has one job, and a heavy template that renders
 * differently in every client is a liability when the link is the whole point.
 *
 * Both languages are in this file because the copy is short and a translator can
 * read it as one document. When transactional email grows beyond auth, this
 * moves to the same catalogue the app uses.
 *
 * The link is always included in full in the text body: a person whose client
 * stripped the button, or who forwards the mail, still gets a clickable URL.
 */

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const COPY: Record<
  EmailMessage['template'],
  Record<Locale, { subject: string; intro: string; action: string; footer: string }>
> = {
  'verify-email': {
    ar: {
      subject: 'تأكيد بريدك الإلكتروني في FixFlow',
      intro: 'مرحبًا، لتأكيد بريدك الإلكتروني في FixFlow استخدم الرابط التالي.',
      action: 'تأكيد البريد الإلكتروني',
      footer: 'ينتهي هذا الرابط بعد ٢٤ ساعة. إن لم تكن أنت من أنشأ الحساب فتجاهل هذه الرسالة.',
    },
    en: {
      subject: 'Confirm your FixFlow email address',
      intro: 'Hello, use the link below to confirm your email address for FixFlow.',
      action: 'Confirm email address',
      footer:
        'This link expires in 24 hours. If you did not create the account, ignore this message.',
    },
  },
  'password-reset': {
    ar: {
      subject: 'إعادة تعيين كلمة المرور في FixFlow',
      intro: 'طلبت إعادة تعيين كلمة المرور. استخدم الرابط التالي لاختيار كلمة مرور جديدة.',
      action: 'إعادة تعيين كلمة المرور',
      footer: 'ينتهي هذا الرابط قريبًا. إن لم تطلب ذلك فلا حاجة لأي إجراء.',
    },
    en: {
      subject: 'Reset your FixFlow password',
      intro: 'You asked to reset your password. Use the link below to choose a new one.',
      action: 'Reset password',
      footer: 'This link expires shortly. If you did not ask for it, no action is needed.',
    },
  },
  'email-change-old': {
    ar: {
      subject: 'طلب تغيير البريد الإلكتروني في FixFlow',
      intro:
        'طُلب تغيير البريد الإلكتروني لحسابك في FixFlow. إن كنت أنت من طلب ذلك فأكّد من الرابط التالي.',
      action: 'الموافقة على التغيير',
      footer:
        'لن يتغيّر البريد قبل تأكيد العنوان الجديد أيضًا. إن لم تطلب ذلك فاترك هذه الرسالة ولا تفتح الرابط، وسيصبح التغيير لاغيًا.',
    },
    en: {
      subject: 'A FixFlow email change was requested',
      intro:
        'Someone asked to change the email address on your FixFlow account. If that was you, allow it with the link below.',
      action: 'Allow the change',
      footer:
        'Nothing changes until the new address is confirmed too. If this was not you, ignore this message and the request expires on its own.',
    },
  },
  'email-change-new': {
    ar: {
      subject: 'تأكيد عنوان بريدك الجديد في FixFlow',
      intro: 'استخدم الرابط التالي لتأكيد عنوانك الجديد في FixFlow.',
      action: 'تأكيد العنوان الجديد',
      footer: 'لن يتغيّر البريد قبل موافقة العنوان الحالي أيضًا.',
    },
    en: {
      subject: 'Confirm your new FixFlow address',
      intro: 'Use the link below to confirm your new address for FixFlow.',
      action: 'Confirm new address',
      footer: 'Nothing changes until the current address allows it too.',
    },
  },
  'join-request': {
    ar: {
      subject: 'طلب انضمام جديد إلى مؤسستك في FixFlow',
      intro: 'أرسل أحدهم طلبًا للانضمام إلى مؤسستك في FixFlow. راجع الطلب من صفحة الأعضاء.',
      action: 'مراجعة طلبات الانضمام',
      footer: 'لن تصبح العضوية فعّالة قبل أن يوافق أحد المديرين على الطلب.',
    },
    en: {
      subject: 'A new request to join your FixFlow organization',
      intro:
        'Someone asked to join your organization on FixFlow. Review the request on the members page.',
      action: 'Review join requests',
      footer: 'The membership stays inactive until a manager approves it.',
    },
  },
  'join-approved': {
    ar: {
      subject: 'تمت الموافقة على طلب انضمامك إلى FixFlow',
      intro: 'تمت الموافقة على طلب انضمامك. يمكنك الآن الدخول إلى مساحة العمل.',
      action: 'الدخول إلى FixFlow',
      footer: 'إن لم تكن أنت من طلب الانضمام، تجاهل هذه الرسالة.',
    },
    en: {
      subject: 'Your request to join FixFlow was approved',
      intro: 'Your request was approved. You can now sign in to the workspace.',
      action: 'Open FixFlow',
      footer: 'If you did not ask to join, ignore this message.',
    },
  },
  'join-rejected': {
    ar: {
      subject: 'لم تتم الموافقة على طلب انضمامك إلى FixFlow',
      intro: 'لم تتم الموافقة على طلب انضمامك. يمكنك تقديم طلب جديد لمؤسسة أخرى.',
      action: 'البحث عن مؤسسة',
      footer: 'لن نرسل أي تفاصيل إضافية عن سبب القرار.',
    },
    en: {
      subject: 'Your request to join FixFlow was not approved',
      intro: 'Your request was not approved. You can ask to join a different organization.',
      action: 'Search organizations',
      footer: 'No further detail about the decision is shared.',
    },
  },
};

const LINK_KEYS: Record<EmailMessage['template'], string> = {
  'verify-email': 'verifyUrl',
  'password-reset': 'resetUrl',
  'email-change-old': 'confirmUrl',
  'email-change-new': 'confirmUrl',
  'join-request': 'actionUrl',
  'join-approved': 'actionUrl',
  'join-rejected': 'actionUrl',
};

export function renderEmail(message: EmailMessage): RenderedEmail {
  const copy = COPY[message.template][message.locale];
  const url = message.data[LINK_KEYS[message.template]] ?? '';
  const detail = message.data['detail'];
  const direction = message.locale === 'ar' ? 'rtl' : 'ltr';

  const text = [
    copy.intro,
    ...(detail === undefined ? [] : ['', detail]),
    '',
    url,
    '',
    copy.footer,
  ].join('\n');

  const html = [
    `<!doctype html><html lang="${message.locale}" dir="${direction}"><body>`,
    `<div style="font-family: system-ui, sans-serif; line-height: 1.7; max-width: 480px;">`,
    `<p>${escapeHtml(copy.intro)}</p>`,
    ...(detail === undefined
      ? []
      : [`<p style="font-weight:600;word-break:break-all;">${escapeHtml(detail)}</p>`]),
    `<p><a href="${escapeHtml(url)}">${escapeHtml(copy.action)}</a></p>`,
    `<p style="color:#555;font-size:13px;">${escapeHtml(copy.footer)}</p>`,
    `<p style="color:#888;font-size:12px;word-break:break-all;">${escapeHtml(url)}</p>`,
    `</div></body></html>`,
  ].join('');

  return { subject: copy.subject, text, html };
}

/**
 * Minimal escaping for the three interpolated strings.
 *
 * The URL is generated by us, but it is still interpolated into an attribute:
 * escaping here costs nothing and removes the question entirely.
 */
function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
