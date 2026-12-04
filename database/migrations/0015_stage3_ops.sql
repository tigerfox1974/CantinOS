-- =====================================================================
-- CANTINOS — 0015 Aşama 3 Operasyonel İyileştirmeler:
-- 3.4 Dinamik tahmini hazırlama süresi & sıra konumu
-- 3.7 Teneffüs/saat ısı haritası & zayi/ikram maliyet raporu
-- =====================================================================

create or replace function private.kitchen_avg_prep_minutes()
returns numeric
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select coalesce(
    (
      select greatest(2, least(12, round(avg(extract(epoch from (o.delivered_at - o.created_at)) / 60.0)::numeric)))
      from public.orders o
      where o.order_status = 'DELIVERED'
        and o.delivered_at is not null
        and o.delivered_at > o.created_at
        and extract(epoch from (o.delivered_at - o.created_at)) between 60 and 3600
        and (o.created_at at time zone 'Asia/Nicosia')::date >= private.today_local() - 7
    ),
    4
  );
$$;

-- ---------------------------------------------------------------------
-- 1. Public Menü + Genel Tahmini Hazırlık Süresi
-- ---------------------------------------------------------------------
create or replace function public.get_public_menu()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_avg numeric := private.kitchen_avg_prep_minutes();
  v_queue int := 0;
  v_base int;
  v_min int;
  v_max int;
begin
  select count(*)::int
    into v_queue
    from public.orders
   where order_status in ('NEW', 'PREPARING');

  v_base := greatest(2, least(12, round(v_avg)::int));
  v_min := greatest(2, v_base + (case when v_queue > 0 then ((v_queue - 1) / 3) * 2 else 0 end));
  v_max := v_min + greatest(3, round(v_base * 0.5)::int);

  return jsonb_build_object(
    'onlineOrderingEnabled',
      coalesce((select value = 'true' from public.system_settings where key = 'online_ordering_enabled'), false),
    'estimatedWaitMinMinutes', v_min,
    'estimatedWaitMaxMinutes', v_max,
    'activeQueueCount', v_queue,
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
end;
$$;

-- ---------------------------------------------------------------------
-- 2. Sipariş Takibi + Dinamik Sıra ve Tahmini Hazır Olma Zaman Aralığı
-- ---------------------------------------------------------------------
create or replace function public.track_order(p_order_number bigint, p_tracking_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_order public.orders;
  v_avg numeric := private.kitchen_avg_prep_minutes();
  v_ahead int := 0;
  v_queue_pos int := null;
  v_base int;
  v_min int := null;
  v_max int := null;
  v_anchor timestamptz;
  v_est_start timestamptz := null;
  v_est_end timestamptz := null;
begin
  if p_order_number is null or p_tracking_token is null or length(btrim(p_tracking_token)) < 16 then
    return null;
  end if;

  select * into v_order
    from public.orders
   where order_number = p_order_number
     and tracking_token = btrim(p_tracking_token)
   limit 1;

  if v_order.id is null then
    return null;
  end if;

  if v_order.tracking_expires_at is not null and now() > v_order.tracking_expires_at then
    return jsonb_build_object('expired', true, 'order', null);
  end if;

  if v_order.order_status in ('NEW', 'PREPARING') then
    select count(*)::int
      into v_ahead
      from public.orders o
     where o.order_status in ('NEW', 'PREPARING')
       and o.id <> v_order.id
       and (
         o.target_delivery_at < v_order.target_delivery_at
         or (o.target_delivery_at = v_order.target_delivery_at and o.order_number < v_order.order_number)
       );

    v_queue_pos := v_ahead + 1;
    v_base := case
      when v_order.order_status = 'PREPARING' then greatest(2, round(v_avg * 0.6)::int)
      else greatest(2, least(12, round(v_avg)::int))
    end;
    v_min := greatest(2, v_base + (v_ahead / 3) * 2);
    v_max := v_min + greatest(3, round(v_avg * 0.5)::int);
    v_anchor := greatest(now(), coalesce(v_order.target_delivery_at, now()));
    v_est_start := v_anchor + make_interval(mins => v_min);
    v_est_end := v_anchor + make_interval(mins => v_max);
  end if;

  return jsonb_build_object(
    'expired', false,
    'order', jsonb_build_object(
      'orderNumber', v_order.order_number,
      'status', v_order.order_status,
      'paymentStatus', v_order.payment_status,
      'totalAmount', v_order.total_amount,
      'deliveryLabel', v_order.delivery_label,
      'targetDeliveryAt', v_order.target_delivery_at,
      'generalNote', v_order.general_note,
      'createdAt', v_order.created_at,
      'updatedAt', v_order.updated_at,
      'deliveredAt', v_order.delivered_at,
      'queuePosition', v_queue_pos,
      'estimatedMinMinutes', v_min,
      'estimatedMaxMinutes', v_max,
      'estimatedReadyStartAt', v_est_start,
      'estimatedReadyEndAt', v_est_end,
      'items', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'productName', i.product_name_snapshot,
            'quantity', i.quantity,
            'lineNote', i.line_note,
            'unitPrice', i.unit_price_snapshot,
            'lineTotal', i.line_total
          )
          order by i.created_at, i.product_name_snapshot
        )
        from public.order_items i
        where i.order_id = v_order.id
      ), '[]'::jsonb)
    )
  );
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Gelişmiş İşletme Analitiği: Yoğunluk Isı Haritası & Zayi/İkram Maliyeti
-- ---------------------------------------------------------------------
create or replace function public.staff_analytics_report(p_token text, p_filters jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_staff public.staff_accounts := private.require_staff(p_token, array['MANAGER']);
  v_from date;
  v_to date;
  v_category uuid;
  v_source text;
  v_method text;
  v_top jsonb;
  v_categories jsonb;
  v_hourly jsonb;
  v_heatmap jsonb;
  v_daily jsonb;
  v_monthly jsonb;
  v_collections numeric := 0;
  v_refunds numeric := 0;
  v_revenue numeric := 0;
  v_cash numeric := 0;
  v_card numeric := 0;
  v_orders jsonb;
  v_closings jsonb;
  v_waste_items jsonb;
  v_waste_qty int := 0;
  v_waste_cost numeric := 0;
  v_treat_qty int := 0;
  v_treat_cost numeric := 0;
  v_staff_qty int := 0;
  v_staff_cost numeric := 0;
begin
  v_from := coalesce(nullif(p_filters ->> 'from', '')::date, private.today_local());
  v_to := coalesce(nullif(p_filters ->> 'to', '')::date, v_from);

  if v_to < v_from then
    raise exception 'Bitiş tarihi başlangıçtan önce olamaz.';
  end if;

  if v_to - v_from > 730 then
    raise exception 'Rapor aralığı en fazla iki yıl olabilir.';
  end if;

  if nullif(p_filters ->> 'categoryId', '') is not null then
    v_category := (p_filters ->> 'categoryId')::uuid;
  end if;

  v_source := nullif(upper(coalesce(p_filters ->> 'source', '')), '');
  if v_source is not null and v_source not in ('ONLINE', 'CASHIER') then
    raise exception 'Geçersiz sipariş kaynağı filtresi.';
  end if;

  v_method := nullif(upper(coalesce(p_filters ->> 'paymentMethod', '')), '');
  if v_method is not null and v_method not in ('CASH', 'CARD') then
    raise exception 'Geçersiz ödeme yöntemi filtresi.';
  end if;

  -- En çok satılan ürünler
  select coalesce(jsonb_agg(jsonb_build_object(
    'name', s.product_name,
    'quantity', s.quantity,
    'revenue', s.revenue
  ) order by s.revenue desc, s.quantity desc), '[]'::jsonb)
  into v_top
  from (
    select i.product_name_snapshot as product_name,
           sum(i.quantity)::int as quantity,
           round(sum(i.line_total), 2) as revenue
    from public.order_items i
    join public.orders o on o.id = i.order_id
    where (o.created_at at time zone 'Asia/Nicosia')::date between v_from and v_to
      and o.order_status <> 'CANCELLED'
      and (v_source is null or o.source = v_source)
      and (v_category is null or exists (
        select 1 from public.products p3
        where p3.id = i.product_id and p3.category_id = v_category
      ))
    group by i.product_name_snapshot
    order by revenue desc, quantity desc
    limit 20
  ) s;

  -- Kategori dağılımı
  select coalesce(jsonb_agg(jsonb_build_object(
    'name', s.category_name,
    'quantity', s.quantity,
    'revenue', s.revenue
  ) order by s.revenue desc), '[]'::jsonb)
  into v_categories
  from (
    select i.category_name_snapshot as category_name,
           sum(i.quantity)::int as quantity,
           round(sum(i.line_total), 2) as revenue
    from public.order_items i
    join public.orders o on o.id = i.order_id
    where (o.created_at at time zone 'Asia/Nicosia')::date between v_from and v_to
      and o.order_status <> 'CANCELLED'
      and (v_source is null or o.source = v_source)
      and (v_category is null or exists (
        select 1 from public.products p3
        where p3.id = i.product_id and p3.category_id = v_category
      ))
    group by i.category_name_snapshot
    order by revenue desc
  ) s;

  -- Yoğun saatler
  select jsonb_agg(jsonb_build_object(
    'hour', h.hour,
    'orders', coalesce(x.order_count, 0),
    'revenue', coalesce(x.revenue, 0)
  ) order by h.hour)
  into v_hourly
  from generate_series(0, 23) as h(hour)
  left join (
    select extract(hour from (o.created_at at time zone 'Asia/Nicosia'))::int as hour,
           count(distinct o.id)::int as order_count,
           round(sum(i.line_total), 2) as revenue
    from public.orders o
    join public.order_items i on i.order_id = o.id
    where (o.created_at at time zone 'Asia/Nicosia')::date between v_from and v_to
      and o.order_status <> 'CANCELLED'
      and (v_source is null or o.source = v_source)
      and (v_category is null or exists (
        select 1 from public.products p3
        where p3.id = i.product_id and p3.category_id = v_category
      ))
    group by 1
  ) x on x.hour = h.hour;

  -- Teneffüs / Gün-Saat Yoğunluk Isı Haritası (Pazartesi..Cuma, 07..18)
  select coalesce(jsonb_agg(jsonb_build_object(
    'dayOfWeek', d.dow,
    'dayLabel', d.label,
    'hour', h.hour,
    'orders', coalesce(x.order_count, 0),
    'revenue', coalesce(x.revenue, 0)
  ) order by d.dow, h.hour), '[]'::jsonb)
  into v_heatmap
  from (
    values
      (1, 'Pzt'),
      (2, 'Sal'),
      (3, 'Çar'),
      (4, 'Per'),
      (5, 'Cum')
  ) as d(dow, label)
  cross join generate_series(7, 18) as h(hour)
  left join (
    select extract(isodow from (o.created_at at time zone 'Asia/Nicosia'))::int as dow,
           extract(hour from (o.created_at at time zone 'Asia/Nicosia'))::int as hour,
           count(distinct o.id)::int as order_count,
           round(sum(i.line_total), 2) as revenue
    from public.orders o
    join public.order_items i on i.order_id = o.id
    where (o.created_at at time zone 'Asia/Nicosia')::date between v_from and v_to
      and o.order_status <> 'CANCELLED'
      and (v_source is null or o.source = v_source)
      and (v_category is null or exists (
        select 1 from public.products p3
        where p3.id = i.product_id and p3.category_id = v_category
      ))
    group by 1, 2
  ) x on x.dow = d.dow and x.hour = h.hour;

  -- Günlük ciro
  select coalesce(jsonb_agg(jsonb_build_object(
    'date', s.d,
    'orders', s.order_count,
    'revenue', s.revenue
  ) order by s.d), '[]'::jsonb)
  into v_daily
  from (
    select (o.delivered_at at time zone 'Asia/Nicosia')::date as d,
           count(*)::int as order_count,
           round(sum(o.total_amount), 2) as revenue
    from public.orders o
    where o.order_status = 'DELIVERED'
      and o.delivered_at is not null
      and (o.delivered_at at time zone 'Asia/Nicosia')::date between v_from and v_to
      and (v_source is null or o.source = v_source)
    group by 1
    order by 1
  ) s;

  -- Aylık ciro
  select coalesce(jsonb_agg(jsonb_build_object(
    'month', s.m,
    'orders', s.order_count,
    'revenue', s.revenue
  ) order by s.m), '[]'::jsonb)
  into v_monthly
  from (
    select to_char(o.delivered_at at time zone 'Asia/Nicosia', 'YYYY-MM') as m,
           count(*)::int as order_count,
           round(sum(o.total_amount), 2) as revenue
    from public.orders o
    where o.order_status = 'DELIVERED'
      and o.delivered_at is not null
      and (o.delivered_at at time zone 'Asia/Nicosia')::date between v_from and v_to
      and (v_source is null or o.source = v_source)
    group by 1
    order by 1
  ) s;

  -- Tahsilat / iade özeti
  select
    coalesce(sum(case when p.payment_type = 'PAYMENT' then p.amount else -p.amount end), 0),
    coalesce(sum(case when p.payment_type = 'REFUND' then p.amount else 0 end), 0),
    coalesce(sum(case when p.payment_method = 'CASH' and p.payment_type = 'PAYMENT' then p.amount
                      when p.payment_method = 'CASH' and p.payment_type = 'REFUND' then -p.amount else 0 end), 0),
    coalesce(sum(case when p.payment_method = 'CARD' and p.payment_type = 'PAYMENT' then p.amount
                      when p.payment_method = 'CARD' and p.payment_type = 'REFUND' then -p.amount else 0 end), 0)
  into v_collections, v_refunds, v_cash, v_card
  from public.payments p
  join public.orders o on o.id = p.order_id
  where (p.created_at at time zone 'Asia/Nicosia')::date between v_from and v_to
    and (v_source is null or o.source = v_source)
    and (v_method is null or p.payment_method = v_method)
    and (v_category is null or exists (
      select 1 from public.order_items i2
      join public.products p2 on p2.id = i2.product_id
      where i2.order_id = o.id and p2.category_id = v_category
    ));

  select coalesce(sum(o.total_amount), 0)
  into v_revenue
  from public.orders o
  where o.order_status = 'DELIVERED'
    and o.delivered_at is not null
    and (o.delivered_at at time zone 'Asia/Nicosia')::date between v_from and v_to
    and (v_source is null or o.source = v_source)
    and (v_category is null or exists (
      select 1 from public.order_items i2
      join public.products p2 on p2.id = i2.product_id
      where i2.order_id = o.id and p2.category_id = v_category
    ));

  -- Zayi / İkram / Personel Tüketimi Maliyeti
  select
    coalesce(sum(case when sm.movement_type = 'WASTE' then abs(sm.delta) else 0 end), 0)::int,
    coalesce(round(sum(case when sm.movement_type = 'WASTE' then abs(sm.delta) * pr.price else 0 end), 2), 0),
    coalesce(sum(case when sm.movement_type = 'TREAT' then abs(sm.delta) else 0 end), 0)::int,
    coalesce(round(sum(case when sm.movement_type = 'TREAT' then abs(sm.delta) * pr.price else 0 end), 2), 0),
    coalesce(sum(case when sm.movement_type = 'STAFF_CONSUMPTION' then abs(sm.delta) else 0 end), 0)::int,
    coalesce(round(sum(case when sm.movement_type = 'STAFF_CONSUMPTION' then abs(sm.delta) * pr.price else 0 end), 2), 0)
  into v_waste_qty, v_waste_cost, v_treat_qty, v_treat_cost, v_staff_qty, v_staff_cost
  from public.stock_movements sm
  join public.products pr on pr.id = sm.product_id
  where (sm.created_at at time zone 'Asia/Nicosia')::date between v_from and v_to
    and sm.movement_type in ('WASTE', 'TREAT', 'STAFF_CONSUMPTION')
    and (v_category is null or pr.category_id = v_category);

  select coalesce(jsonb_agg(jsonb_build_object(
    'movementType', s.movement_type,
    'productId', s.product_id,
    'productName', s.product_name,
    'quantity', s.quantity,
    'unitPrice', s.unit_price,
    'estimatedCost', s.estimated_cost
  ) order by s.estimated_cost desc, s.quantity desc), '[]'::jsonb)
  into v_waste_items
  from (
    select sm.movement_type,
           pr.id as product_id,
           pr.name as product_name,
           sum(abs(sm.delta))::int as quantity,
           pr.price as unit_price,
           round(sum(abs(sm.delta) * pr.price), 2) as estimated_cost
    from public.stock_movements sm
    join public.products pr on pr.id = sm.product_id
    where (sm.created_at at time zone 'Asia/Nicosia')::date between v_from and v_to
      and sm.movement_type in ('WASTE', 'TREAT', 'STAFF_CONSUMPTION')
      and (v_category is null or pr.category_id = v_category)
    group by sm.movement_type, pr.id, pr.name, pr.price
  ) s;

  -- Sipariş listesi
  select coalesce(jsonb_agg(jsonb_build_object(
    'orderNumber', s.order_number,
    'createdAt', s.created_at,
    'deliveredAt', s.delivered_at,
    'source', s.source,
    'status', s.order_status,
    'paymentStatus', s.payment_status,
    'totalAmount', s.total_amount,
    'customerName', s.customer_name
  ) order by s.created_at desc), '[]'::jsonb)
  into v_orders
  from (
    select o.order_number, o.created_at, o.delivered_at, o.source, o.order_status,
           o.payment_status, o.total_amount, o.customer_name
    from public.orders o
    where (o.created_at at time zone 'Asia/Nicosia')::date between v_from and v_to
      and (v_source is null or o.source = v_source)
      and (v_category is null or exists (
        select 1 from public.order_items i2
        join public.products p2 on p2.id = i2.product_id
        where i2.order_id = o.id and p2.category_id = v_category
      ))
      and (v_method is null or exists (
        select 1 from public.payments p2
        where p2.order_id = o.id and p2.payment_method = v_method
      ))
    order by o.created_at desc
    limit 500
  ) s;

  -- Kasa kapanış listesi
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'businessDate', c.business_date,
    'expectedCash', c.expected_cash,
    'expectedCard', c.expected_card,
    'actualCash', c.actual_cash,
    'differenceAmount', c.difference_amount,
    'closedAt', c.closed_at,
    'closedByName', (select sa.display_name from public.staff_accounts sa where sa.id = c.closed_by_staff_id),
    'note', c.note,
    'deliveredOrders', (
      select count(*) from public.orders o
      where o.order_status = 'DELIVERED'
        and o.delivered_at is not null
        and (o.delivered_at at time zone 'Asia/Nicosia')::date = c.business_date
    ),
    'averagePrepMinutes', (
      select round(avg(extract(epoch from (o.delivered_at - o.created_at)) / 60)::numeric, 1)
      from public.orders o
      where o.order_status = 'DELIVERED'
        and o.delivered_at is not null
        and (o.delivered_at at time zone 'Asia/Nicosia')::date = c.business_date
    )
  ) order by c.business_date desc, c.closed_at desc), '[]'::jsonb)
  into v_closings
  from public.cash_closings c
  where c.business_date between v_from and v_to;

  return jsonb_build_object(
    'topProducts', v_top,
    'categoryDistribution', v_categories,
    'hourly', coalesce(v_hourly, '[]'::jsonb),
    'breakHeatmap', coalesce(v_heatmap, '[]'::jsonb),
    'dailyRevenue', v_daily,
    'monthlyRevenue', v_monthly,
    'wasteTreatSummary', jsonb_build_object(
      'wasteQuantity', v_waste_qty,
      'wasteCost', v_waste_cost,
      'treatQuantity', v_treat_qty,
      'treatCost', v_treat_cost,
      'staffQuantity', v_staff_qty,
      'staffCost', v_staff_cost,
      'totalCost', round(v_waste_cost + v_treat_cost + v_staff_cost, 2),
      'items', coalesce(v_waste_items, '[]'::jsonb)
    ),
    'paymentSummary', jsonb_build_object(
      'collections', v_collections,
      'revenue', v_revenue,
      'refunds', v_refunds,
      'cash', v_cash,
      'card', v_card
    ),
    'orders', v_orders,
    'cashClosings', v_closings
  );
end;
$$;
