-- ---------------------------------------------------------------------------
-- Billing guards (P11-T2; the four billing rules from the instruction file)
--
-- 1. **No overpayment.** A payment may not take the sum past the invoice total.
--    The service checks it for a 400 with the remaining balance; this trigger is
--    what makes it true when two writers read the same balance at once. It locks
--    the invoice row, sums the other receipts, and refuses the insert/update.
--
-- 2. **A payment is evidence.** `recorded_by_member_id` is required by the
--    column, and a receipt cannot be deleted while its invoice exists. (A cascade
--    from deleting the invoice/tenant is allowed: the parent row is already gone.)
--
-- 3. **An issued invoice is not editable.** Its number, job, creator, currency,
--    money, and tax rate are frozen; its status may only move along the documented
--    lifecycle; its lines cannot be inserted, changed, or deleted. Correcting an
--    issued bill is `void` with a reason plus a replacement invoice.
--
-- 4. **The PDF is the issue document.** The issue snapshot columns are frozen
--    after issue, and the CHECK in 0038 requires them whenever the status is
--    issued/partially_paid/paid. Serving it is a read of those bytes, never a
--    re-render.
--
-- `invoice_counters` also gets the standard tenant policy, and the shipped
-- `manager` role receives `invoice.manage` for tenants that predate this module
-- (new tenants get it from `SYSTEM_ROLES`). The two `NO FORCE` statements are
-- transaction-local and reversed before commit, exactly like 0033.
-- ---------------------------------------------------------------------------

create or replace function "billing_guard_invoice_update"()
returns trigger
language plpgsql
as $$
begin
  if old.status <> 'draft' and (
    new.invoice_number is distinct from old.invoice_number
    or new.work_order_id is distinct from old.work_order_id
    or new.created_by_member_id is distinct from old.created_by_member_id
    or new.currency is distinct from old.currency
    or new.subtotal is distinct from old.subtotal
    or new.tax is distinct from old.tax
    or new.total is distinct from old.total
    or new.tax_rate_basis_points is distinct from old.tax_rate_basis_points
    or new.issued_pdf_key is distinct from old.issued_pdf_key
    or new.issued_pdf_hash is distinct from old.issued_pdf_hash
    or new.issued_pdf_byte_size is distinct from old.issued_pdf_byte_size
    or new.issued_pdf_created_at is distinct from old.issued_pdf_created_at
  ) then
    raise exception
      'invoice % is % and its financial document is immutable; void it and issue a replacement',
      old.id, old.status
      using errcode = '23514';
  end if;

  if new.status is distinct from old.status and not (
    (old.status = 'draft' and new.status in ('issued', 'void'))
    or (old.status = 'issued' and new.status in ('partially_paid', 'paid', 'void'))
    or (old.status = 'partially_paid' and new.status in ('paid', 'void'))
  ) then
    raise exception 'invoice % cannot move from % to %', old.id, old.status, new.status
      using errcode = '23514';
  end if;

  return new;
end;
$$;
--> statement-breakpoint
drop trigger if exists "invoices_billing_guard" on "invoices";
--> statement-breakpoint
create trigger "invoices_billing_guard"
  before update on "invoices"
  for each row execute function "billing_guard_invoice_update"();
--> statement-breakpoint

create or replace function "billing_guard_payment"()
returns trigger
language plpgsql
as $$
declare
  v_total numeric(12, 2);
  v_status text;
  v_paid numeric(12, 2);
begin
  if tg_op = 'UPDATE' and (
    new.tenant_id is distinct from old.tenant_id
    or new.invoice_id is distinct from old.invoice_id
  ) then
    raise exception 'a recorded payment cannot be moved to another invoice or tenant'
      using errcode = '23514';
  end if;

  select total, status into v_total, v_status
    from "invoices"
   where tenant_id = new.tenant_id and id = new.invoice_id
   for update;

  if not found then
    raise exception 'invoice % does not exist in this tenant', new.invoice_id
      using errcode = '23503';
  end if;

  if v_status not in ('issued', 'partially_paid') then
    raise exception 'invoice % is % and cannot receive a payment', new.invoice_id, v_status
      using errcode = '23514';
  end if;

  select coalesce(sum(amount), 0) into v_paid
    from "payments"
   where tenant_id = new.tenant_id
     and invoice_id = new.invoice_id
     and (tg_op = 'INSERT' or id <> new.id);

  if v_paid + new.amount > v_total then
    raise exception 'payment of % would take invoice % past its total of %',
      new.amount, new.invoice_id, v_total
      using errcode = '23514';
  end if;

  return new;
end;
$$;
--> statement-breakpoint
drop trigger if exists "payments_billing_guard" on "payments";
--> statement-breakpoint
create trigger "payments_billing_guard"
  before insert or update on "payments"
  for each row execute function "billing_guard_payment"();
--> statement-breakpoint

create or replace function "billing_guard_payment_delete"()
returns trigger
language plpgsql
as $$
begin
  -- The parent invoice is already gone during a cascade (invoice or tenant
  -- deletion), and that is the one supported way a payment row disappears.
  perform 1 from "invoices"
   where tenant_id = old.tenant_id and id = old.invoice_id;
  if found then
    raise exception 'payment % is recorded evidence and cannot be deleted', old.id
      using errcode = '23514';
  end if;
  return old;
end;
$$;
--> statement-breakpoint
drop trigger if exists "payments_no_delete" on "payments";
--> statement-breakpoint
create trigger "payments_no_delete"
  before delete on "payments"
  for each row execute function "billing_guard_payment_delete"();
--> statement-breakpoint

create or replace function "billing_guard_invoice_line"()
returns trigger
language plpgsql
as $$
declare
  v_tenant uuid;
  v_invoice uuid;
  v_status text;
begin
  if tg_op = 'DELETE' then
    v_tenant := old.tenant_id;
    v_invoice := old.invoice_id;
  else
    v_tenant := new.tenant_id;
    v_invoice := new.invoice_id;
  end if;

  select status into v_status
    from "invoices"
   where tenant_id = v_tenant and id = v_invoice
   for update;

  -- No parent found means a cascade is in progress, which is allowed.
  if found and v_status <> 'draft' then
    raise exception 'lines of invoice % are frozen once it is %', v_invoice, v_status
      using errcode = '23514';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
--> statement-breakpoint
drop trigger if exists "invoice_lines_billing_guard" on "invoice_lines";
--> statement-breakpoint
create trigger "invoice_lines_billing_guard"
  before insert or update or delete on "invoice_lines"
  for each row execute function "billing_guard_invoice_line"();
--> statement-breakpoint

alter table "invoice_counters" enable row level security;
--> statement-breakpoint
alter table "invoice_counters" force row level security;
--> statement-breakpoint
create policy "invoice_counters_tenant_isolation" on "invoice_counters"
  for all
  using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
  with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "roles" no force row level security;
--> statement-breakpoint
alter table "role_permissions" no force row level security;
--> statement-breakpoint
insert into "role_permissions" ("tenant_id", "role_id", "permission_key", "effect")
select r."tenant_id", r."id", p."key", 'allow'
  from "roles" r
  join "permissions" p on p."key" = 'invoice.manage'
 where r."system_key" = 'manager'
on conflict ("role_id", "permission_key") do nothing;
--> statement-breakpoint
alter table "roles" force row level security;
--> statement-breakpoint
alter table "role_permissions" force row level security;
