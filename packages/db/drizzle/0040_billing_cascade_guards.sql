-- ---------------------------------------------------------------------------
-- Billing delete guards vs. tenant deletion (P11-T2)
--
-- 0039 froze the lines and payments of an issued invoice, but its delete guards
-- could not tell "somebody is deleting this line/receipt" from "the tenant is
-- being deleted and PostgreSQL is cascading". Both look like a DELETE, and the
-- parent invoice is still visible while its children are removed. Tenant deletion
-- (P10-T3) therefore failed once a tenant had an issued invoice.
--
-- The distinction is trigger depth: a direct DELETE fires the guard at depth 1;
-- an invoice cascade fires the line/payment guard at depth 2; an organization
-- cascade adds another level. The guards below allow the cascade levels and keep
-- refusing direct deletes. A new trigger also refuses a direct invoice delete at
-- depth 1, so the only way billing evidence disappears is deleting the tenant
-- itself.
-- ---------------------------------------------------------------------------

create or replace function "billing_guard_invoice_line"()
returns trigger
language plpgsql
as $$
declare
  v_tenant uuid;
  v_invoice uuid;
  v_status text;
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;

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

  -- No parent found means a cascade outside a direct statement; allow it.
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

create or replace function "billing_guard_payment_delete"()
returns trigger
language plpgsql
as $$
begin
  if pg_trigger_depth() > 1 then
    return old;
  end if;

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

create or replace function "billing_guard_invoice_delete"()
returns trigger
language plpgsql
as $$
begin
  if pg_trigger_depth() <= 1 then
    raise exception 'invoice % is a financial record and cannot be deleted; void it instead', old.id
      using errcode = '23514';
  end if;
  return old;
end;
$$;
--> statement-breakpoint
drop trigger if exists "invoices_delete_guard" on "invoices";
--> statement-breakpoint
create trigger "invoices_delete_guard"
  before delete on "invoices"
  for each row execute function "billing_guard_invoice_delete"();
