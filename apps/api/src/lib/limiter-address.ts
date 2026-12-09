import type { Request } from 'express';

/**
 * The address a rate-limit bucket may safely be keyed on.
 *
 * `req.ip` is **not** that address. Express fills it from `X-Forwarded-For`
 * whenever `trust proxy` is set — and it must be set, because the deployment runs
 * behind a proxy and every request would otherwise arrive from the proxy's own
 * address. The consequence is that a client which can reach the API directly can
 * also *choose* what `req.ip` says, and a limiter keyed on it becomes a limiter a
 * client resets at will. The penetration-test scan demonstrated exactly that:
 * fourteen failed logins with a different `X-Forwarded-For` each time all returned
 * `401`, never `429`.
 *
 * The socket peer is the one address on the request the caller cannot set. It is
 * the correct key for every budget that exists to stop one *client* from
 * automating an endpoint — login attempts, registrations, reset mails, demo
 * fixtures. It is the wrong key for per-user accounting, which is why this helper
 * is only for limiters and says so in its name.
 *
 * The real client address is still available where it is genuinely needed (audit
 * logs, geo) by reading the trusted-proxy-derived value; what must not happen is
 * using it to decide whether a budget is spent.
 */
export function limiterAddress(req: Request): string {
  return req.socket.remoteAddress ?? 'unknown-ip';
}
