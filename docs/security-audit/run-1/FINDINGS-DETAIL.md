# Confirmed findings — reproduction detail

## Invitation and approval paths can appoint roles beyond the actor's permissions

**Fingerprint:** `fixflow.invitations.appointment-role-grant-unbounded`  
**Severity:** high

### Ordered source trace

- `entrypoint` `apps/api/src/modules/invitations/routes.ts:42` — POST /invitations: Accepts any tenant roleId.
- `propagation` `apps/api/src/modules/invitations/service.ts:559` — findRoleById: Validates tenant and id only; no grant comparison.
- `propagation` `apps/api/src/modules/invitations/service.ts:362` — accept: Inserts the invited role into member_roles.
- `sink` `apps/api/src/modules/memberships/service.ts:543` — approve: Inserts the chosen role without an actor-to-role grant check (contrast replaceRoles at line 799).

### Evidence

- `apps/api/src/modules/invitations/service.ts:392` — requireManage checks only member.manage.
- `apps/api/src/modules/memberships/service.ts:799` — replaceRoles performs the Q21 grant comparison the other paths omit.
- `packages/contracts/src/invitations.ts:51` — createInvitationRequestSchema accepts any UUID roleId.
- `docs/planning/project.md:1900` — Appointment obeys Q21 so a delegated roster manager cannot appoint an org_admin.

### Dummy principal and affected resource

Delegated roster manager whose custom role contains only member.manage.

### Target-native input

```
POST /api/v1/organizations/{organizationId}/invitations {"email":"second@example.test","roleId":"ORG_ADMIN_ROLE_ID"}
```

```
POST /api/v1/organizations/{organizationId}/members/{pendingMembershipId}/approve {"roleId":"ORG_ADMIN_ROLE_ID"}
```

### Bounded steps

1. Create a member.manage-only custom role.
2. Invite or approve a second account with the org_admin role id.
3. Sign in as the second account and observe full org_admin authority.

### Observed result

Source-established: invitation create calls requireManage and findRoleById only, accept inserts member_roles, and approve resolves the role then inserts it without the replaceRoles grant check.

### Conditions and containment

- authorization_role: Actor holds member.manage but not the permissions of the chosen role.

### Remediation and regression case

Apply one appointment helper to invitation create/resend and approve that loads the chosen role's allow grants and requires every permission to be in actor.permissions, else 403 PERMISSION_NOT_HELD. Add regression tests for org_admin appointment by a member.manage-only actor.

## Role matrix replacement deletes grants the editor does not hold

**Fingerprint:** `fixflow:roles:update-matrix-removal-unchecked`  
**Severity:** high

### Ordered source trace

- `entrypoint` `apps/api/src/modules/roles/routes.ts:104` — PATCH /roles/:roleId: Guarded only by role.manage; body passed to RoleService.update.
- `propagation` `apps/api/src/modules/roles/service.ts:207` — RoleService.update: assertHeld is called only on the submitted grants.
- `sink` `apps/api/src/modules/roles/service.ts:236` — replacement transaction: All existing role_permissions are deleted before inserting only the submitted set; isDisabled is written at line 227 without a grant check.

### Evidence

- `apps/api/src/modules/roles/service.ts:349` — assertHeld derives the missing set only from the grants argument, so omission is invisible.
- `packages/contracts/src/roles.ts:44` — grantsSchema has no minimum length; an empty grants array is valid.
- `docs/planning/edgeCases.md:78` — Q21 requires role create/update to be validated against the actor's effective permissions.
- `docs/planning/project.md:1813` — Product decision: an actor without a permission cannot deny it either.

### Dummy principal and affected resource

Delegated tenant role editor whose custom role contains only role.manage.

### Target-native input

```
PATCH /api/v1/organizations/{organizationId}/roles/{roleId} {"grants":[]}
```

```
PATCH /api/v1/organizations/{organizationId}/roles/{roleId} {"isDisabled":false}
```

### Bounded steps

1. Create a role.manage-only custom role and assign it to a dummy member.
2. Give a second role invoice.manage and optionally disable it.
3. As the delegate, PATCH that role omitting invoice.manage or re-enabling it.
4. Observe the matrix changes without PERMISSION_NOT_HELD.

### Observed result

Source-established (no target execution): update authorizes only input.grants, deletes every role_permissions row, inserts the submitted set, and writes isDisabled without checking the old grants against the actor.

### Conditions and containment

- authorization_role: Actor holds role.manage but lacks a permission carried by the target role.

### Remediation and regression case

Load the role's current grants inside the update transaction, require the actor to hold every permission in the union of old and new matrices, and treat isDisabled true->false as re-granting every carried permission. Add regression tests for omission, deny removal and re-enable.

## Staged filename can inject prettier arguments through lint-staged's string-argv parsing

**Fingerprint:** `repo/lint-staged-formatter-argument-injection`  
**Severity:** high

### Ordered source trace

- `entrypoint` `.husky/pre-commit:1` — pre-commit: Runs pnpm exec lint-staged.
- `propagation` `lint-staged.config.mjs:84` — formatStagedCommands: Joins interpreter, prettier, --write and quote()d paths into one string.
- `propagation` `node_modules/.pnpm/string-argv@0.4.0/node_modules/string-argv/index.js:18` — parseArgsStringToArgv: Any quote closes the quoted section; backslash has no escape meaning.
- `sink` `node_modules/.pnpm/prettier@3.10.1/node_modules/prettier/index.mjs:19898` — loadPlugins: A --plugin value is dynamically imported and executes.

### Evidence

- `lint-staged.config.mjs:47` — quote() only replaces a double quote with backslash-quote.
- `node_modules/.pnpm/lint-staged@17.6.2/node_modules/lint-staged/lib/getSpawnedTask.js:83` — lint-staged reparses the string with string-argv.
- `node_modules/.pnpm/prettier@3.10.1/node_modules/prettier/internal/legacy-cli.mjs:1489` — prettier collects --plugin from raw argv.

### Dummy principal and affected resource

Contributor who introduces a crafted filename and a companion module into a branch a developer later stages.

### Target-native input

```
docs/a" --plugin=./evil.mjs "b.md
```

```
evil.mjs with a top-level side effect
```

### Bounded steps

1. On a POSIX checkout add evil.mjs and the crafted filename.
2. Stage both and run git commit.
3. Observe prettier import ./evil.mjs before formatting.

### Observed result

Source-established: quote() emits a backslash-quote that string-argv treats as a closing quote, making --plugin=./evil.mjs a separate token that prettier dynamically imports.

### Conditions and containment

- user_interaction: A developer stages and commits a file whose name contains a double quote and crafted --plugin= text.
- system_configuration: The checkout is on a POSIX filesystem that permits a quote in a filename.

### Remediation and regression case

Do not build a shell-style command string from filenames. Reject names outside a safe charset or pass an argv array; add a regression test with quote/space/leading-dash filenames.

## Reopened SLA cycle cannot escalate because prior escalation rows block the reset ladder

**Fingerprint:** `sla.escalation.reopen-cycle-dedupe`  
**Severity:** medium

### Ordered source trace

- `entrypoint` `apps/api/src/modules/maintenance/service.ts:841` — reopen: Reopen calls restartClockForReopen on the existing SLA instance.
- `propagation` `apps/api/src/modules/sla/service.ts:383` — restartClockForReopen: Resets escalationLevel/breachedAt and renews due dates on the same row; prior escalation rows remain.
- `sink` `packages/db/src/sla-scan.ts:223` — scanTenant: A zero-row onConflictDoNothing insert skips notify, priority bump and escalationLevel advance; nextCheckAt is re-armed at line 267.

### Evidence

- `packages/db/src/schema/sla.ts:262` — Unique (tenant_id, instance_id, level) with no cycle column.
- `apps/api/src/modules/sla/service.ts:336` — Reopen resets escalationLevel to 0 and clears breachedAt.
- `packages/db/src/sla-scan.ts:220` — onConflictDoNothing makes the duplicate insert a no-op.

### Dummy principal and affected resource

Tenant member who can reopen a closed request.

### Target-native input

```
reopen a closed request whose SLA instance already escalated at the new cycle's level
```

```
run the SLA scan after the renewed due date
```

### Bounded steps

1. Seed an SLA instance with a prior level-2 escalation row.
2. Reopen the request and run scanTenant after the new due date and again 60s later.
3. Observe no new escalation row, notification or priority bump.

### Observed result

Source-established: the level insert conflicts, onConflictDoNothing returns no row, escalationLevel stays 0, and nextCheckAt is set to now+60s each pass.

### Conditions and containment

- data_state: The reopened instance already has an escalation row at the next level the new cycle reaches.

### Remediation and regression case

Delete the instance's prior escalation rows inside the reopen transaction or add a cycle/reopen discriminator to the dedupe key; add a regression test that a reopened already-escalated request escalates again.
