-- =====================================================================
-- CANTINOS — 0013 Aşama 1: Veri tutarlılığı, mutfak bildirimleri ve güvenlik
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Hatalı giriş denemesi koruması (brute-force sınırı)
-- ---------------------------------------------------------------------
create table if not exists public.staff_login_attempts (
  email_lower text primary key,
  failed_count integer not null default 0 check (failed_count >= 0),
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.staff_login_attempts enable row level security;
revoke all on table public.staff_login_attempts from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table public.staff_login_attempts from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on table public.staff_login_attempts from authenticated';
  end if;
end $$;

create or replace function public.staff_login(p_email text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_staff public.staff_accounts;
  v_attempt public.staff_login_attempts;
  v_next_failed integer;
  v_token text;
  v_expires timestamptz := now() + interval '12 hours';
begin
  if v_email = '' or coalesce(p_password, '') = '' then
    raise exception 'E-posta ve parola zorunludur.';
  end if;

  select * into v_attempt
    from public.staff_login_attempts
   where email_lower = v_email
   for update;

  if v_attempt.locked_until is not null and v_attempt.locked_until > now() then
    raise exception 'Çok fazla hatalı giriş denemesi. Lütfen 1 dakika sonra tekrar deneyin.';
  end if;

  select * into v_staff
    from public.staff_accounts
   where lower(email) = v_email
     and active = true
   limit 1;

  if v_staff.id is null
     or v_staff.password_hash is null
     or crypt(p_password, v_staff.password_hash) is distinct from v_staff.password_hash then
    v_next_failed := case
      when v_attempt.email_lower is null then 1
      when v_attempt.updated_at < now() - interval '5 minutes' then 1
      else v_attempt.failed_count + 1
    end;

    insert into public.staff_login_attempts (email_lower, failed_count, locked_until, updated_at)
    values (
      v_email,
      case when v_next_failed >= 5 then 0 else v_next_failed end,
      case when v_next_failed >= 5 then now() + interval '1 minute' else null end,
      now()
    )
    on conflict (email_lower) do update
      set failed_count = excluded.failed_count,
          locked_until = excluded.locked_until,
          updated_at = now();

    raise exception 'E-posta veya parola hatalı.';
  end if;

  delete from public.staff_login_attempts where email_lower = v_email;

  v_token := encode(gen_random_bytes(32), 'hex');

  insert into public.staff_sessions (staff_account_id, token_hash, expires_at, last_seen_at)
  values (v_staff.id, encode(digest(v_token, 'sha256'), 'hex'), v_expires, now());

  delete from public.staff_sessions
   where expires_at < now() - interval '7 days';

  return jsonb_build_object(
    'token', v_token,
    'expiresAt', v_expires,
    'staff', jsonb_build_object(
      'id', v_staff.id,
      'email', v_staff.email,
      'displayName', v_staff.display_name,
      'role', v_staff.role
    )
  );
end;
$$;

-- ---------------------------------------------------------------------
-- 2. Online sipariş spam / stok kilitleme koruması
-- ---------------------------------------------------------------------
create or replace function public.create_online_order(
  p_customer_name text,
  p_customer_phone text,
  p_delivery jsonb,
  p_note text,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_enabled boolean;
  v_name text := btrim(coalesce(p_customer_name, ''));
  v_phone text := btrim(coalesce(p_customer_phone, ''));
  v_phone_digits text := regexp_replace(btrim(coalesce(p_customer_phone, '')), '\D', '', 'g');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_order_id uuid := gen_random_uuid();
  v_number bigint;
  v_token text;
  v_label text;
  v_target timestamptz;
  v_total numeric(12, 2) := 0;
  v_recent_count integer := 0;
  v_line record;
  v_agg record;
begin
  select value = 'true' into v_enabled
    from public.system_settings where key = 'online_ordering_enabled';

  if coalesce(v_enabled, false) = false then
    raise exception 'Şu an online siparişe kapalıyız. Lütfen daha sonra tekrar deneyin.';
  end if;

  if length(v_name) < 2 then
    raise exception 'Ad Soyad en az 2 karakter olmalıdır.';
  end if;
  if length(v_name) > 80 then
    raise exception 'Ad Soyad en fazla 80 karakter olabilir.';
  end if;
  if length(v_phone) < 7 then
    raise exception 'Telefon en az 7 karakter olmalıdır.';
  end if;
  if length(v_phone) > 20 then
    raise exception 'Telefon en fazla 20 karakter olabilir.';
  end if;
  if v_note is not null and length(v_note) > 500 then
    raise exception 'Sipariş notu en fazla 500 karakter olabilir.';
  end if;

  -- Aynı telefon numarasıyla kısa sürede art arda sahte/spam sipariş açılmasını önle.
  if length(v_phone_digits) >= 7 then
    select count(*)
      into v_recent_count
      from public.orders o
     where o.source = 'ONLINE'
       and regexp_replace(coalesce(o.customer_phone, ''), '\D', '', 'g') = v_phone_digits
       and (
         o.order_status in ('NEW', 'PREPARING', 'READY')
         or o.created_at > now() - interval '5 minutes'
       );

    if v_recent_count >= 5 then
      raise exception 'Bu telefon numarası ile çok fazla aktif veya ardışık sipariş var. Lütfen biraz bekleyin.';
    end if;
  end if;

  select d.delivery_label, d.target_at into v_label, v_target
    from private.resolve_delivery(p_delivery) d;

  v_number := nextval('public.order_number_seq');
  v_token := encode(gen_random_bytes(24), 'hex');

  insert into public.orders (
    id, order_number, source, customer_name, customer_phone,
    delivery_label, target_delivery_at, general_note,
    order_status, payment_status, total_amount, tracking_token
  ) values (
    v_order_id, v_number, 'ONLINE', v_name, v_phone,
    v_label, v_target, v_note,
    'NEW', 'WAITING', 0, v_token
  );

  for v_line in select * from private.load_items(p_items)
  loop
    insert into public.order_items (
      order_id, product_id, product_name_snapshot, category_name_snapshot,
      unit_price_snapshot, quantity, line_note, line_total
    ) values (
      v_order_id, v_line.product_id, v_line.product_name, v_line.category_name,
      v_line.unit_price, v_line.quantity, v_line.line_note, v_line.line_total
    );
    v_total := v_total + v_line.line_total;
  end loop;

  for v_agg in
    select product_id, sum(quantity)::integer as total_qty
      from public.order_items
     where order_id = v_order_id
     group by product_id
     order by product_id
  loop
    perform private.apply_stock_delta(
      v_agg.product_id,
      -v_agg.total_qty,
      'ORDER_RESERVE',
      v_order_id,
      'Online sipariş #' || v_number::text,
      null
    );
  end loop;

  update public.orders set total_amount = v_total where id = v_order_id;

  perform private.log_event(v_order_id, 'ORDER_CREATED', null, 'ONLINE', null);

  return jsonb_build_object(
    'orderId', v_order_id,
    'orderNumber', v_number,
    'trackingToken', v_token,
    'trackingPath', '/takip/' || v_number::text || '/' || v_token,
    'totalAmount', v_total,
    'targetDeliveryAt', v_target,
    'deliveryLabel', v_label,
    'createdAt', now()
  );
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Kasiyer aktif sipariş kapsamı + Mutfak yakın iptal bildirimi
-- ---------------------------------------------------------------------
create or replace function public.staff_orders(
  p_token text,
  p_mode text default 'ACTIVE',
  p_search text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token);
  v_result jsonb;
  v_mode text := upper(coalesce(p_mode, 'ACTIVE'));
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
begin
  if v_staff.role = 'KITCHEN' then
    select coalesce(jsonb_agg(j order by prio desc, target_at asc, created_at asc), '[]'::jsonb)
      into v_result
      from (
        select o.priority_override as prio,
               o.target_delivery_at as target_at,
               o.created_at,
               private.staff_order_json(o, false) as j
          from public.orders o
         where o.order_status in ('NEW', 'PREPARING', 'READY')
            or (o.order_status = 'CANCELLED' and o.updated_at > now() - interval '3 minutes')
      ) s;
    return v_result;
  end if;

  if v_staff.role = 'CASHIER' then
    select coalesce(jsonb_agg(j order by target_at asc, created_at asc), '[]'::jsonb)
      into v_result
      from (
        select o.target_delivery_at as target_at,
               o.created_at,
               private.staff_order_json(o, true) as j
          from public.orders o
         where o.order_status in ('NEW', 'PREPARING', 'READY')
      ) s;
    return v_result;
  end if;

  select coalesce(jsonb_agg(j order by created_at desc), '[]'::jsonb)
    into v_result
    from (
      select o.created_at,
             private.staff_order_json(o, true) as j
        from public.orders o
       where (v_mode = 'ALL' or o.order_status not in ('DELIVERED', 'CANCELLED'))
         and (
           v_search is null
           or o.order_number::text ilike '%' || v_search || '%'
           or coalesce(o.customer_name, '') ilike '%' || v_search || '%'
           or coalesce(o.customer_phone, '') ilike '%' || v_search || '%'
         )
       order by o.created_at desc
       limit 300
    ) s;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Sipariş düzeltmede fazla ödeme oluşursa otomatik REFUND_PENDING işareti
-- ---------------------------------------------------------------------
create or replace function public.staff_adjust_order(
  p_token text,
  p_order_id uuid,
  p_items jsonb,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token, array['MANAGER']);
  v_order public.orders;
  v_reason text := private.require_reason(p_reason, 'Düzeltme nedeni');
  v_total numeric(12, 2) := 0;
  v_paid numeric(12, 2) := 0;
  v_old_items jsonb;
  v_item jsonb;
  v_id uuid;
  v_qty integer;
  v_note text;
  v_product record;
  v_old_qty integer;
  v_diff record;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if v_order.id is null then
    raise exception 'Sipariş bulunamadı.';
  end if;

  if v_order.order_status in ('DELIVERED', 'CANCELLED') then
    raise exception 'Kapanmış sipariş düzeltilemez.';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Sepetinizde en az bir ürün olmalıdır.';
  end if;

  v_old_items := private.staff_order_items_json(v_order.id, true);

  create temporary table if not exists _cantinos_old_qty (
    product_id uuid primary key,
    qty integer not null
  ) on commit drop;
  truncate _cantinos_old_qty;

  insert into _cantinos_old_qty (product_id, qty)
  select product_id, sum(quantity)::integer
    from public.order_items
   where order_id = v_order.id
   group by product_id;

  create temporary table if not exists _cantinos_new_lines (
    product_id uuid not null,
    product_name text not null,
    category_name text not null,
    unit_price numeric(12, 2) not null,
    quantity integer not null,
    line_note text,
    line_total numeric(12, 2) not null
  ) on commit drop;
  truncate _cantinos_new_lines;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    if coalesce(v_item ->> 'productId', '') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      raise exception 'Geçersiz ürün seçimi.';
    end if;

    v_id := (v_item ->> 'productId')::uuid;
    v_qty := coalesce((v_item ->> 'quantity')::integer, 0);
    if v_qty < 1 or v_qty > 50 then
      raise exception 'Ürün adedi 1 ile 50 arasında olmalıdır.';
    end if;

    select p.*, c.name as category_name
      into v_product
      from public.products p
      join public.categories c on c.id = p.category_id
     where p.id = v_id
       and p.availability_status <> 'ARCHIVED'
       and c.is_archived = false;

    if v_product.id is null then
      raise exception 'Ürün bulunamadı veya satışta değil.';
    end if;

    select coalesce(qty, 0) into v_old_qty from _cantinos_old_qty where product_id = v_id;
    v_old_qty := coalesce(v_old_qty, 0);

    if v_product.availability_status = 'CLOSED' and v_old_qty = 0 then
      raise exception '% şu anda satışta değil.', v_product.name;
    end if;

    v_note := nullif(btrim(coalesce(v_item ->> 'lineNote', '')), '');
    if v_note is not null and length(v_note) > 200 then
      raise exception 'Ürün notu en fazla 200 karakter olabilir.';
    end if;

    insert into _cantinos_new_lines (
      product_id, product_name, category_name, unit_price, quantity, line_note, line_total
    ) values (
      v_id, v_product.name, v_product.category_name, v_product.price, v_qty, v_note, round(v_product.price * v_qty, 2)
    );
    v_total := v_total + round(v_product.price * v_qty, 2);
  end loop;

  for v_diff in
    select coalesce(o.product_id, n.product_id) as product_id,
           coalesce(o.qty, 0) - coalesce(n.qty, 0) as delta
      from _cantinos_old_qty o
      full outer join (
        select product_id, sum(quantity)::integer as qty
          from _cantinos_new_lines
         group by product_id
      ) n on n.product_id = o.product_id
     where coalesce(o.qty, 0) <> coalesce(n.qty, 0)
     order by coalesce(o.product_id, n.product_id)
  loop
    perform private.apply_stock_delta(
      v_diff.product_id,
      v_diff.delta,
      case when v_diff.delta < 0 then 'ORDER_RESERVE' else 'ORDER_CANCEL_RETURN' end,
      v_order.id,
      'Sipariş düzeltme #' || v_order.order_number::text || ' (' || v_reason || ')',
      v_staff.id
    );
  end loop;

  delete from public.order_items where order_id = v_order.id;

  insert into public.order_items (
    order_id, product_id, product_name_snapshot, category_name_snapshot,
    unit_price_snapshot, quantity, line_note, line_total
  )
  select v_order.id, product_id, product_name, category_name, unit_price, quantity, line_note, line_total
    from _cantinos_new_lines;

  v_paid := private.order_paid(v_order.id);

  update public.orders
     set total_amount = v_total,
         payment_status = case
           when v_paid > v_total + 0.005 then 'REFUND_PENDING'
           when v_paid > 0.005 and abs(v_paid - v_total) <= 0.005 then 'PAID'
           when v_paid < v_total - 0.005 then 'WAITING'
           else payment_status
         end
   where id = v_order.id;

  perform private.log_event(
    v_order.id,
    'ORDER_ADJUSTED',
    v_old_items::text || ' | toplam: ' || v_order.total_amount::text,
    v_total::text || ' | neden: ' || v_reason,
    v_staff.id
  );

  return jsonb_build_object(
    'totalAmount', v_total,
    'paidAmount', v_paid,
    'reason', v_reason
  );
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Kategori ikonunun yönetim listesinde döndürülmesi
-- ---------------------------------------------------------------------
create or replace function public.staff_categories_admin(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token, array['MANAGER']);
  v_result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'name', c.name,
    'sortOrder', c.sort_order,
    'isArchived', c.is_archived,
    'icon', c.icon,
    'productCount', (select count(*) from public.products p where p.category_id = c.id and p.availability_status <> 'ARCHIVED')
  ) order by c.sort_order, c.name), '[]'::jsonb)
  into v_result
  from public.categories c;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Günlük özette teslim edilmemiş peşin ödemelerin ayrıştırılması
-- ---------------------------------------------------------------------
create or replace function public.staff_daily_summary(p_token text, p_date date default null)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token, array['MANAGER', 'CASHIER']);
  v_date date := coalesce(p_date, private.today_local());
  v_active integer := 0;
  v_preparing integer := 0;
  v_ready integer := 0;
  v_waiting integer := 0;
  v_collections numeric := 0;
  v_cash numeric := 0;
  v_card numeric := 0;
  v_refunds numeric := 0;
  v_revenue numeric := 0;
  v_delivered_cash numeric := 0;
  v_delivered_card numeric := 0;
  v_undelivered_paid numeric := 0;
  v_avg numeric;
  v_open integer := 0;
  v_enabled boolean := false;
  v_closing public.cash_closings;
begin
  select
    count(*) filter (where order_status in ('NEW', 'PREPARING', 'READY')),
    count(*) filter (where order_status = 'PREPARING'),
    count(*) filter (where order_status = 'READY'),
    count(*) filter (where payment_status = 'WAITING' and order_status not in ('CANCELLED', 'DELIVERED'))
  into v_active, v_preparing, v_ready, v_waiting
  from public.orders;

  select
    coalesce(sum(case when p.payment_type = 'PAYMENT' then p.amount else -p.amount end), 0),
    coalesce(sum(case when p.payment_method = 'CASH' and p.payment_type = 'PAYMENT' then p.amount
                      when p.payment_method = 'CASH' and p.payment_type = 'REFUND' then -p.amount else 0 end), 0),
    coalesce(sum(case when p.payment_method = 'CARD' and p.payment_type = 'PAYMENT' then p.amount
                      when p.payment_method = 'CARD' and p.payment_type = 'REFUND' then -p.amount else 0 end), 0),
    coalesce(sum(case when p.payment_type = 'REFUND' then p.amount else 0 end), 0)
  into v_collections, v_cash, v_card, v_refunds
  from public.payments p
  where (p.created_at at time zone 'Asia/Nicosia')::date = v_date;

  select
    coalesce(sum(case when p.payment_method = 'CASH' and p.payment_type = 'PAYMENT' then p.amount
                      when p.payment_method = 'CASH' and p.payment_type = 'REFUND' then -p.amount else 0 end), 0),
    coalesce(sum(case when p.payment_method = 'CARD' and p.payment_type = 'PAYMENT' then p.amount
                      when p.payment_method = 'CARD' and p.payment_type = 'REFUND' then -p.amount else 0 end), 0)
  into v_delivered_cash, v_delivered_card
  from public.payments p
  join public.orders o on o.id = p.order_id
  where o.order_status = 'DELIVERED'
    and o.delivered_at is not null
    and (o.delivered_at at time zone 'Asia/Nicosia')::date = v_date;

  select coalesce(sum(private.order_paid(o.id)), 0)
  into v_undelivered_paid
  from public.orders o
  where o.order_status in ('NEW', 'PREPARING', 'READY')
    and private.order_paid(o.id) > 0.005;

  select
    coalesce(sum(o.total_amount), 0),
    round(avg(extract(epoch from (o.delivered_at - o.created_at)) / 60)::numeric, 1)
  into v_revenue, v_avg
  from public.orders o
  where o.order_status = 'DELIVERED'
    and o.delivered_at is not null
    and (o.delivered_at at time zone 'Asia/Nicosia')::date = v_date;

  select count(*) into v_open
  from public.order_problems p
  where p.cleared_at is null;

  select coalesce(value = 'true', false) into v_enabled
  from public.system_settings where key = 'online_ordering_enabled';

  select * into v_closing
  from public.cash_closings
  where business_date = v_date
  order by closed_at desc
  limit 1;

  return jsonb_build_object(
    'businessDate', v_date,
    'activeOrders', v_active,
    'preparingOrders', v_preparing,
    'readyOrders', v_ready,
    'waitingPaymentOrders', v_waiting,
    'collections', v_collections,
    'revenue', v_revenue,
    'cashCollections', v_cash,
    'cardCollections', v_card,
    'deliveredCashCollections', v_delivered_cash,
    'deliveredCardCollections', v_delivered_card,
    'undeliveredPaidTotal', v_undelivered_paid,
    'refunds', v_refunds,
    'averagePrepMinutes', v_avg,
    'cashDifference', case when v_closing.id is null then null else v_closing.difference_amount end,
    'openProblems', v_open,
    'onlineOrderingEnabled', coalesce(v_enabled, false),
    'cashClosed', v_closing.id is not null,
    'cashClosedAt', v_closing.closed_at
  );
end;
$$;
