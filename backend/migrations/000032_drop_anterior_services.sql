-- Quita el catálogo viejo marcado "Anterior · ".
-- Si alguna orden todavía lo cita, la línea pasa al servicio nuevo equivalente.
-- El precio cobrado en la orden no cambia.
-- Rollback: no automático. Esas filas ya no forman parte del catálogo vigente.

begin;

do $mig$
declare
  leftover int;
  unmatched text;
  r record;
  dest_id bigint;
  dest_qty int;
begin
  create temp table anterior_map (
    old_name text primary key,
    new_name text not null
  ) on commit drop;

  insert into anterior_map (old_name, new_name) values
    ('Camisa', 'Camisa de caballero manga larga/corta'),
    ('Blusa', 'Blusa'),
    ('Pantalón', 'Pantalón de traje/pantalón'),
    ('Falda', 'Falda'),
    ('Suéter', 'Suéter/cardigan'),
    ('Abrigo', 'Abrigo'),
    ('Lavado por kilo', 'Lavado por kilogramo'),
    ('Traje 2 piezas', 'Traje de dos piezas'),
    ('Traje 3 piezas', 'Traje de tres piezas'),
    ('Saco', 'Saco de caballero'),
    ('Corbata', 'Corbata'),
    ('Edredón matrimonial', 'Edredón'),
    ('Edredón king', 'Edredón'),
    ('Mantel', 'Mantel decorativo por metro'),
    ('Vestido de noche', 'Vestido de noche');

  select string_agg(s.name, ', ' order by s.name)
    into unmatched
  from tintoreria_francia.services s
  left join anterior_map m
    on m.old_name = regexp_replace(s.name, '^Anterior · ', '')
  where s.name like 'Anterior · %'
    and m.old_name is null;

  if unmatched is not null then
    raise exception 'Servicios Anterior sin equivalente nuevo: %', unmatched;
  end if;

  for r in
    select
      l.id,
      l.order_folio,
      l.qty,
      l.color,
      l.fill,
      l.length,
      l.pattern,
      l.press_only,
      neu.id as new_id,
      neu.name as new_name
    from tintoreria_francia.order_lines l
    join tintoreria_francia.services old on old.id = l.service_id
    join anterior_map m on m.old_name = regexp_replace(old.name, '^Anterior · ', '')
    join tintoreria_francia.services neu on neu.name = m.new_name and neu.active
    where old.name like 'Anterior · %'
    order by l.id
  loop
    select d.id, d.qty
      into dest_id, dest_qty
    from tintoreria_francia.order_lines d
    where d.order_folio = r.order_folio
      and d.service_id = r.new_id
      and d.color = r.color
      and d.fill = r.fill
      and d.length = r.length
      and d.pattern = r.pattern
      and d.press_only = r.press_only
      and d.id <> r.id
    limit 1;

    if dest_id is not null then
      if dest_qty + r.qty > 999 then
        raise exception 'La orden % supera 999 piezas al juntar %', r.order_folio, r.new_name;
      end if;
      update tintoreria_francia.order_lines
      set qty = dest_qty + r.qty
      where id = dest_id;
      delete from tintoreria_francia.order_lines where id = r.id;
    else
      update tintoreria_francia.order_lines
      set service_id = r.new_id,
          name = r.new_name
      where id = r.id;
    end if;
  end loop;

  delete from tintoreria_francia.services s
  where s.name like 'Anterior · %'
    and not exists (
      select 1 from tintoreria_francia.order_lines l where l.service_id = s.id
    );

  select count(*) into leftover
  from tintoreria_francia.services
  where name like 'Anterior · %';

  if leftover <> 0 then
    raise exception 'Quedaron % servicios Anterior', leftover;
  end if;
end
$mig$;

commit;
