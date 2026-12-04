-- =====================================================================
-- CANTINOS — SQL KABUL SENARYOLARI
-- Supabase SQL Editor'de veya psql ile çalıştırın.
-- Tüm işlemler tek transaction içindedir ve sonunda ROLLBACK yapar;
-- kalıcı veri bırakmaz. Demo seed gerekmez.
-- =====================================================================

set search_path = public, extensions;

begin;

do $$
declare
  v_cat uuid;
  v_p1 uuid;
  v_p2 uuid;
  v_manager text;
  v_kitchen text;
  v_cashier text;
  v_menu jsonb;
  v_order jsonb;
  v_order_id uuid;
  v_order_no bigint;
  v_total numeric;
  v_track jsonb;
  v_list jsonb;
  v_text text;
  v_before numeric;
  v_after numeric;
  v_pay jsonb;
  v_cash jsonb;
  v_summary jsonb;
  v_close jsonb;
  v_row record;
begin
  ------------------------------------------------------------------
  -- 1) Personel hesapları ve giriş
  ------------------------------------------------------------------
  insert into public.staff_accounts (email, display_name, role, password_hash) values
    ('acc-manager@test.local', 'Test Yönetici', 'MANAGER', crypt('Test123!', gen_salt('bf', 6))),
    ('acc-kitchen@test.local', 'Test Mutfak', 'KITCHEN', crypt('Test123!', gen_salt('bf', 6))),
    ('acc-cashier@test.local', 'Test Kasa', 'CASHIER', crypt('Test123!', gen_salt('bf', 6)));

  v_manager := (public.staff_login('acc-manager@test.local', 'Test123!')) ->> 'token';
  v_kitchen := (public.staff_login('acc-kitchen@test.local', 'Test123!')) ->> 'token';
  v_cashier := (public.staff_login('acc-cashier@test.local', 'Test123!')) ->> 'token';

  if v_manager is null or v_kitchen is null or v_cashier is null then
    raise exception 'KABUL BAŞARISIZ: personel girişi token üretmedi.';
  end if;

  begin
    perform public.staff_login('acc-manager@test.local', 'yanlis-parola');
    raise exception 'KABUL BAŞARISIZ: yanlış parola kabul edildi.';
  exception
    when others then
      if sqlerrm like 'KABUL BAŞARISIZ%' then
        raise;
      end if;
  end;

  ------------------------------------------------------------------
  -- 2) Katalog ve ürün kapatma
  ------------------------------------------------------------------
  perform public.staff_manage_category(v_manager, 'CREATE',
    jsonb_build_object('name', 'Kabul Kategorisi', 'sortOrder', 900));
  select id into v_cat from public.categories where name = 'Kabul Kategorisi';

  perform public.staff_save_product(v_manager, jsonb_build_object(
    'categoryId', v_cat, 'name', 'Kabul Tost', 'description', 'Test ürünü',
    'price', 40, 'sortOrder', 10));
  perform public.staff_save_product(v_manager, jsonb_build_object(
    'categoryId', v_cat, 'name', 'Kabul Ayran', 'price', 15, 'sortOrder', 20));

  select id into v_p1 from public.products where name = 'Kabul Tost';
  select id into v_p2 from public.products where name = 'Kabul Ayran';

  perform public.staff_toggle_online_ordering(v_manager, true);

  v_menu := public.get_public_menu();
  if not exists (
    select 1 from jsonb_array_elements(v_menu -> 'categories') c,
                  jsonb_array_elements(c -> 'products') p
     where p ->> 'id' = v_p1::text
  ) then
    raise exception 'KABUL BAŞARISIZ: ürün müşteri menüsünde görünmüyor.';
  end if;

  ------------------------------------------------------------------
  -- 3) Online sipariş, takip güvenliği ve toplam hesabı
  ------------------------------------------------------------------
  v_order := public.create_online_order(
    'Kabul Müşteri', '05550000000', jsonb_build_object('type', 'NOW'), 'Az kaşar',
    jsonb_build_array(
      jsonb_build_object('productId', v_p1, 'quantity', 2, 'lineNote', 'İyi kızarsın'),
      jsonb_build_object('productId', v_p2, 'quantity', 1)
    )
  );

  v_order_id := (v_order ->> 'orderId')::uuid;
  v_order_no := (v_order ->> 'orderNumber')::bigint;
  v_total := (v_order ->> 'totalAmount')::numeric;

  if v_order_no < 1001 then
    raise exception 'KABUL BAŞARISIZ: sipariş numarası 1001 altında (%).', v_order_no;
  end if;

  if v_total <> 95 then
    raise exception 'KABUL BAŞARISIZ: sunucu toplamı yanlış (%).', v_total;
  end if;

  v_track := public.track_order(v_order_no, repeat('a', 48));
  if v_track is not null then
    raise exception 'KABUL BAŞARISIZ: yanlış takip anahtarı veri döndürdü.';
  end if;

  v_track := public.track_order(v_order_no, v_order ->> 'trackingToken');
  if v_track is null or (v_track ->> 'expired')::boolean then
    raise exception 'KABUL BAŞARISIZ: doğru takip anahtarı siparişi açmadı.';
  end if;

  if (v_track::text) like '%customerName%' or (v_track::text) like '%customerPhone%' then
    raise exception 'KABUL BAŞARISIZ: takip ekranı müşteri bilgisi içeriyor.';
  end if;

  ------------------------------------------------------------------
  -- 4) Mutfak görünürlüğü ve yetki sınırı
  ------------------------------------------------------------------
  v_list := public.staff_orders(v_kitchen);
  v_text := v_list::text;

  if v_text not like '%' || v_order_no::text || '%' then
    raise exception 'KABUL BAŞARISIZ: mutfak siparişi görmüyor.';
  end if;

  if v_text like '%customerName%' or v_text like '%customerPhone%'
     or v_text like '%unitPrice%' or v_text like '%paymentStatus%' then
    raise exception 'KABUL BAŞARISIZ: mutfak müşteri/fiyat/ödeme bilgisi görüyor.';
  end if;

  begin
    perform public.staff_cancel_order(v_kitchen, v_order_id, 'Mutfak denemesi');
    raise exception 'KABUL BAŞARISIZ: mutfak siparişi iptal edebildi.';
  exception
    when others then
      if sqlerrm like 'KABUL BAŞARISIZ%' then
        raise;
      end if;
  end;

  ------------------------------------------------------------------
  -- 5) Ödeme olmadan teslim engeli, ödeme ve teslim
  ------------------------------------------------------------------
  perform public.staff_set_order_status(v_kitchen, v_order_id, 'PREPARING');
  perform public.staff_set_order_status(v_kitchen, v_order_id, 'READY');

  begin
    perform public.staff_set_order_status(v_cashier, v_order_id, 'DELIVERED');
    raise exception 'KABUL BAŞARISIZ: ödemesiz online sipariş teslim edildi.';
  exception
    when others then
      if sqlerrm like 'KABUL BAŞARISIZ%' then
        raise;
      end if;
  end;

  v_pay := public.staff_take_payment(v_cashier, v_order_id, 'CASH', v_total + 5, null);
  if (v_pay ->> 'changeAmount')::numeric <> 5 then
    raise exception 'KABUL BAŞARISIZ: nakit para üstü yanlış.';
  end if;

  perform public.staff_set_order_status(v_cashier, v_order_id, 'DELIVERED');

  v_list := public.staff_orders(v_cashier);
  if (v_list::text) like '%' || v_order_no::text || '%' then
    raise exception 'KABUL BAŞARISIZ: kasa teslim edilmiş siparişi görüyor.';
  end if;

  v_list := public.staff_orders(v_manager, 'ALL');
  if (v_list::text) not like '%' || v_order_no::text || '%' then
    raise exception 'KABUL BAŞARISIZ: yönetici sipariş geçmişini göremiyor.';
  end if;

  ------------------------------------------------------------------
  -- 6) Ürün fiyatı değişse de sipariş satırı değişmez
  ------------------------------------------------------------------
  select unit_price_snapshot into v_before
    from public.order_items where order_id = v_order_id limit 1;

  perform public.staff_save_product(v_manager, jsonb_build_object(
    'id', v_p1, 'categoryId', v_cat, 'name', 'Kabul Tost',
    'description', 'Test ürünü', 'price', 55, 'sortOrder', 10));

  select unit_price_snapshot into v_after
    from public.order_items where order_id = v_order_id limit 1;

  if v_before <> v_after then
    raise exception 'KABUL BAŞARISIZ: ürün fiyatı değişince eski sipariş satırı değişti.';
  end if;

  ------------------------------------------------------------------
  -- 7) Kasadan sipariş, iptal ve iade akışı
  ------------------------------------------------------------------
  v_cash := public.staff_create_cashier_order(
    v_cashier, jsonb_build_array(jsonb_build_object('productId', v_p2, 'quantity', 2)),
    'CASH', 100, 'Kasa Müşteri', null);

  if (v_cash ->> 'changeAmount')::numeric <> 70 then
    raise exception 'KABUL BAŞARISIZ: kasa siparişi para üstü yanlış (%).', v_cash ->> 'changeAmount';
  end if;

  select id into v_order_id from public.orders where order_number = (v_cash ->> 'orderNumber')::bigint;

  select * into v_row from public.orders where id = v_order_id;
  if v_row.payment_status <> 'PAID' or v_row.order_status <> 'NEW' then
    raise exception 'KABUL BAŞARISIZ: kasa siparişi PAID/NEW oluşmadı.';
  end if;

  perform public.staff_cancel_order(v_manager, v_order_id, 'Müşteri vazgeçti');
  select * into v_row from public.orders where id = v_order_id;
  if v_row.order_status <> 'CANCELLED' or v_row.payment_status <> 'REFUND_PENDING' then
    raise exception 'KABUL BAŞARISIZ: ödenmiş iptal iade beklenmiyor.';
  end if;

  perform public.staff_refund_order(
    v_manager, v_order_id, 'CASH', (v_cash ->> 'totalAmount')::numeric, 'İade tamamlandı');
  select * into v_row from public.orders where id = v_order_id;
  if v_row.payment_status <> 'REFUNDED' then
    raise exception 'KABUL BAŞARISIZ: tam iade sonrası REFUNDED olmadı.';
  end if;

  ------------------------------------------------------------------
  -- 8) Ürün geçici kapatma ve müşteriye görünürlük
  ------------------------------------------------------------------
  perform public.staff_set_product_availability(v_manager, v_p2, 'CLOSED', 'Fırın arızalı', false);
  if not exists (
    select 1
      from jsonb_array_elements(public.get_public_menu() -> 'categories') c,
           jsonb_array_elements(c -> 'products') p
     where p ->> 'id' = v_p2::text
       and p ->> 'availabilityStatus' = 'CLOSED'
       and p ->> 'availabilityNote' is null
  ) then
    raise exception 'KABUL BAŞARISIZ: gizli kapatma nedeni müşteriye sızdı veya ürün kapanmadı.';
  end if;

  perform public.staff_set_product_availability(v_manager, v_p2, 'ACTIVE', null, true);

  ------------------------------------------------------------------
  -- 9) Günlük özet ve kasa kapanışı
  ------------------------------------------------------------------
  v_summary := public.staff_daily_summary(v_manager, current_date);

  v_close := public.staff_close_cash_day(v_manager, current_date, 0, 'Kabul testi');

  if (v_close ->> 'differenceAmount')::numeric <> -(v_close ->> 'expectedCash')::numeric then
    raise exception 'KABUL BAŞARISIZ: kasa farkı yanlış (%).', v_close ->> 'differenceAmount';
  end if;

  v_close := public.staff_close_cash_day(
    v_manager, current_date, (v_close ->> 'expectedCash')::numeric + 10, 'Kabul düzeltmesi');

  if (v_close ->> 'differenceAmount')::numeric <> 10 then
    raise exception 'KABUL BAŞARISIZ: düzeltme kapanışı farkı yanlış (%).', v_close ->> 'differenceAmount';
  end if;

  begin
    update public.cash_closings set note = 'değiştirildi' where id = (v_close ->> 'id')::uuid;
    raise exception 'KABUL BAŞARISIZ: kasa kapanışı değiştirilebildi.';
  exception
    when others then
      if sqlerrm like 'KABUL BAŞARISIZ%' then
        raise;
      end if;
  end;

  ------------------------------------------------------------------
  -- 10) Takip bağlantısının süresi
  ------------------------------------------------------------------
  update public.orders set tracking_expires_at = now() - interval '1 minute'
   where order_number = v_order_no;

  v_track := public.track_order(v_order_no, v_order ->> 'trackingToken');
  if v_track is null or not (v_track ->> 'expired')::boolean then
    raise exception 'KABUL BAŞARISIZ: süresi dolan takip bağlantısı kapanmadı.';
  end if;

  ------------------------------------------------------------------
  -- 11) Stok takibi, uyarı limiti, otomatik tükenme ve iade kuralları
  ------------------------------------------------------------------
  declare
    v_p_stock uuid;
    v_stk_order jsonb;
    v_stk_order_id uuid;
  begin
    v_p_stock := (public.staff_save_product(
      v_manager,
      jsonb_build_object(
        'categoryId', v_cat,
        'name', 'Kabul Stoklu Ürün',
        'price', 20,
        'trackStock', true,
        'stockQuantity', 2,
        'lowStockThreshold', 2,
        'stockRestockRule', 'IF_NOT_PREPARING'
      )
    ) ->> 'id')::uuid;

    -- Yetersiz stok reddedilmeli
    begin
      perform public.staff_create_cashier_order(
        v_cashier, jsonb_build_array(jsonb_build_object('productId', v_p_stock, 'quantity', 3)),
        'CARD', null, null, null);
      raise exception 'KABUL BAŞARISIZ: stok üstü satış engellenmedi.';
    exception
      when others then
        if sqlerrm like 'KABUL BAŞARISIZ%' then raise; end if;
    end;

    -- Son 2 adedi sat -> otomatik CLOSED/Tükendi olmalı
    v_stk_order := public.staff_create_cashier_order(
      v_cashier, jsonb_build_array(jsonb_build_object('productId', v_p_stock, 'quantity', 2)),
      'CARD', null, null, null);
    v_stk_order_id := (v_stk_order ->> 'orderId')::uuid;

    if not exists (
      select 1 from public.products
       where id = v_p_stock
         and stock_quantity = 0
         and availability_status = 'CLOSED'
         and auto_closed_by_stock = true
    ) then
      raise exception 'KABUL BAŞARISIZ: stok 0 olunca ürün otomatik Tükendi olmadı.';
    end if;

    -- NEW aşamasında iptal -> IF_NOT_PREPARING kuralıyla stoğa geri eklenmeli ve otomatik ACTIVE açılmalı
    perform public.staff_cancel_order(v_manager, v_stk_order_id, 'Stok iade testi');
    if not exists (
      select 1 from public.products
       where id = v_p_stock
         and stock_quantity = 2
         and availability_status = 'ACTIVE'
         and auto_closed_by_stock = false
    ) then
      raise exception 'KABUL BAŞARISIZ: iptal sonrası stok geri eklenip ürün otomatik açılmadı.';
    end if;

    -- Kasiyer stok hareketi girebilmeli
    perform public.staff_adjust_stock(v_cashier, v_p_stock, 'RESTOCK', 5, 'Teslimat');
    if (select stock_quantity from public.products where id = v_p_stock) <> 7 then
      raise exception 'KABUL BAŞARISIZ: kasiyer stok teslimatı eklemedi.';
    end if;
  end;

  ------------------------------------------------------------------
  -- 12) Aşama 1: kategori ikonu ve kasiyer aktif sipariş görünürlüğü
  ------------------------------------------------------------------
  update public.categories set icon = '🥪' where id = v_cat;
  if not exists (
    select 1
      from jsonb_array_elements(public.staff_categories_admin(v_manager)) c
     where c ->> 'id' = v_cat::text
       and c ->> 'icon' = '🥪'
  ) then
    raise exception 'KABUL BAŞARISIZ: staff_categories_admin icon alanını döndürmedi.';
  end if;

  if not exists (
    select 1
      from jsonb_array_elements(public.staff_orders(v_cashier, 'ACTIVE', null)) o
     where o ->> 'status' in ('NEW', 'PREPARING', 'READY')
  ) then
    raise exception 'KABUL BAŞARISIZ: kasiyer aktif siparişleri göremedi.';
  end if;

  ------------------------------------------------------------------
  -- 13) Aşama 2: requires_prep=false otomatik READY, 30 sn müşteri iptali,
  --     no-show kapatma ve DELIVERED_TODAY salt-okunur liste
  ------------------------------------------------------------------
  declare
    v_p_noprep uuid;
    v_noprep_order jsonb;
    v_noprep_id uuid;
    v_cancel_order jsonb;
    v_cancel_no bigint;
  begin
    v_p_noprep := (public.staff_save_product(
      v_manager,
      jsonb_build_object(
        'categoryId', v_cat,
        'name', 'Kabul Hazır İçecek',
        'price', 15,
        'requiresPrep', false,
        'trackStock', true,
        'stockQuantity', 5,
        'lowStockThreshold', 2,
        'stockRestockRule', 'ALWAYS'
      )
    ) ->> 'id')::uuid;

    v_noprep_order := public.staff_create_cashier_order(
      v_cashier,
      jsonb_build_array(jsonb_build_object('productId', v_p_noprep, 'quantity', 1)),
      'CASH', 15, null, null
    );
    v_noprep_id := (v_noprep_order ->> 'orderId')::uuid;

    if (select order_status from public.orders where id = v_noprep_id) <> 'READY' then
      raise exception 'KABUL BAŞARISIZ: requires_prep=false kasa siparişi direkt READY olmadı.';
    end if;

    perform public.staff_set_order_status(v_cashier, v_noprep_id, 'DELIVERED');
    if not exists (
      select 1
        from jsonb_array_elements(public.staff_orders(v_cashier, 'DELIVERED_TODAY', null)) o
       where (o ->> 'id')::uuid = v_noprep_id
    ) then
      raise exception 'KABUL BAŞARISIZ: kasiyer DELIVERED_TODAY listesinde teslim edilmiş siparişi göremedi.';
    end if;

    -- No-show testi: online READY siparişi teslim alınmadı kapatılmalı ve ücret varsa REFUND_PENDING olmalı
    v_noprep_order := public.create_online_order(
      'No Show Öğrenci', '0555 222 1100', jsonb_build_object('type', 'NOW'), null,
      jsonb_build_array(jsonb_build_object('productId', v_p_noprep, 'quantity', 1))
    );
    v_noprep_id := (v_noprep_order ->> 'orderId')::uuid;
    perform public.staff_mark_no_show(v_cashier, v_noprep_id, array[v_p_noprep]);
    if (select order_status from public.orders where id = v_noprep_id) <> 'CANCELLED' then
      raise exception 'KABUL BAŞARISIZ: staff_mark_no_show siparişi CANCELLED yapmadı.';
    end if;

    -- 30 sn müşteri iptali
    v_cancel_order := public.create_online_order(
      'Hızlı İptal', '0555 111 9988', jsonb_build_object('type', 'NOW'), null,
      jsonb_build_array(jsonb_build_object('productId', v_p1, 'quantity', 1))
    );
    v_cancel_no := (v_cancel_order ->> 'orderNumber')::bigint;
    perform public.public_cancel_order(v_cancel_no, v_cancel_order ->> 'trackingToken');
    if (select order_status from public.orders where order_number = v_cancel_no) <> 'CANCELLED' then
      raise exception 'KABUL BAŞARISIZ: public_cancel_order NEW siparişi iptal etmedi.';
    end if;
  end;

  ------------------------------------------------------------------
  -- 14) Aşama 3: tahmini hazırlık süresi, sıra konumu, ısı haritası
  --     ve zayi/ikram maliyet raporu
  ------------------------------------------------------------------
  declare
    v_eta_menu jsonb;
    v_eta_order jsonb;
    v_eta_track jsonb;
    v_stage3_rep jsonb;
  begin
    v_eta_menu := public.get_public_menu();
    if (v_eta_menu ->> 'estimatedWaitMinMinutes')::int < 2 then
      raise exception 'KABUL BAŞARISIZ: get_public_menu tahmini bekleme süresi döndürmedi.';
    end if;

    v_eta_order := public.create_online_order(
      'ETA Öğrenci', '0555 666 7788', jsonb_build_object('type', 'NOW'), null,
      jsonb_build_array(jsonb_build_object('productId', v_p1, 'quantity', 1))
    );
    v_eta_track := public.track_order((v_eta_order ->> 'orderNumber')::bigint, v_eta_order ->> 'trackingToken');
    if (v_eta_track #>> '{order,queuePosition}')::int < 1
       or (v_eta_track #>> '{order,estimatedReadyStartAt}') is null then
      raise exception 'KABUL BAŞARISIZ: track_order sıra konumu veya tahmini hazır zamanı döndürmedi.';
    end if;

    v_stage3_rep := public.staff_analytics_report(
      v_manager,
      jsonb_build_object('from', private.today_local(), 'to', private.today_local())
    );
    if jsonb_array_length(v_stage3_rep -> 'breakHeatmap') = 0
       or (v_stage3_rep -> 'wasteTreatSummary') is null then
      raise exception 'KABUL BAŞARISIZ: staff_analytics_report ısı haritası veya zayi özetini döndürmedi.';
    end if;
  end;

  raise notice 'TÜM SQL KABUL SENARYOLARI GEÇTİ.';
end $$;

rollback;
