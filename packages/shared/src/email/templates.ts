import { directionOf, type Locale } from '../locale.js';

/**
 * Transactional email rendering (P8-T2).
 *
 * Rendering lives in `shared` rather than in the API because the worker owns
 * delivery: the API enqueues a template name plus its variables, and the worker
 * turns that into a subject and a body. If the renderer stayed in the API, the
 * worker would have to import from an application it does not depend on — or,
 * worse, the two processes would each keep a copy of the copy.
 *
 * The catalogue is deliberately one file. An email has one job, and a translator
 * reviewing six short paragraphs in one document is more useful than six files
 * that can drift apart. Every template exists in both locales; a missing key is a
 * type error, not a blank line in someone's inbox.
 */

export const EMAIL_TEMPLATES = [
  'verify-email',
  'password-reset',
  'email-change-old',
  'email-change-new',
  'join-request',
  'join-approved',
  'join-rejected',
  'invitation',
  'work-order-assigned',
  'work-order-status-changed',
  'sla-alert',
  'export-ready',
  'notification-digest',
] as const;

export type EmailTemplate = (typeof EMAIL_TEMPLATES)[number];

export interface RenderableEmail {
  template: EmailTemplate;
  locale: Locale;
  /** Template variables. Plain strings: no caller renders anything. */
  data: Record<string, string>;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

interface Copy {
  subject: string;
  intro: string;
  action: string;
  footer: string;
}

const COPY: Record<EmailTemplate, Record<Locale, Copy>> = {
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
  invitation: {
    ar: {
      subject: 'دعوة للانضمام إلى مؤسسة على FixFlow',
      intro: 'تمت دعوتك للانضمام إلى مؤسسة على FixFlow. استخدم الرابط التالي لقبول الدعوة.',
      action: 'قبول الدعوة',
      footer: 'تنتهي صلاحية الدعوة بعد سبعة أيام. إن لم تكن تتوقعها فتجاهل هذه الرسالة.',
    },
    en: {
      subject: 'You are invited to join a FixFlow organization',
      intro:
        'You have been invited to join an organization on FixFlow. Use the link below to accept.',
      action: 'Accept invitation',
      footer:
        'This invitation expires after seven days. If you did not expect it, ignore this message.',
    },
  },
  'work-order-assigned': {
    ar: {
      subject: 'تم إسناد أمر عمل إليك في FixFlow',
      intro: 'تم إسناد أمر عمل إليك. افتح FixFlow لمراجعة التفاصيل والبدء في التنفيذ.',
      action: 'عرض أمر العمل',
      footer: 'ستصلك تنبيهات أخرى عند تغيّر حالة أمر العمل.',
    },
    en: {
      subject: 'A FixFlow work order was assigned to you',
      intro: 'A work order has been assigned to you. Open FixFlow to review it and start work.',
      action: 'View work order',
      footer: 'You will be notified again when the work order changes status.',
    },
  },
  'work-order-status-changed': {
    ar: {
      subject: 'تغيّرت حالة أمر عمل في FixFlow',
      intro: 'تغيّرت حالة أمر عمل تتابعه. راجع التفاصيل من الرابط التالي.',
      action: 'عرض أمر العمل',
      footer: 'هذه رسالة تلقائية من FixFlow.',
    },
    en: {
      subject: 'A FixFlow work order changed status',
      intro: 'A work order you follow has changed status. Review the details from the link below.',
      action: 'View work order',
      footer: 'This is an automated message from FixFlow.',
    },
  },
  'sla-alert': {
    ar: {
      subject: 'تنبيه: تم تجاوز مهلة الخدمة لطلب في FixFlow',
      intro: 'تم تجاوز مهلة الخدمة لطلب قائم. راجع الطلب واتخذ الإجراء اللازم.',
      action: 'مراجعة الطلب',
      footer: 'يتابع FixFlow هذا الطلب تلقائيًا حتى إغلاقه.',
    },
    en: {
      subject: 'Alert: a FixFlow request missed its service deadline',
      intro: 'An open request has missed its service deadline. Review it and take action.',
      action: 'Review request',
      footer: 'FixFlow keeps tracking this request until it is closed.',
    },
  },
  'export-ready': {
    ar: {
      subject: 'ملف التصدير الذي طلبته جاهز',
      intro: 'انتهى إعداد ملف التصدير. استخدم الرابط التالي لتنزيله.',
      action: 'تنزيل الملف',
      footer: 'الرابط صالح لفترة قصيرة ولحسابك فقط. اطلب تصديرًا جديدًا إذا انتهت صلاحيته.',
    },
    en: {
      subject: 'Your FixFlow export is ready',
      intro: 'Your export has finished. Use the link below to download it.',
      action: 'Download the file',
      footer:
        'The link is short-lived and tied to your account. Request a new export if it expires.',
    },
  },
  /**
   * The batched notification email (P8-T3, edge Q76).
   *
   * One message per recipient per window, not one per event: `detail` names the
   * request and how many updates arrived. Five separate emails for five status
   * changes is how an operations tool teaches people to filter its mail into a
   * folder nobody opens.
   */
  'notification-digest': {
    ar: {
      subject: 'تحديثات جديدة على طلب تتابعه في FixFlow',
      intro: 'تراكمت تحديثات على طلب تتابعه. افتح FixFlow لمراجعتها.',
      action: 'عرض الطلب',
      footer:
        'وصلتك هذه الرسالة مجمَّعة لأن التحديثات كثيرة. يمكنك إيقاف رسائل البريد لكل نوع من الإشعارات من الإعدادات.',
    },
    en: {
      subject: 'New updates on a request you follow in FixFlow',
      intro: 'Updates have accumulated on a request you follow. Open FixFlow to review them.',
      action: 'View the request',
      footer:
        'This message is batched because several updates arrived at once. You can turn off email for any notification type in settings.',
    },
  },
};

/** Which variable in `data` holds the call-to-action URL for each template. */
const LINK_KEYS: Record<EmailTemplate, string> = {
  'verify-email': 'verifyUrl',
  'password-reset': 'resetUrl',
  'email-change-old': 'confirmUrl',
  'email-change-new': 'confirmUrl',
  'join-request': 'actionUrl',
  'join-approved': 'actionUrl',
  'join-rejected': 'actionUrl',
  invitation: 'actionUrl',
  'work-order-assigned': 'actionUrl',
  'work-order-status-changed': 'actionUrl',
  'sla-alert': 'actionUrl',
  'export-ready': 'actionUrl',
  'notification-digest': 'actionUrl',
};

/**
 * Renders one template in the recipient's locale.
 *
 * The link is always present in the text body as well as the HTML: a client that
 * strips the button, or a person who forwards the mail, still gets a URL they can
 * click. `detail` is optional and is caller-supplied text in the same locale
 * (a work-order code, an organization name, an address being added).
 */
export function renderEmail(message: RenderableEmail): RenderedEmail {
  const copy = COPY[message.template][message.locale];
  const linkKey = LINK_KEYS[message.template];
  const url = message.data[linkKey] ?? '';
  const detail = message.data['detail'];
  const direction = directionOf(message.locale);

  // Every template exists to deliver one link. A missing variable is a producer
  // bug, and sending a mail whose only button goes nowhere is worse than failing
  // the job: the recipient cannot tell a broken link from a broken product.
  if (url.trim() === '') {
    throw new Error(`renderEmail: template "${message.template}" requires data.${linkKey}`);
  }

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
