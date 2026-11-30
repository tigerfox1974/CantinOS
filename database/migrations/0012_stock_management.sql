-- =====================================================================
-- CANTINOS — 0012 Stok takibi, uyarı limiti, otomatik tükenme ve hareketler
-- =====================================================================

alter table public.products
  add column if not exists track_stock boolean not null default false,
  add column if not exists stock_quantity integer not null default 0,
  add column if not exists low_stock_threshold integer not null default 5,
  add column if not exists stock_restock_rule text not null default 'ALWAYS',
  add column if not exists auto_closed_by_stock boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'products_stock_quantity_check'
  ) then
    alter table public.products
      add constraint products_stock_quantity_check check (stock_quantity >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'products_low_stock_threshold_check'
  ) then
    alter table public.products
      add constraint products_low_stock_threshold_check check (low_stock_threshold >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'products_stock_restock_rule_check'
  ) then
    alter table public.products
      add constraint products_stock_restock_rule_check
      check (stock_restock_rule in ('ALWAYS', 'IF_NOT_PREPARING', 'MANAGER_DECIDES'));
  end if;
end $$;

create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  movement_type text not null check (movement_type in (
    'RESTOCK',
    'ORDER_RESERVE',
    'ORDER_CANCEL_RETURN',
    'ORDER_REFUND_RETURN',
    'WASTE',
    'TREAT',
    'STAFF_CONSUMPTION',
    'COUNT_CORRECTION',
    'MANUAL_ZERO'
  )),
  delta integer not null,
  quantity_before integer not null check (quantity_before >= 0),
  quantity_after integer not null check (quantity_after >= 0),
  order_id uuid references public.orders(id) on delete set null,
  note text,
  staff_account_id uuid references public.staff_accounts(id),
  created_at timestamptz not null default now()
);

create index if not exists stock_movements_product_idx
  on public.stock_movements (product_id, created_at desc);

create index if not exists stock_movements_created_idx
  on public.stock_movements (created_at desc);

create index if not exists stock_movements_order_idx
  on public.stock_movements (order_id)
  where order_id is not null;

drop trigger if exists trg_stock_movements_immutable on public.stock_movements;
create trigger trg_stock_movements_immutable
  before update or delete on public.stock_movements
  for each row execute function private.prevent_mutation();

-- ---------------------------------------------------------------------
-- Stok değişimi ve otomatik tükenme/açılma yardımcısı
-- ---------------------------------------------------------------------
create or replace function private.apply_stock_delta(
  p_product_id uuid,
  p_delta integer,
  p_movement_type text,
  p_order_id uuid default null,
  p_note text default null,
  p_staff_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_product public.products;
  v_before integer;
  v_after integer;
begin
  select * into v_product
    from public.products
   where id = p_product_id
   for update;

  if v_product.id is null then
    raise exception 'Ürün bulunamadı.';
  end if;

  if not v_product.track_stock then
    return;
  end if;

  v_before := v_product.stock_quantity;
  v_after := v_before + p_delta;

  if v_after < 0 then
    raise exception '% için yeterli stok yok (kalan: % adet).', v_product.name, v_before;
  end if;

  if p_delta = 0 and p_movement_type <> 'MANUAL_ZERO' then
    return;
  end if;

  insert into public.stock_movements (
    product_id, movement_type, delta, quantity_before, quantity_after,
    order_id, note, staff_account_id
  ) values (
    v_product.id, p_movement_type, p_delta, v_before, v_after,
    p_order_id, nullif(btrim(coalesce(p_note, '')), ''), p_staff_id
  );

  if v_after = 0 and v_product.availability_status = 'ACTIVE' then
    update public.products
       set stock_quantity = 0,
           availability_status = 'CLOSED',
           availability_note = 'Tükendi',
           availability_note_public = true,
           availability_changed_at = now(),
           auto_closed_by_stock = true
     where id = v_product.id;
  elsif v_after > 0 and v_product.availability_status = 'CLOSED' and v_product.auto_closed_by_stock then
    update public.products
       set stock_quantity = v_after,
           availability_status = 'ACTIVE',
           availability_note = null,
           availability_note_public = true,
           availability_changed_at = now(),
           auto_closed_by_stock = false
     where id = v_product.id;
  else
    update public.products
       set stock_quantity = v_after
     where id = v_product.id;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- Sipariş iptal/iade için ortak stok geri ekleme yardımcısı
-- ---------------------------------------------------------------------
create or replace function private.return_order_stock(
  p_order_id uuid,
  p_previous_status text,
  p_movement_type text,
  p_restock_product_ids uuid[],
  p_note text,
  p_staff_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_row record;
  v_should_return boolean;
begin
  if exists (
    select 1
      from public.stock_movements
     where order_id = p_order_id
       and movement_type in ('ORDER_CANCEL_RETURN', 'ORDER_REFUND_RETURN')
  ) then
    return;
  end if;

  for v_row in
    select oi.product_id,
           sum(oi.quantity)::integer as qty,
           p.track_stock,
           p.stock_restock_rule
      from public.order_items oi
      join public.products p on p.id = oi.product_id
     where oi.order_id = p_order_id
     group by oi.product_id, p.track_stock, p.stock_restock_rule
     order by oi.product_id
  loop
    if not v_row.track_stock then
      continue;
    end if;

    if v_row.stock_restock_rule = 'ALWAYS' then
      v_should_return := true;
    elsif v_row.stock_restock_rule = 'IF_NOT_PREPARING' then
      v_should_return := (p_previous_status = 'NEW');
    elsif v_row.stock_restock_rule = 'MANAGER_DECIDES' then
      v_should_return := (p_restock_product_ids is not null and v_row.product_id = any (p_restock_product_ids));
    else
      v_should_return := false;
    end if;

    if v_should_return and v_row.qty > 0 then
      perform private.apply_stock_delta(
        v_row.product_id,
        v_row.qty,
        p_movement_type,
        p_order_id,
        p_note,
        p_staff_id
      );
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------
-- Herkese açık menü RPC güncellemesi (stok & uyarı limiti alanları)
-- ---------------------------------------------------------------------
create or replace function public.get_public_menu()
returns jsonb
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select jsonb_build_object(
    'onlineOrderingEnabled',
      coalesce((select value = 'true' from public.system_settings where key = 'online_ordering_enabled'), false),
    'categories',
      coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', c.id,
            'name', c.name,
            'sortOrder', c.sort_order,
            'icon', c.icon,
            'products', coalesce((
              select jsonb_agg(
                jsonb_build_object(
                  'id', p.id,
                  'name', p.name,
                  'description', p.description,
                  'price', p.price,
                  'imageUrl', p.image_url,
                  'sortOrder', p.sort_order,
                  'availabilityStatus', p.availability_status,
                  'quickModifiers', coalesce(p.quick_modifiers, '{}'::text[]),
                  'availabilityNote',
                    case
                      when p.availability_status = 'CLOSED' and p.availability_note_public then p.availability_note
                      else null
                    end,
                  'trackStock', p.track_stock,
                  'stockQuantity', case when p.track_stock then p.stock_quantity else null end,
                  'lowStockThreshold', case when p.track_stock then p.low_stock_threshold else null end
                )
                order by p.sort_order, p.name
              )
              from public.products p
              where p.category_id = c.id
                and p.availability_status <> 'ARCHIVED'
            ), '[]'::jsonb)
          )
          order by c.sort_order, c.name
        )
        from public.categories c
        where c.is_archived = false
          and exists (
            select 1 from public.products p
            where p.category_id = c.id and p.availability_status <> 'ARCHIVED'
          )
      ), '[]'::jsonb)
  );
$$;

-- ---------------------------------------------------------------------
-- Sipariş oluşturmada atomik stok düşümü (Online & Kasa)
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
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_order_id uuid := gen_random_uuid();
  v_number bigint;
  v_token text;
  v_label text;
  v_target timestamptz;
  v_total numeric(12, 2) := 0;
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

create or replace function public.staff_create_cashier_order(
  p_token text,
  p_items jsonb,
  p_payment_method text,
  p_received_amount numeric default null,
  p_customer_name text default null,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token, array['CASHIER', 'MANAGER']);
  v_method text := upper(coalesce(p_payment_method, ''));
  v_order_id uuid := gen_random_uuid();
  v_number bigint;
  v_total numeric(12, 2) := 0;
  v_received numeric(12, 2);
  v_change numeric(12, 2) := 0;
  v_line record;
  v_agg record;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_customer text := nullif(btrim(coalesce(p_customer_name, '')), '');
  v_created timestamptz := now();
begin
  if v_method not in ('CASH', 'CARD') then
    raise exception 'Ödeme yöntemi seçmelisiniz.';
  end if;
  if v_note is not null and length(v_note) > 500 then
    raise exception 'Sipariş notu en fazla 500 karakter olabilir.';
  end if;
  if v_customer is not null and length(v_customer) > 80 then
    raise exception 'Müşteri adı en fazla 80 karakter olabilir.';
  end if;

  for v_line in select * from private.load_items(p_items)
  loop
    v_total := v_total + v_line.line_total;
  end loop;

  if v_total <= 0 then
    raise exception 'Sipariş tutarı geçersiz.';
  end if;

  if v_method = 'CASH' then
    if p_received_amount is null or p_received_amount < v_total then
      raise exception 'Alınan para sipariş toplamından düşük olamaz.';
    end if;
    v_received := round(p_received_amount, 2);
    v_change := round(v_received - v_total, 2);
  else
    v_received := v_total;
    v_change := 0;
  end if;

  v_number := nextval('public.order_number_seq');

  insert into public.orders (
    id, order_number, source, customer_name, delivery_label,
    target_delivery_at, general_note, order_status, payment_status,
    total_amount, created_at
  ) values (
    v_order_id, v_number, 'CASHIER', v_customer, 'Hemen',
    v_created, v_note, 'NEW', 'PAID',
    v_total, v_created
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
      'Kasa siparişi #' || v_number::text,
      v_staff.id
    );
  end loop;

  insert into public.payments (
    order_id, payment_type, payment_method, amount,
    received_amount, change_amount, created_by_staff_id, note
  ) values (
    v_order_id, 'PAYMENT', v_method, v_total,
    v_received, v_change, v_staff.id, 'Kasa siparişi'
  );

  perform private.log_event(v_order_id, 'ORDER_CREATED', null, 'CASHIER', v_staff.id);

  return jsonb_build_object(
    'orderId', v_order_id,
    'orderNumber', v_number,
    'createdAt', v_created,
    'totalAmount', v_total,
    'paymentMethod', v_method,
    'receivedAmount', v_received,
    'changeAmount', v_change,
    'cashierName', v_staff.display_name,
    'items', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'productName', i.product_name_snapshot,
          'quantity', i.quantity,
          'unitPrice', i.unit_price_snapshot,
          'lineTotal', i.line_total
        )
        order by i.created_at, i.product_name_snapshot
      )
      from public.order_items i where i.order_id = v_order_id
    ), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------
-- Sipariş düzenleme (stok farkı hesaplama dahil)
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

  update public.orders set total_amount = v_total where id = v_order.id;

  perform private.log_event(
    v_order.id,
    'ORDER_ADJUSTED',
    v_old_items::text || ' | toplam: ' || v_order.total_amount::text,
    v_total::text || ' | neden: ' || v_reason,
    v_staff.id
  );

  return jsonb_build_object(
    'totalAmount', v_total,
    'paidAmount', private.order_paid(v_order.id),
    'reason', v_reason
  );
end;
$$;

-- ---------------------------------------------------------------------
-- İptal ve iade (ürün bazlı geri ekleme kuralları)
-- ---------------------------------------------------------------------
drop function if exists public.staff_cancel_order(text, uuid, text);
create or replace function public.staff_cancel_order(
  p_token text,
  p_order_id uuid,
  p_reason text,
  p_restock_product_ids uuid[] default null
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token, array['MANAGER']);
  v_order public.orders;
  v_reason text := private.require_reason(p_reason, 'İptal nedeni');
  v_paid numeric;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if v_order.id is null then
    raise exception 'Sipariş bulunamadı.';
  end if;
  if v_order.order_status = 'DELIVERED' then
    raise exception 'Teslim edilmiş sipariş iptal edilemez.';
  end if;
  if v_order.order_status = 'CANCELLED' then
    raise exception 'Bu sipariş zaten iptal edilmiş.';
  end if;

  v_paid := private.order_paid(v_order.id);

  insert into public.order_cancellations (order_id, reason, cancelled_by_staff_id)
  values (v_order.id, v_reason, v_staff.id);

  update public.orders
     set order_status = 'CANCELLED',
         payment_status = case when v_paid > 0.005 then 'REFUND_PENDING' else payment_status end
   where id = v_order.id;

  perform private.return_order_stock(
    v_order.id,
    v_order.order_status,
    'ORDER_CANCEL_RETURN',
    p_restock_product_ids,
    'Sipariş iptali #' || v_order.order_number::text || ' (' || v_reason || ')',
    v_staff.id
  );

  perform private.log_event(v_order.id, 'ORDER_CANCELLED', v_order.order_status, v_reason, v_staff.id);
  return true;
end;
$$;

drop function if exists public.staff_refund_order(text, uuid, text, numeric, text);
create or replace function public.staff_refund_order(
  p_token text,
  p_order_id uuid,
  p_method text,
  p_amount numeric,
  p_reason text,
  p_restock_product_ids uuid[] default null
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token, array['MANAGER']);
  v_order public.orders;
  v_method text := upper(coalesce(p_method, ''));
  v_reason text := private.require_reason(p_reason, 'İade nedeni');
  v_paid numeric;
  v_remaining numeric;
begin
  if v_method not in ('CASH', 'CARD') then
    raise exception 'İade yöntemi seçmelisiniz.';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'İade tutarı sıfırdan büyük olmalıdır.';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if v_order.id is null then
    raise exception 'Sipariş bulunamadı.';
  end if;

  v_paid := private.order_paid(v_order.id);
  if p_amount > v_paid + 0.005 then
    raise exception 'İade tutarı alınan ödemeden büyük olamaz.';
  end if;

  insert into public.payments (
    order_id, payment_type, payment_method, amount,
    created_by_staff_id, note
  ) values (
    v_order.id, 'REFUND', v_method, round(p_amount, 2), v_staff.id, v_reason
  );

  v_remaining := round(v_paid - p_amount, 2);

  update public.orders
     set payment_status = case
       when v_order.order_status = 'CANCELLED' and v_remaining <= 0.005 then 'REFUNDED'
       when v_order.order_status = 'CANCELLED' then 'REFUND_PENDING'
       when v_remaining <= 0.005 then 'REFUNDED'
       when v_remaining >= v_order.total_amount - 0.005 then 'PAID'
       else 'REFUND_PENDING'
     end
   where id = v_order.id;

  if v_remaining <= 0.005 and v_order.order_status <> 'CANCELLED' then
    perform private.return_order_stock(
      v_order.id,
      v_order.order_status,
      'ORDER_REFUND_RETURN',
      p_restock_product_ids,
      'Sipariş iadesi #' || v_order.order_number::text || ' (' || v_reason || ')',
      v_staff.id
    );
  end if;

  perform private.log_event(
    v_order.id, 'REFUND_ISSUED', v_order.payment_status, v_remaining::text, v_staff.id
  );

  return true;
end;
$$;

-- ---------------------------------------------------------------------
-- Yönetim ürün RPC'leri güncellemesi (stok alanları + manuel/otomatik ayrımı)
-- ---------------------------------------------------------------------
create or replace function public.staff_set_product_availability(
  p_token text,
  p_product_id uuid,
  p_status text,
  p_note text default null,
  p_note_public boolean default true
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token, array['MANAGER']);
  v_status text := upper(coalesce(p_status, ''));
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_product public.products;
begin
  if v_status not in ('ACTIVE', 'CLOSED', 'ARCHIVED') then
    raise exception 'Geçersiz ürün durumu.';
  end if;

  select * into v_product from public.products where id = p_product_id for update;
  if v_product.id is null then
    raise exception 'Ürün bulunamadı.';
  end if;

  if v_status = 'CLOSED' and v_note is null then
    raise exception 'Ürünü kapatırken neden yazmak zorunludur.';
  end if;

  if v_status = 'ACTIVE' and v_product.track_stock and v_product.stock_quantity <= 0 then
    raise exception 'Stoğu 0 olan ürün satışa açılmadan önce stok eklenmelidir.';
  end if;

  if v_note is not null and length(v_note) > 300 then
    raise exception 'Kapatma nedeni en fazla 300 karakter olabilir.';
  end if;

  update public.products
     set availability_status = v_status,
         availability_note = case when v_status = 'CLOSED' then v_note else null end,
         availability_note_public = case when v_status = 'CLOSED' then coalesce(p_note_public, true) else true end,
         availability_changed_at = now(),
         auto_closed_by_stock = false
   where id = v_product.id;

  return true;
end;
$$;

create or replace function public.staff_save_product(p_token text, p_product jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token, array['MANAGER']);
  v_id_text text := nullif(btrim(coalesce(p_product ->> 'id', '')), '');
  v_id uuid;
  v_existing public.products;
  v_name text := btrim(coalesce(p_product ->> 'name', ''));
  v_category_id uuid;
  v_price numeric;
  v_description text := nullif(btrim(coalesce(p_product ->> 'description', '')), '');
  v_image_url text := nullif(btrim(coalesce(p_product ->> 'imageUrl', '')), '');
  v_sort integer := coalesce((p_product ->> 'sortOrder')::integer, 0);
  v_status text := upper(coalesce(nullif(p_product ->> 'availabilityStatus', ''), 'ACTIVE'));
  v_note text := nullif(btrim(coalesce(p_product ->> 'availabilityNote', '')), '');
  v_note_public boolean := coalesce((p_product ->> 'availabilityNotePublic')::boolean, true);
  v_quick_modifiers text[] := coalesce((select array_agg(elem) from jsonb_array_elements_text(coalesce(p_product -> 'quickModifiers', '[]'::jsonb)) elem), '{}'::text[]);
  v_track_stock boolean := coalesce((p_product ->> 'trackStock')::boolean, false);
  v_stock_qty integer := coalesce((p_product ->> 'stockQuantity')::integer, 0);
  v_low_threshold integer := coalesce((p_product ->> 'lowStockThreshold')::integer, 5);
  v_restock_rule text := upper(coalesce(nullif(p_product ->> 'stockRestockRule', ''), 'ALWAYS'));
  v_auto_closed boolean := false;
  v_category public.categories;
begin
  if length(v_name) < 2 or length(v_name) > 120 then
    raise exception 'Ürün adı 2 ile 120 karakter arasında olmalıdır.';
  end if;

  if coalesce(p_product ->> 'categoryId', '') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    raise exception 'Kategori seçmelisiniz.';
  end if;
  v_category_id := (p_product ->> 'categoryId')::uuid;

  select * into v_category from public.categories where id = v_category_id;
  if v_category.id is null or v_category.is_archived then
    raise exception 'Seçilen kategori kullanılamıyor.';
  end if;

  begin
    v_price := round((p_product ->> 'price')::numeric, 2);
  exception when others then
    raise exception 'Ürün fiyatı geçersiz.';
  end;

  if v_price is null or v_price < 0 then
    raise exception 'Ürün fiyatı negatif olamaz.';
  end if;
  if v_description is not null and length(v_description) > 1000 then
    raise exception 'Ürün açıklaması en fazla 1000 karakter olabilir.';
  end if;
  if v_image_url is not null and length(v_image_url) > 1000 then
    raise exception 'Görsel adresi geçersiz.';
  end if;
  if v_status not in ('ACTIVE', 'CLOSED', 'ARCHIVED') then
    raise exception 'Geçersiz ürün durumu.';
  end if;
  if v_stock_qty < 0 then
    raise exception 'Stok miktarı negatif olamaz.';
  end if;
  if v_low_threshold < 0 then
    raise exception 'Stok uyarı limiti negatif olamaz.';
  end if;
  if v_restock_rule not in ('ALWAYS', 'IF_NOT_PREPARING', 'MANAGER_DECIDES') then
    raise exception 'Geçersiz stok geri ekleme kuralı.';
  end if;

  if v_id_text is not null then
    if v_id_text !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      raise exception 'Geçersiz ürün kimliği.';
    end if;
    v_id := v_id_text::uuid;

    select * into v_existing from public.products where id = v_id for update;
    if v_existing.id is null then
      raise exception 'Ürün bulunamadı.';
    end if;

    if not (p_product ? 'trackStock') then
      v_track_stock := v_existing.track_stock;
    end if;
    if not (p_product ? 'stockQuantity') then
      v_stock_qty := v_existing.stock_quantity;
    end if;
    if not (p_product ? 'lowStockThreshold') then
      v_low_threshold := v_existing.low_stock_threshold;
    end if;
    if not (p_product ? 'stockRestockRule') then
      v_restock_rule := v_existing.stock_restock_rule;
    end if;

    v_status := v_existing.availability_status;
    v_note := v_existing.availability_note;
    v_note_public := v_existing.availability_note_public;
    v_auto_closed := v_existing.auto_closed_by_stock;

    if p_product ? 'availabilityStatus' then
      v_status := upper(coalesce(nullif(p_product ->> 'availabilityStatus', ''), v_existing.availability_status));
      if v_status = 'CLOSED' then
        v_note := coalesce(nullif(btrim(coalesce(p_product ->> 'availabilityNote', '')), ''), v_existing.availability_note);
        if v_note is null then
          raise exception 'Ürünü kapatırken neden yazmak zorunludur.';
        end if;
        v_auto_closed := false;
      elsif v_status = 'ACTIVE' then
        v_note := null;
        v_auto_closed := false;
      end if;
    end if;

    if v_track_stock and v_stock_qty = 0 and v_status = 'ACTIVE' then
      v_status := 'CLOSED';
      v_note := 'Tükendi';
      v_note_public := true;
      v_auto_closed := true;
    elsif v_track_stock and v_stock_qty > 0 and v_status = 'CLOSED' and v_auto_closed then
      v_status := 'ACTIVE';
      v_note := null;
      v_note_public := true;
      v_auto_closed := false;
    elsif not v_track_stock and v_status = 'CLOSED' and v_auto_closed then
      v_status := 'ACTIVE';
      v_note := null;
      v_note_public := true;
      v_auto_closed := false;
    end if;

    if v_track_stock and v_stock_qty <> v_existing.stock_quantity then
      insert into public.stock_movements (
        product_id, movement_type, delta, quantity_before, quantity_after,
        note, staff_account_id
      ) values (
        v_id,
        'COUNT_CORRECTION',
        v_stock_qty - v_existing.stock_quantity,
        v_existing.stock_quantity,
        v_stock_qty,
        'Ürün düzenlemeden stok güncellemesi',
        v_staff.id
      );
    end if;

    update public.products
       set category_id = v_category_id,
           name = v_name,
           description = v_description,
           price = v_price,
           image_url = v_image_url,
           sort_order = v_sort,
           availability_status = v_status,
           quick_modifiers = case when p_product ? 'quickModifiers' then v_quick_modifiers else quick_modifiers end,
           availability_note = case when v_status = 'CLOSED' then v_note else null end,
           availability_note_public = case when v_status = 'CLOSED' then v_note_public else true end,
           availability_changed_at = case when availability_status <> v_status then now() else availability_changed_at end,
           track_stock = v_track_stock,
           stock_quantity = v_stock_qty,
           low_stock_threshold = v_low_threshold,
           stock_restock_rule = v_restock_rule,
           auto_closed_by_stock = v_auto_closed
     where id = v_id;

    return jsonb_build_object('id', v_id);
  end if;

  if v_track_stock and v_stock_qty = 0 and v_status = 'ACTIVE' then
    v_status := 'CLOSED';
    v_note := 'Tükendi';
    v_note_public := true;
    v_auto_closed := true;
  end if;

  if v_status = 'CLOSED' and v_note is null then
    raise exception 'Ürünü kapatırken neden yazmak zorunludur.';
  end if;

  insert into public.products (
    category_id, name, description, price, image_url, sort_order,
    availability_status, availability_note, availability_note_public, availability_changed_at,
    quick_modifiers, track_stock, stock_quantity, low_stock_threshold, stock_restock_rule, auto_closed_by_stock
  ) values (
    v_category_id, v_name, v_description, v_price, v_image_url, v_sort,
    v_status, case when v_status = 'CLOSED' then v_note else null end,
    case when v_status = 'CLOSED' then v_note_public else true end,
    now(),
    v_quick_modifiers, v_track_stock, v_stock_qty, v_low_threshold, v_restock_rule, v_auto_closed
  )
  returning id into v_id;

  if v_track_stock and v_stock_qty > 0 then
    insert into public.stock_movements (
      product_id, movement_type, delta, quantity_before, quantity_after,
      note, staff_account_id
    ) values (
      v_id, 'RESTOCK', v_stock_qty, 0, v_stock_qty, 'Başlangıç stoğu', v_staff.id
    );
  end if;

  return jsonb_build_object('id', v_id);
end;
$$;

create or replace function public.staff_products_admin(p_token text)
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
    'id', p.id,
    'categoryId', p.category_id,
    'categoryName', c.name,
    'name', p.name,
    'description', p.description,
    'price', p.price,
    'imageUrl', p.image_url,
    'sortOrder', p.sort_order,
    'availabilityStatus', p.availability_status,
    'availabilityNote', p.availability_note,
    'availabilityNotePublic', p.availability_note_public,
    'quickModifiers', coalesce(p.quick_modifiers, '{}'::text[]),
    'trackStock', p.track_stock,
    'stockQuantity', p.stock_quantity,
    'lowStockThreshold', p.low_stock_threshold,
    'stockRestockRule', p.stock_restock_rule,
    'autoClosedByStock', p.auto_closed_by_stock
  ) order by c.sort_order, p.sort_order, p.name), '[]'::jsonb)
  into v_result
  from public.products p
  join public.categories c on c.id = p.category_id;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------
-- Kasiyer ve Yönetici için stok RPC'leri
-- ---------------------------------------------------------------------
create or replace function public.staff_stock_products(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token, array['CASHIER', 'MANAGER']);
  v_result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'categoryId', p.category_id,
    'categoryName', c.name,
    'name', p.name,
    'availabilityStatus', p.availability_status,
    'availabilityNote', p.availability_note,
    'trackStock', p.track_stock,
    'stockQuantity', p.stock_quantity,
    'lowStockThreshold', p.low_stock_threshold,
    'stockRestockRule', p.stock_restock_rule,
    'autoClosedByStock', p.auto_closed_by_stock
  ) order by c.sort_order, p.sort_order, p.name), '[]'::jsonb)
  into v_result
  from public.products p
  join public.categories c on c.id = p.category_id
  where p.availability_status <> 'ARCHIVED'
    and c.is_archived = false;

  return v_result;
end;
$$;

create or replace function public.staff_adjust_stock(
  p_token text,
  p_product_id uuid,
  p_movement_type text,
  p_delta integer,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token, array['CASHIER', 'MANAGER']);
  v_type text := upper(coalesce(p_movement_type, ''));
  v_product public.products;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_type not in ('RESTOCK', 'WASTE', 'TREAT', 'STAFF_CONSUMPTION', 'COUNT_CORRECTION', 'MANUAL_ZERO') then
    raise exception 'Geçersiz stok hareket türü.';
  end if;

  select * into v_product from public.products where id = p_product_id for update;
  if v_product.id is null or v_product.availability_status = 'ARCHIVED' then
    raise exception 'Ürün bulunamadı.';
  end if;

  if not v_product.track_stock then
    raise exception '% ürününde stok takibi kapalı.', v_product.name;
  end if;

  if v_type = 'RESTOCK' and coalesce(p_delta, 0) <= 0 then
    raise exception 'Teslimat miktarı sıfırdan büyük olmalıdır.';
  end if;
  if v_type in ('WASTE', 'TREAT', 'STAFF_CONSUMPTION') and coalesce(p_delta, 0) >= 0 then
    raise exception 'Düşüm miktarı negatif olmalıdır.';
  end if;
  if v_type = 'COUNT_CORRECTION' and coalesce(p_delta, 0) = 0 then
    raise exception 'Sayım farkı sıfır olamaz.';
  end if;

  if v_type = 'MANUAL_ZERO' then
    perform private.apply_stock_delta(
      v_product.id,
      -v_product.stock_quantity,
      'MANUAL_ZERO',
      null,
      coalesce(v_note, 'Stok sıfırlandı'),
      v_staff.id
    );
  else
    perform private.apply_stock_delta(
      v_product.id,
      p_delta,
      v_type,
      null,
      v_note,
      v_staff.id
    );
  end if;

  select * into v_product from public.products where id = p_product_id;

  return jsonb_build_object(
    'productId', v_product.id,
    'stockQuantity', v_product.stock_quantity,
    'availabilityStatus', v_product.availability_status,
    'autoClosedByStock', v_product.auto_closed_by_stock
  );
end;
$$;

create or replace function public.staff_mark_product_out_of_stock(
  p_token text,
  p_product_id uuid,
  p_note text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token, array['CASHIER', 'MANAGER']);
  v_product public.products;
  v_note text := coalesce(nullif(btrim(coalesce(p_note, '')), ''), 'Tükendi');
begin
  select * into v_product from public.products where id = p_product_id for update;
  if v_product.id is null or v_product.availability_status = 'ARCHIVED' then
    raise exception 'Ürün bulunamadı.';
  end if;

  if v_product.track_stock then
    perform private.apply_stock_delta(
      v_product.id,
      -v_product.stock_quantity,
      'MANUAL_ZERO',
      null,
      'Mutfak/Kasa bildirimi ile tükendi işaretlendi',
      v_staff.id
    );
  else
    update public.products
       set availability_status = 'CLOSED',
           availability_note = v_note,
           availability_note_public = true,
           availability_changed_at = now(),
           auto_closed_by_stock = false
     where id = v_product.id;
  end if;

  return true;
end;
$$;

create or replace function public.staff_stock_movements(
  p_token text,
  p_product_id uuid default null,
  p_limit integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token, array['CASHIER', 'MANAGER']);
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 500);
  v_result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'productId', m.product_id,
    'productName', p.name,
    'movementType', m.movement_type,
    'delta', m.delta,
    'quantityBefore', m.quantity_before,
    'quantityAfter', m.quantity_after,
    'orderId', m.order_id,
    'orderNumber', o.order_number,
    'note', m.note,
    'staffName', sa.display_name,
    'createdAt', m.created_at
  ) order by m.created_at desc), '[]'::jsonb)
  into v_result
  from (
    select *
      from public.stock_movements
     where p_product_id is null or product_id = p_product_id
     order by created_at desc
     limit v_limit
  ) m
  join public.products p on p.id = m.product_id
  left join public.orders o on o.id = m.order_id
  left join public.staff_accounts sa on sa.id = m.staff_account_id;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------
-- RLS ve RPC izinleri
-- ---------------------------------------------------------------------
alter table public.stock_movements enable row level security;
revoke all on table public.stock_movements from public;

do $$
declare
  f text;
  revoke_sigs text[] := array[
    'public.staff_cancel_order(text,uuid,text,uuid[])',
    'public.staff_refund_order(text,uuid,text,numeric,text,uuid[])',
    'public.staff_stock_products(text)',
    'public.staff_adjust_stock(text,uuid,text,integer,text)',
    'public.staff_mark_product_out_of_stock(text,uuid,text)',
    'public.staff_stock_movements(text,uuid,integer)'
  ];
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table public.stock_movements from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on table public.stock_movements from authenticated';
  end if;

  foreach f in array revoke_sigs loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', f);
    end if;
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', f);
      execute format('grant execute on function %s to anon', f);
    end if;
  end loop;
end $$;
