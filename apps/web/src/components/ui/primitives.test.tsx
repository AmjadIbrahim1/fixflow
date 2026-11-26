import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { Button } from './button';
import { Field, Input } from './primitives';

describe('Button', () => {
  it('defaults to type=button so it cannot accidentally submit a form', () => {
    const onSubmit = vi.fn();
    render(
      <form onSubmit={onSubmit}>
        <Button>Secondary action</Button>
      </form>,
    );

    expect(screen.getByRole('button')).toHaveAttribute('type', 'button');
  });

  it('honours an explicit submit type', () => {
    render(<Button type="submit">Save</Button>);

    expect(screen.getByRole('button')).toHaveAttribute('type', 'submit');
  });

  it('does not fire when disabled', async () => {
    const onClick = vi.fn();
    const user = userEvent.setup();
    render(
      <Button disabled onClick={onClick}>
        Disabled
      </Button>,
    );

    await user.click(screen.getByRole('button'));

    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders a non-button element with asChild', () => {
    render(
      <Button asChild variant="link">
        <a href="/requests">Go to requests</a>
      </Button>,
    );

    const link = screen.getByRole('link', { name: 'Go to requests' });
    expect(link).toBeInTheDocument();
    expect(link.tagName).toBe('A');
  });
});

describe('Field', () => {
  it('associates the label with the control', () => {
    render(
      <Field label="Email">{(controlProps) => <Input {...controlProps} type="email" />}</Field>,
    );

    expect(screen.getByLabelText('Email')).toBeInstanceOf(HTMLInputElement);
  });

  it('wires aria-describedby to the hint', () => {
    render(
      <Field label="Email" hint="We never share it">
        {(controlProps) => <Input {...controlProps} />}
      </Field>,
    );

    const input = screen.getByLabelText('Email');
    const describedBy = input.getAttribute('aria-describedby');

    expect(describedBy).toBeTruthy();
    expect(screen.getByText('We never share it')).toHaveAttribute('id', describedBy);
  });

  it('announces an error and marks the control invalid', () => {
    render(
      <Field label="Email" error="Required">
        {(controlProps) => <Input {...controlProps} />}
      </Field>,
    );

    const input = screen.getByLabelText('Email');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Required');
  });

  it('references both hint and error from the control', () => {
    render(
      <Field label="Email" hint="Use your work address" error="Invalid domain">
        {(controlProps) => <Input {...controlProps} />}
      </Field>,
    );

    const describedBy = screen.getByLabelText('Email').getAttribute('aria-describedby') ?? '';
    const ids = describedBy.split(' ');

    expect(ids).toHaveLength(2);
    expect(ids).toContain(screen.getByText('Use your work address').id);
    expect(ids).toContain(screen.getByRole('alert').id);
  });

  it('omits aria-describedby when there is neither hint nor error', () => {
    render(<Field label="Email">{(controlProps) => <Input {...controlProps} />}</Field>);

    expect(screen.getByLabelText('Email')).not.toHaveAttribute('aria-describedby');
  });

  it('marks a required field with a visual marker that is hidden from assistive tech', () => {
    render(
      <Field label="Email" required>
        {(controlProps) => <Input {...controlProps} required />}
      </Field>,
    );

    const marker = screen.getByText('*');
    expect(marker).toHaveAttribute('aria-hidden', 'true');
    // The asterisk is decoration; `required` on the control is the real signal.
    expect(screen.getByLabelText(/Email/)).toBeRequired();
  });
});
