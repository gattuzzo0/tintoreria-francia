-- Reporte de ventas en una sola llamada. Postgres suma el rango y devuelve el JSON.
-- Rollback: drop function if exists tintoreria_francia.sales_report(text, date, date);

begin;

create or replace function tintoreria_francia.sales_report(
  p_branch text,
  p_start date,
  p_end date
) returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
with bounds as (
  select
    ((p_start - ((p_end - p_start) + 1))::timestamp at time zone 'America/Mexico_City') as prev_from,
    (p_start::timestamp at time zone 'America/Mexico_City') as start_from,
    ((p_end + 1)::timestamp at time zone 'America/Mexico_City') as end_excl
),
voided as (
  select r.folio
  from tintoreria_francia.refunds r
  where r.branch = p_branch
    and r.original_payment = 'efectivo'
    and r.recharged_at is null
),
scoped as (
  select
    o.folio,
    o.customer_id,
    o.express,
    o.delivery_date,
    o.payment_method,
    o.total_cents,
    o.created_at,
    (o.created_at at time zone 'America/Mexico_City') as local_ts
  from tintoreria_francia.orders o
  cross join bounds b
  where o.branch = p_branch
    and o.created_at >= b.prev_from
    and o.created_at < b.end_excl
    and not exists (select 1 from voided v where v.folio = o.folio)
),
current_orders as (
  select s.*
  from scoped s
  where s.local_ts::date >= p_start
),
previous_orders as (
  select s.*
  from scoped s
  where s.local_ts::date < p_start
),
current_lines as (
  select l.order_folio, l.service_id, l.name, l.qty, l.unit_price_cents, coalesce(l.press_only, false) as press_only
  from tintoreria_francia.order_lines l
  join current_orders c on c.folio = l.order_folio
),
previous_lines as (
  select l.order_folio, l.qty
  from tintoreria_francia.order_lines l
  join previous_orders p on p.folio = l.order_folio
),
open_orders as (
  select o.folio, o.customer_id, o.payment_method, o.status, o.total_cents, o.status_updated_at
  from tintoreria_francia.orders o
  where o.branch = p_branch
    and o.status <> 'entregado'
),
open_pieces as (
  select l.order_folio, coalesce(sum(l.qty), 0)::int as pieces
  from tintoreria_francia.order_lines l
  join open_orders o on o.folio = l.order_folio
  group by l.order_folio
),
ready as (
  select
    o.*,
    coalesce(p.pieces, 0) as pieces,
    floor(extract(epoch from (now() - o.status_updated_at)) / 86400)::int as age_days
  from open_orders o
  left join open_pieces p on p.order_folio = o.folio
  where o.status = 'listo'
),
first_event as (
  select e.order_folio, e.status, min(e.changed_at) as changed_at
  from tintoreria_francia.order_status_events e
  join current_orders c on c.folio = e.order_folio
  group by e.order_folio, e.status
),
cycle_rows as (
  select
    c.folio,
    extract(epoch from (ready.changed_at - c.created_at)) / 3600.0 as ready_hours,
    (ready.changed_at at time zone 'America/Mexico_City')::date <= c.delivery_date as on_time,
    case
      when delivered.changed_at is not null and delivered.changed_at >= ready.changed_at
      then extract(epoch from (delivered.changed_at - ready.changed_at)) / 3600.0
    end as pickup_hours
  from current_orders c
  join first_event ready on ready.order_folio = c.folio and ready.status = 'listo'
  left join first_event delivered on delivered.order_folio = c.folio and delivered.status = 'entregado'
),
period_customers as (
  select customer_id, count(*)::int as orders, sum(total_cents)::int as sales_cents
  from current_orders
  group by customer_id
),
returning_customers as (
  select pc.customer_id
  from period_customers pc
  cross join bounds b
  where exists (
    select 1
    from tintoreria_francia.orders o
    where o.branch = p_branch
      and o.customer_id = pc.customer_id
      and o.created_at < b.start_from
  )
)
select jsonb_build_object(
  'branch', p_branch,
  'start', p_start::text,
  'end', p_end::text,
  'summary', (
    select jsonb_build_object(
      'salesCents', coalesce(sum(c.total_cents), 0),
      'orders', count(*)::int,
      'avgTicketCents', case when count(*) = 0 then 0 else round(sum(c.total_cents)::numeric / count(*))::int end,
      'pieces', coalesce((select sum(qty) from current_lines), 0),
      'expressPct', case when count(*) = 0 then 0 else round(100.0 * count(*) filter (where c.express) / count(*), 1) end
    )
    from current_orders c
  ),
  'previous', (
    select jsonb_build_object(
      'salesCents', coalesce(sum(p.total_cents), 0),
      'orders', count(*)::int,
      'avgTicketCents', case when count(*) = 0 then 0 else round(sum(p.total_cents)::numeric / count(*))::int end,
      'pieces', coalesce((select sum(qty) from previous_lines), 0),
      'expressPct', case when count(*) = 0 then 0 else round(100.0 * count(*) filter (where p.express) / count(*), 1) end
    )
    from previous_orders p
  ),
  'daily', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'date', d.day::date::text,
      'salesCents', coalesce(x.sales_cents, 0),
      'orders', coalesce(x.orders, 0)
    ) order by d.day), '[]'::jsonb)
    from generate_series(p_start, p_end, interval '1 day') as d(day)
    left join (
      select local_ts::date as day, sum(total_cents)::int as sales_cents, count(*)::int as orders
      from current_orders
      group by 1
    ) x on x.day = d.day::date
  ),
  'pending', jsonb_build_object(
    'receivableCents', coalesce((select sum(total_cents) from open_orders where payment_method = 'pendiente'), 0),
    'receivableOrders', (select count(*)::int from open_orders where payment_method = 'pendiente'),
    'readyOrders', (select count(*)::int from ready),
    'readyPieces', coalesce((select sum(pieces) from ready), 0),
    'aging', (
      select jsonb_agg(jsonb_build_object(
        'label', b.label,
        'orders', (select count(*)::int from ready r where r.age_days >= b.lo and (b.hi is null or r.age_days <= b.hi)),
        'pieces', coalesce((select sum(r.pieces) from ready r where r.age_days >= b.lo and (b.hi is null or r.age_days <= b.hi)), 0)
      ) order by b.lo)
      from (values
        (0, 7, '0–7 días'),
        (8, 15, '8–15 días'),
        (16, 30, '16–30 días'),
        (31, null::int, 'Más de 30 días')
      ) as b(lo, hi, label)
    ),
    'oldestReady', coalesce((
      select jsonb_agg(jsonb_build_object(
        'folio', r.folio,
        'customerName', coalesce(cu.name, '—'),
        'days', r.age_days,
        'totalCents', r.total_cents,
        'payment', r.payment_method
      ) order by r.status_updated_at, r.folio)
      from (
        select * from ready order by status_updated_at, folio limit 10
      ) r
      left join tintoreria_francia.customers cu on cu.id = r.customer_id
    ), '[]'::jsonb)
  ),
  'services', coalesce((
    select jsonb_agg(jsonb_build_object(
      'serviceId', s.service_id,
      'name', s.name,
      'category', s.category,
      'qty', s.qty,
      'revenueCents', s.revenue_cents,
      'pressOnly', s.press_only
    ) order by s.revenue_cents desc, s.service_id, s.press_only)
    from (
      select
        l.service_id,
        l.press_only,
        max(case when l.press_only then l.name || ' · Solo planchado' else l.name end) as name,
        coalesce(max(sv.category), 'Otros') as category,
        sum(l.qty)::int as qty,
        sum(l.unit_price_cents * l.qty)::int as revenue_cents
      from current_lines l
      left join tintoreria_francia.services sv on sv.id = l.service_id
      group by l.service_id, l.press_only
    ) s
  ), '[]'::jsonb),
  'categories', coalesce((
    select jsonb_agg(jsonb_build_object(
      'category', c.category,
      'qty', c.qty,
      'revenueCents', c.revenue_cents
    ) order by c.revenue_cents desc, c.category)
    from (
      select
        coalesce(sv.category, 'Otros') as category,
        sum(l.qty)::int as qty,
        sum(l.unit_price_cents * l.qty)::int as revenue_cents
      from current_lines l
      left join tintoreria_francia.services sv on sv.id = l.service_id
      group by 1
    ) c
  ), '[]'::jsonb),
  'payments', (
    select jsonb_agg(jsonb_build_object(
      'method', m.method,
      'orders', coalesce(p.orders, 0),
      'salesCents', coalesce(p.sales_cents, 0)
    ) order by m.ord)
    from (values
      (1, 'tarjeta'),
      (2, 'efectivo'),
      (3, 'transferencia'),
      (4, 'pendiente')
    ) as m(ord, method)
    left join (
      select payment_method, count(*)::int as orders, sum(total_cents)::int as sales_cents
      from current_orders
      group by payment_method
    ) p on p.payment_method = m.method
  ),
  'customers', jsonb_build_object(
    'newCount', (select count(*)::int from period_customers pc where not exists (
      select 1 from returning_customers r where r.customer_id = pc.customer_id
    )),
    'returningCount', (select count(*)::int from returning_customers),
    'top', coalesce((
      select jsonb_agg(jsonb_build_object(
        'customerId', t.customer_id,
        'name', coalesce(cu.name, '—'),
        'orders', t.orders,
        'salesCents', t.sales_cents
      ) order by t.sales_cents desc, t.customer_id)
      from (
        select * from period_customers order by sales_cents desc, customer_id limit 10
      ) t
      left join tintoreria_francia.customers cu on cu.id = t.customer_id
    ), '[]'::jsonb)
  ),
  'peak', coalesce((
    select jsonb_agg(jsonb_build_object(
      'weekday', p.weekday,
      'hour', p.hour,
      'orders', p.orders
    ) order by p.weekday, p.hour)
    from (
      select
        ((extract(dow from local_ts)::int + 6) % 7) as weekday,
        extract(hour from local_ts)::int as hour,
        count(*)::int as orders
      from current_orders
      group by 1, 2
    ) p
  ), '[]'::jsonb),
  'cycle', (
    select jsonb_build_object(
      'available', true,
      'measured', count(*)::int,
      'readyHoursAvg', case when count(*) = 0 then null else round(avg(ready_hours)::numeric, 1) end,
      'pickupHoursAvg', case when count(pickup_hours) = 0 then null else round(avg(pickup_hours)::numeric, 1) end,
      'onTimePct', case when count(*) = 0 then null else round(100.0 * count(*) filter (where on_time) / count(*), 1) end
    )
    from cycle_rows
  )
);
$$;

revoke all on function tintoreria_francia.sales_report(text, date, date) from public, anon, authenticated;
grant execute on function tintoreria_francia.sales_report(text, date, date) to service_role;

commit;
