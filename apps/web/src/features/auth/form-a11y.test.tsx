import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import RegisterPage from './register-page';

import { resources } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';

/**
 * The form baseline (P12-T3): what a keyboard and a screen reader meet when a
 * form is submitted empty, and when the server refuses it.
 *
 * Driven through the real registration form on purpose. A bespoke test form would
 * prove the `Field` component in isolation and say nothing about whether the
 * screens use it — and "the screen forgot to pass the error through" is exactly
 * the regression this is meant to catch.
 */
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

function renderRegister() {
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/register']}>
          <RegisterPage />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  void i18n.changeLanguage('en');
});

describe('registration form validation', () => {
  it('focuses the first invalid field and announces every message', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderRegister();

    await user.click(screen.getByRole('button', { name: 'Create account' }));

    const name = screen.getByLabelText('Name');
    const email = screen.getByLabelText('Email');
    const password = screen.getByLabelText('Password');

    // Focus lands on the first problem, so a keyboard user is not left at the
    // submit button guessing which field the page is complaining about.
    await waitFor(() => {
      expect(name).toHaveFocus();
    });

    for (const control of [name, email, password]) {
      expect(control).toHaveAttribute('aria-invalid', 'true');
    }

    expect(screen.getByText('Enter your name.')).toHaveAttribute('role', 'alert');
    expect(screen.getByText('Enter your email address.')).toHaveAttribute('role', 'alert');
    expect(screen.getByText('A password needs at least 10 characters.')).toHaveAttribute(
      'role',
      'alert',
    );

    // The message has to be *programmatically* attached to the control, not just
    // painted underneath it.
    for (const [control, message] of [
      [name, 'Enter your name.'],
      [email, 'Enter your email address.'],
      [password, 'A password needs at least 10 characters.'],
    ] as const) {
      const describedBy = control.getAttribute('aria-describedby') ?? '';
      expect(describedBy.split(' ')).toContain(screen.getByText(message).id);
    }

    // Validation is a client concern: no registration reached the network. The
    // screen does ask one unrelated question on mount (`/demo/status`, P13-T12), so
    // the assertion is about the submit, not about `fetch` in general.
    const registrationCalls = fetchSpy.mock.calls.filter(([input]) =>
      String(input).includes('/auth/register'),
    );
    expect(registrationCalls).toHaveLength(0);
  });

  it('clears the error of the field that was fixed and leaves the others alone', async () => {
    const user = userEvent.setup();
    renderRegister();

    await user.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => {
      expect(screen.getByText('Enter your name.')).toBeInTheDocument();
    });

    await user.type(screen.getByLabelText('Name'), 'Mona');

    await waitFor(() => {
      expect(screen.queryByText('Enter your name.')).not.toBeInTheDocument();
    });
    expect(screen.getByLabelText('Name')).not.toHaveAttribute('aria-invalid');
    // The untouched fields keep their state: a form that wipes every error on the
    // first keystroke hides the work that is still outstanding.
    expect(screen.getByText('Enter your email address.')).toBeInTheDocument();
  });

  it('reports a server refusal in the interface language, keeping what was typed', async () => {
    const user = userEvent.setup();
    // A fresh response per call: the register screen also asks `/demo/status` on
    // mount, and one shared body cannot be read twice (2026-12-06).
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/demo/status')) {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({ error: { code: 'EMAIL_TAKEN', message: 'هذا البريد مستخدم' } }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderRegister();

    await user.type(screen.getByLabelText('Name'), 'Mona');
    await user.type(screen.getByLabelText('Email'), 'mona@example.test');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    // Translated key, not the server's Arabic prose on an English page.
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That address already has an account. Try signing in.',
    );
    expect(screen.getByLabelText('Email')).toHaveValue('mona@example.test');
  });
});
