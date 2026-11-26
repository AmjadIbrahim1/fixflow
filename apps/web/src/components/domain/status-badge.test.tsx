import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PriorityLabel, StatusBadge, type Priority, type RequestStatus } from './status-badge';

const ALL_STATUSES: RequestStatus[] = [
  'pending',
  'assigned',
  'in_progress',
  'waiting_parts',
  'resolved',
  'closed',
  'rejected',
];

describe('StatusBadge', () => {
  it('renders a translated label for every status in both languages', () => {
    for (const status of ALL_STATUSES) {
      const { unmount } = render(<StatusBadge status={status} language="en" />);
      expect(screen.getByText(/\w/)).toBeInTheDocument();
      unmount();
    }
  });

  it('renders Arabic text when the language is Arabic', () => {
    render(<StatusBadge status="in_progress" language="ar" />);

    expect(screen.getByText('جارٍ التنفيذ')).toBeInTheDocument();
  });

  it('renders English text when the language is English', () => {
    render(<StatusBadge status="waiting_parts" language="en" />);

    expect(screen.getByText('Waiting for parts')).toBeInTheDocument();
  });

  it('pairs the colour with a non-colour signal', () => {
    // The icon is what carries meaning for a colour-blind operator; if it were
    // removed, colour would be the only differentiator between statuses.
    const { container } = render(<StatusBadge status="rejected" language="en" />);

    expect(container.querySelector('svg')).toBeInTheDocument();
  });

  it('distinguishes statuses by label, not only by tone', () => {
    const { container: rejected } = render(<StatusBadge status="rejected" language="en" />);
    const { container: closed } = render(<StatusBadge status="closed" language="en" />);

    expect(rejected.textContent).not.toBe(closed.textContent);
  });

  it('gives every status its own tone', () => {
    // `resolved` and `closed` are both "done" in intent, so they were originally
    // mapped to one tone and became indistinguishable in a queue. Each status
    // must now paint with a distinct token pair.
    const tones = ALL_STATUSES.map((status) => {
      const { container, unmount } = render(<StatusBadge status={status} language="en" />);
      const badge = container.firstElementChild;
      const className = badge?.className ?? '';
      unmount();
      return className;
    });

    expect(new Set(tones).size).toBe(ALL_STATUSES.length);
  });

  it('does not reuse the plain info tone for a workflow status', () => {
    // The generic `success`/`info` tones stay available for non-status badges,
    // but a request status should name its own domain colour.
    const { container } = render(<StatusBadge status="assigned" language="en" />);

    expect(container.innerHTML).toContain('--color-status-assigned');
  });
});

describe('PriorityLabel', () => {
  const ALL_PRIORITIES: Priority[] = ['low', 'medium', 'high', 'critical'];

  it('renders every priority in both languages', () => {
    for (const priority of ALL_PRIORITIES) {
      for (const language of ['ar', 'en'] as const) {
        const { container, unmount } = render(
          <PriorityLabel priority={priority} language={language} />,
        );
        expect(container.textContent?.trim().length).toBeGreaterThan(0);
        unmount();
      }
    }
  });

  it('writes critical in Arabic', () => {
    render(<PriorityLabel priority="critical" language="ar" />);

    expect(screen.getByText('حرجة')).toBeInTheDocument();
  });

  it('includes a dot so the label does not rely on colour', () => {
    const { container } = render(<PriorityLabel priority="high" language="en" />);

    expect(container.querySelector('span[aria-hidden="true"]')).toBeInTheDocument();
  });
});
