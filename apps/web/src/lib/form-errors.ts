/**
 * Turning a Zod message into something a person can read.
 *
 * Zod schemas in this codebase use i18n **keys** as messages (`assets.form.nameRequired`),
 * because a schema is a module-level constant that runs before any component has a
 * `t` function. That leaves every form with the same small problem: the error object
 * holds a key, and the field needs a sentence.
 *
 * The rule is deliberately narrow. A message containing a dot is assumed to be a key,
 * because that is the only shape the schemas use; anything else is passed through
 * untouched, which keeps a server-supplied message ("this code is already taken")
 * readable instead of turning it into an untranslated `t('...')` miss.
 *
 * Shared rather than copied per feature: a third copy is where one form starts showing
 * raw keys and nobody notices until a user does.
 */
export function translateError(
  message: string | undefined,
  t: (key: string) => string,
): string | undefined {
  if (message === undefined) return undefined;
  return message.includes('.') ? t(message) : message;
}
