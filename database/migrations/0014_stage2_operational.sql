-- =====================================================================
-- CANTINOS — 0014 Aşama 2: Hazırlık gerektirmeyen ürünler, müşteri 30 sn iptal,
-- teslim alınmadı akışı ve kasa son teslim edilenler
-- =====================================================================

alter table public.products
  add column if not exists requires_prep boolean not null default true;

-- ---------------------------------------------------------------------
-- 1. Menü ve ürün yönetim RPC'lerine requiresPrep alanının eklenmesi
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
                  'requiresPrep', p.requires_prep,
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
    'requiresPrep', p.requires_prep,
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
    'requiresPrep', p.requires_prep,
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
  v_requires_prep boolean := coalesce((p_product ->> 'requiresPrep')::boolean, true);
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

    if not (p_product ? 'requiresPrep') then
      v_requires_prep := v_existing.requires_prep;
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
           requires_prep = v_requires_prep,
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
    quick_modifiers, requires_prep, track_stock, stock_quantity, low_stock_threshold, stock_restock_rule, auto_closed_by_stock
  ) values (
    v_category_id, v_name, v_description, v_price, v_image_url, v_sort,
    v_status, case when v_status = 'CLOSED' then v_note else null end,
    case when v_status = 'CLOSED' then v_note_public else true end,
    now(),
    v_quick_modifiers, v_requires_prep, v_track_stock, v_stock_qty, v_low_threshold, v_restock_rule, v_auto_closed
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

-- ---------------------------------------------------------------------
-- 2. Yalnız hazırlıksız ürünlerden oluşan siparişlerin doğrudan READY başlaması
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
  v_needs_prep boolean := false;
  v_initial_status text := 'NEW';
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

  select exists (
    select 1
      from public.order_items oi
      join public.products p on p.id = oi.product_id
     where oi.order_id = v_order_id
       and p.requires_prep = true
  ) into v_needs_prep;

  if not v_needs_prep then
    v_initial_status := 'READY';
  end if;

  update public.orders
     set total_amount = v_total,
         order_status = v_initial_status
   where id = v_order_id;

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
  v_needs_prep boolean := false;
  v_initial_status text := 'NEW';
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

  select exists (
    select 1
      from public.order_items oi
      join public.products p on p.id = oi.product_id
     where oi.order_id = v_order_id
       and p.requires_prep = true
  ) into v_needs_prep;

  if not v_needs_prep then
    v_initial_status := 'READY';
  end if;

  if v_initial_status <> 'NEW' then
    update public.orders set order_status = v_initial_status where id = v_order_id;
  end if;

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
-- 3. Kasa salt-okunur bugünkü son teslim edilenler + Bekleme ekranı NEW
-- ---------------------------------------------------------------------
create or replace function public.public_display_orders()
returns jsonb
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'orderNumber', o.order_number,
        'status', o.order_status,
        'updatedAt', o.updated_at
      )
      order by o.updated_at
    ),
    '[]'::jsonb
  )
  from public.orders o
  where o.order_status in ('NEW', 'PREPARING', 'READY');
$$;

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
    if v_mode = 'DELIVERED_TODAY' then
      select coalesce(jsonb_agg(j order by delivered_at desc), '[]'::jsonb)
        into v_result
        from (
          select o.delivered_at,
                 private.staff_order_json(o, true) as j
            from public.orders o
           where o.order_status = 'DELIVERED'
             and o.delivered_at is not null
             and (o.delivered_at at time zone 'Asia/Nicosia')::date = private.today_local()
           order by o.delivered_at desc
           limit 25
        ) s;
      return v_result;
    end if;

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
-- 4. Müşteri ilk 30 saniye iptali + Teslim alınmayan (No-Show) kapatma
-- ---------------------------------------------------------------------
create or replace function public.public_cancel_order(
  p_order_number bigint,
  p_tracking_token text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_order public.orders;
begin
  if p_order_number is null or p_tracking_token is null or length(btrim(p_tracking_token)) < 16 then
    raise exception 'Geçersiz takip bağlantısı.';
  end if;

  select * into v_order
    from public.orders
   where order_number = p_order_number
     and tracking_token = btrim(p_tracking_token)
   for update;

  if v_order.id is null then
    raise exception 'Sipariş bulunamadı.';
  end if;
  if v_order.order_status = 'CANCELLED' then
    raise exception 'Bu sipariş zaten iptal edilmiş.';
  end if;
  if v_order.order_status <> 'NEW' then
    raise exception 'Siparişiniz mutfakta hazırlanmaya başlandığı için iptal edilemez.';
  end if;
  if now() > v_order.created_at + interval '30 seconds' then
    raise exception '30 saniyelik iptal süresi dolmuştur.';
  end if;

  insert into public.order_cancellations (order_id, reason, cancelled_by_staff_id)
  values (v_order.id, 'Müşteri ilk 30 saniye içinde iptal etti', null);

  update public.orders
     set order_status = 'CANCELLED'
   where id = v_order.id;

  -- NEW aşamasında stok geri ekleme (IF_NOT_PREPARING / ALWAYS ikisi de geri ekler; MANAGER_DECIDES için de iptalde geri açılır)
  perform private.return_order_stock(
    v_order.id,
    'NEW',
    'ORDER_CANCEL_RETURN',
    (select array_agg(distinct product_id) from public.order_items where order_id = v_order.id),
    'Müşteri 30 sn iptali #' || v_order.order_number::text,
    null
  );

  perform private.log_event(v_order.id, 'ORDER_CANCELLED', 'NEW', 'Müşteri iptali', null);
  return true;
end;
$$;

create or replace function public.staff_mark_no_show(
  p_token text,
  p_order_id uuid,
  p_restock_product_ids uuid[] default null
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token, array['CASHIER', 'MANAGER']);
  v_order public.orders;
  v_paid numeric;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if v_order.id is null then
    raise exception 'Sipariş bulunamadı.';
  end if;
  if v_order.order_status <> 'READY' then
    raise exception 'Yalnız hazır durumdaki siparişler teslim alınmadı olarak kapatılabilir.';
  end if;

  v_paid := private.order_paid(v_order.id);

  insert into public.order_cancellations (order_id, reason, cancelled_by_staff_id)
  values (v_order.id, 'Teslim alınmadı', v_staff.id);

  update public.orders
     set order_status = 'CANCELLED',
         payment_status = case when v_paid > 0.005 then 'REFUND_PENDING' else payment_status end
   where id = v_order.id;

  perform private.return_order_stock(
    v_order.id,
    'READY',
    'ORDER_CANCEL_RETURN',
    p_restock_product_ids,
    'Teslim alınmadı #' || v_order.order_number::text,
    v_staff.id
  );

  perform private.log_event(v_order.id, 'ORDER_CANCELLED', 'READY', 'Teslim alınmadı', v_staff.id);
  return true;
end;
$$;

-- ---------------------------------------------------------------------
-- RPC İzinleri
-- ---------------------------------------------------------------------
do $$
declare
  f text;
  sigs text[] := array[
    'public.public_cancel_order(bigint,text)',
    'public.staff_mark_no_show(text,uuid,uuid[])'
  ];
begin
  foreach f in array sigs loop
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
