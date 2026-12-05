# Database ERD

The schema is the specification: every rule the product promises that can be
expressed as a constraint is a constraint here. These diagrams are generated from
the live schema (43 tables at the time of writing) and grouped by concern so each
one is readable; together they cover every tenant table.

Conventions that apply to **every** table below:

- `tenant_id uuid not null` on every tenant table, with `ENABLE` + `FORCE` ROW
  LEVEL SECURITY and one identical policy keyed on `app.current_tenant`.
- Composite FKs: the parent carries `UNIQUE (tenant_id, id)`, and children
  reference `(tenant_id, parent_id)`. A cross-tenant child row is a database error,
  not a service bug.
- `users`, `permissions`, and `organization_directory` are the only global tables.
- Soft delete (`deleted_at`) on business entities only; never on logs, tokens,
  join tables, or sessions.

## 1. Identity and tenancy

```mermaid
erDiagram
  users {
    uuid id PK
    text email
    text password_hash
    text locale
    timestamptz email_verified_at
    boolean email_invalid
  }
  organizations {
    uuid id PK
    text name
    text slug
    text timezone
    jsonb settings
    timestamptz deleted_at
    timestamptz deleted_grace_until
  }
  organization_directory {
    uuid organization_id PK
    text name
    text slug
  }
  organization_members {
    uuid id PK
    uuid tenant_id FK
    uuid user_id FK
    text status
    timestamptz joined_at
  }
  roles {
    uuid id PK
    uuid tenant_id FK
    text name
    boolean is_system
    text system_key
    boolean is_disabled
  }
  permissions {
    text key PK
    text description
  }
  role_permissions {
    uuid tenant_id FK
    uuid role_id FK
    text permission_key FK
    text effect
  }
  member_roles {
    uuid tenant_id FK
    uuid member_id FK
    uuid role_id FK
  }
  invitations {
    uuid id PK
    uuid tenant_id FK
    text email
    uuid role_id FK
    text token_hash
    timestamptz expires_at
    timestamptz accepted_at
    timestamptz revoked_at
  }
  slug_history {
    uuid tenant_id FK
    text slug
    timestamptz released_at
  }
  auth_tokens {
    uuid id PK
    uuid user_id FK
    text purpose
    text token_hash
    timestamptz expires_at
    timestamptz used_at
  }

  users ||--o{ organization_members : "belongs"
  organizations ||--o{ organization_members : "roster"
  organizations ||--|| organization_directory : "public row"
  organizations ||--o{ roles : "defines"
  roles ||--o{ role_permissions : "grants"
  permissions ||--o{ role_permissions : "granted by"
  organization_members ||--o{ member_roles : "holds"
  roles ||--o{ member_roles : "assigned"
  organizations ||--o{ invitations : "sends"
  roles ||--o{ invitations : "offers"
  organizations ||--o{ slug_history : "renamed from"
  users ||--o{ auth_tokens : "verification and reset"
```

Read this diagram with ADR 0003 and ADR 0004 in mind: `organizations` is the
tenant, `organization_members` is the membership a session resolves, and the
permission a request needs is computed from `member_roles → role_permissions`,
where a **deny wins** and a disabled role contributes nothing.

## 2. Property, assets, requests, and work

```mermaid
erDiagram
  properties {
    uuid id PK
    uuid tenant_id FK
    text name
    text code
    text city
    timestamptz deleted_at
  }
  buildings {
    uuid id PK
    uuid tenant_id FK
    uuid property_id FK
    text name
    integer floors
  }
  units {
    uuid id PK
    uuid tenant_id FK
    uuid building_id FK
    text label
    integer floor
    text status
  }
  unit_members {
    uuid tenant_id FK
    uuid unit_id FK
    uuid member_id FK
    text relation
    boolean is_primary
  }
  assets {
    uuid id PK
    uuid tenant_id FK
    uuid property_id FK
    uuid unit_id FK
    text serial
    text status
  }
  maintenance_categories {
    uuid id PK
    uuid tenant_id FK
    text name_ar
    text name_en
    text default_priority
    boolean is_disabled
  }
  maintenance_requests {
    uuid id PK
    uuid tenant_id FK
    text code
    uuid property_id FK
    uuid unit_id FK
    uuid category_id FK
    uuid asset_id FK
    uuid requester_member_id FK
    text status
    text priority
    text source
    integer version
    text search_text
  }
  request_comments {
    uuid id PK
    uuid tenant_id FK
    uuid request_id FK
    uuid author_member_id FK
    boolean internal
  }
  request_attachments {
    uuid id PK
    uuid tenant_id FK
    uuid request_id FK
    text storage_key
    text status
  }
  activity_events {
    uuid id PK
    uuid tenant_id FK
    uuid request_id FK
    text type
    uuid actor_member_id FK
    jsonb data
  }
  related_requests {
    uuid tenant_id FK
    uuid request_id FK
    uuid related_request_id FK
  }
  work_orders {
    uuid id PK
    uuid tenant_id FK
    uuid request_id FK
    text status
    integer version
  }
  work_order_assignments {
    uuid id PK
    uuid tenant_id FK
    uuid work_order_id FK
    uuid member_id FK
    text role
  }
  work_order_tasks {
    uuid id PK
    uuid tenant_id FK
    uuid work_order_id FK
    integer position
    text label
    boolean done
    uuid done_by_member_id FK
  }
  work_logs {
    uuid id PK
    uuid tenant_id FK
    uuid work_order_id FK
    uuid author_member_id FK
    integer minutes
  }
  request_counters {
    uuid tenant_id PK
    integer last_value
  }

  properties ||--o{ buildings : "contains"
  buildings ||--o{ units : "contains"
  units ||--o{ unit_members : "occupied by"
  organization_members ||--o{ unit_members : "lives in"
  properties ||--o{ assets : "has"
  units ||--o{ assets : "has"
  maintenance_categories ||--o{ maintenance_requests : "classifies"
  properties ||--o{ maintenance_requests : "raised at"
  units ||--o{ maintenance_requests : "raised in"
  assets ||--o{ maintenance_requests : "raised on"
  organization_members ||--o{ maintenance_requests : "requests"
  maintenance_requests ||--o{ request_comments : "discussed in"
  maintenance_requests ||--o{ request_attachments : "evidence"
  maintenance_requests ||--o{ activity_events : "timeline"
  maintenance_requests ||--o{ related_requests : "linked"
  maintenance_requests ||--o{ work_orders : "split into"
  work_orders ||--o{ work_order_assignments : "staffed by"
  organization_members ||--o{ work_order_assignments : "assigned"
  work_orders ||--o{ work_order_tasks : "checklist"
  work_orders ||--o{ work_logs : "hours"
```

Two rules are visible in the types: `maintenance_requests.building_id_snapshot`
freezes where the request was raised even if the unit is later reorganized, and
`request_counters` is **per tenant**, so `REQ-000001` belongs to a workspace rather
than to the platform.

## 3. SLA, notifications, vendors, preventive, and billing

```mermaid
erDiagram
  sla_policies {
    uuid id PK
    uuid tenant_id FK
    text name
    integer version
    boolean is_active
    integer response_minutes
    integer resolution_minutes
    numeric critical_multiplier
    numeric high_multiplier
  }
  sla_instances {
    uuid id PK
    uuid tenant_id FK
    uuid request_id FK
    uuid policy_id FK
    integer policy_version
    timestamptz response_due_at
    timestamptz resolution_due_at
    integer paused_total_seconds
    integer escalation_level
  }
  sla_escalations {
    uuid id PK
    uuid tenant_id FK
    uuid request_id FK
    integer level
    text reason
  }
  notifications {
    uuid id PK
    uuid tenant_id FK
    uuid recipient_member_id FK
    text type
    uuid request_id FK
    text dedupe_key
    timestamptz read_at
    timestamptz emailed_at
  }
  notification_preferences {
    uuid user_id FK
    text type
    text channel
    boolean enabled
  }
  vendors {
    uuid id PK
    uuid tenant_id FK
    text name
    text phone
  }
  work_order_vendor_assignments {
    uuid tenant_id FK
    uuid work_order_id FK
    uuid vendor_id FK
  }
  vendor_quotes {
    uuid id PK
    uuid tenant_id FK
    uuid work_order_id FK
    uuid vendor_id FK
    numeric amount
    text status
  }
  invoices {
    uuid id PK
    uuid tenant_id FK
    text invoice_number
    uuid work_order_id FK
    numeric subtotal
    numeric tax
    numeric total
    text status
    text issued_pdf_hash
  }
  invoice_lines {
    uuid id PK
    uuid tenant_id FK
    uuid invoice_id FK
    numeric amount
    integer position
  }
  payments {
    uuid id PK
    uuid tenant_id FK
    uuid invoice_id FK
    numeric amount
    text method
  }
  preventive_schedules {
    uuid id PK
    uuid tenant_id FK
    text title
    text mode
    integer interval_days
    timestamptz next_run_at
    boolean is_active
  }
  preventive_runs {
    uuid id PK
    uuid tenant_id FK
    uuid schedule_id FK
    uuid request_id FK
    timestamptz generated_at
  }
  invoice_counters {
    uuid tenant_id PK
    integer last_value
  }

  maintenance_requests ||--o| sla_instances : "clocked by"
  sla_policies ||--o{ sla_instances : "versioned into"
  sla_instances ||--o{ sla_escalations : "escalates"
  organization_members ||--o{ notifications : "receives"
  users ||--o{ notification_preferences : "opts out"
  vendors ||--o{ work_order_vendor_assignments : "engaged on"
  work_orders ||--o{ work_order_vendor_assignments : "has firm"
  work_orders ||--o{ vendor_quotes : "quoted for"
  vendors ||--o{ vendor_quotes : "quotes"
  work_orders ||--o{ invoices : "billed as"
  invoices ||--o{ invoice_lines : "lines"
  invoices ||--o{ payments : "settled by"
  preventive_schedules ||--o{ preventive_runs : "generates"
  preventive_runs ||--o| maintenance_requests : "creates"
```

Notes that the diagram cannot show:

- **Money is `numeric(12,2)` and the database re-checks the arithmetic**:
  `tax = round(subtotal × rate / 10000, 2)` and `total = subtotal + tax`, so a
  service that assembles the parts itself cannot store a total that disagrees.
- **`invoices.issued_pdf_hash`** is the immutability proof: an issued invoice's PDF
  is re-checked against the hash before it is served.
- **A queue's idempotency is a table**: `processed_jobs` is claimed
  (`insert … on conflict do nothing`) inside the same transaction as the work, so a
  retried job runs once.
- **`notification_preferences` has no `tenant_id`** on purpose (edge Q73): an
  opt-out belongs to the person, and a tenant-scoped copy would silently not apply
  in another organization.
