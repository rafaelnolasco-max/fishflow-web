-- Megaclase VIBRA MX · boleto VIP + promoción 2x1 (dic-2026)
--
-- NO SE APLICA SOLO. Se corre el día que Alan y Rodrigo den el OK, y DESPUÉS de
-- que el código de la rama `megaclase-vip-2x1` ya esté desplegado en producción
-- (con el código viejo, un tipo con persons = 2 se vendería como 1 persona).
--
-- Qué hace:
--   1. Dos tipos de boleto:
--      - vip:      $600, 1 persona, entrada preferencial + zona VIP. FishFlow $30.
--      - promo2x1: $600 por 2 personas, entrada general. FishFlow $30 por paquete
--                  = $15 por persona. En la BD cada persona queda a $300, así YMCA
--                  (20%) y coach (12.5%) salen solos: $120 y $75 por paquete.
--   2. Se apaga el descuento de $100 con código de coach (coach_discount = 0).
--      Los códigos siguen sirviendo para rastrear y pagar comisión.
--   3. Los boletos ya vendidos (tipo `general`) y las órdenes pendientes pasan a
--      `vip`: todo lo comprado antes del 2x1 es VIP.
--   4. Aviso de Slack: la comisión FishFlow acumulada respeta el `ff_fee` de cada
--      tipo y el mensaje dice el tipo (VIP / 2x1).

-- 1 y 2. Tipos de boleto y sin descuento de coach
update public.evt_events
   set ticket_types = '{
     "vip": {
       "label": "Boleto VIP", "short": "VIP", "price": 600, "persons": 1, "ff_fee": 30,
       "desc": "Entrada preferencial · zona VIP", "badge": "VIP", "door": "VIP", "order": 1,
       "perks": ["Entrada preferencial", "Acceso a la zona VIP", "Boleto digital con QR", "Hasta 10 boletos por compra"]
     },
     "promo2x1": {
       "label": "Promoción 2x1", "short": "2x1", "price": 600, "persons": 2, "ff_fee": 15,
       "desc": "2 boletos · entrada general", "badge": "Promoción", "door": "GENERAL", "order": 2,
       "perks": ["2 boletos por $600", "Entrada general", "Un QR por persona", "Hasta 5 paquetes por compra"]
     }
   }'::jsonb,
       coach_discount = 0
 where slug = 'megaclase';

-- 3. Lo vendido hasta hoy es VIP (incluye órdenes que se estén pagando en este momento)
update public.evt_orders o
   set ticket_type = 'vip'
  from public.evt_events e
 where e.id = o.event_id and e.slug = 'megaclase' and o.ticket_type = 'general';

update public.evt_tickets t
   set ticket_type = 'vip'
  from public.evt_events e
 where e.id = t.event_id and e.slug = 'megaclase' and t.ticket_type = 'general';

-- 4. Aviso de Slack con comisión por tipo
create or replace function public.notify_slack_evt_order()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'vault', 'extensions'
as $function$
declare
  ev       evt_events;
  v_sold   int;
  v_cap    int;
  v_folios text;
  v_coach  text;
  v_pay    text;
  v_txt    text;
  v_prev   int;
  v_fails  int;
  v_ff     numeric;
  v_tipo   text;
  m        int;
begin
  select * into ev from evt_events where id = new.event_id;
  if ev.slack_secret is null then return new; end if;
  v_cap := ev.capacity + case when ev.last_chance_open then ev.last_chance_extra else 0 end;

  select count(*),
         coalesce(sum(coalesce((ev.ticket_types -> t.ticket_type ->> 'ff_fee')::numeric, ev.platform_fee)), 0)
    into v_sold, v_ff
    from evt_tickets t join evt_orders o on o.id = t.order_id
   where t.event_id = ev.id and o.status = 'paid';

  v_tipo := coalesce(ev.ticket_types -> new.ticket_type ->> 'short', ev.ticket_types -> new.ticket_type ->> 'label', new.ticket_type);

  if new.coach_code is not null then
    select ' - coach ' || c.code || coalesce(' (' || c.name || ')', '') into v_coach
      from evt_coaches c where c.event_id = ev.id and c.code = new.coach_code;
  end if;

  if old.tickets_issued_at is null and new.tickets_issued_at is not null and new.status = 'paid' then
    select string_agg(folio, ', ' order by seq) into v_folios from evt_tickets where order_id = new.id;
    v_pay := case new.pay_method
      when 'credit_card' then 'Tarjeta de crédito' when 'debit_card' then 'Tarjeta de débito'
      when 'prepaid_card' then 'Tarjeta prepago' when 'account_money' then 'Saldo Mercado Pago'
      else coalesce(new.pay_method, '-') end;
    v_txt := ':admission_tickets: *' || ev.name || '* · ' || new.qty || case when new.qty = 1 then ' boleto' else ' boletos' end
          || ' ' || v_tipo
          || ' - ' || public.fmt_mxn(new.total, 'MXN') || coalesce(v_coach, ' - directo')
          || E'\nVan *' || v_sold || ' / ' || v_cap || '*'
          || case when v_ff > 0 then ' - FishFlow acumulado: ' || public.fmt_mxn(v_ff, 'MXN') else '' end
          || E'\n' || v_pay || ' - ' || coalesce(v_folios, '') || ' - ' || new.buyer_name;
    perform public.slack_post(ev.slack_secret, v_txt);

    v_prev := v_sold - new.qty;
    foreach m in array array[ceil(v_cap * 0.5)::int, ceil(v_cap * 0.8)::int, v_cap] loop
      if v_prev < m and v_sold >= m then
        perform public.slack_post(ev.slack_secret,
          case when m = v_cap
            then ':fire: *' || ev.name || ' AGOTADO* - ' || v_sold || ' / ' || v_cap ||
                 case when not ev.last_chance_open and ev.last_chance_extra > 0
                      then E'\nSe pueden abrir ' || ev.last_chance_extra || ' lugares de última oportunidad desde el panel.' else '' end
            else ':dart: *' || ev.name || '* llegó a ' || v_sold || ' / ' || v_cap || ' boletos' end);
      end if;
    end loop;

  elsif new.status = 'failed'
        and (old.status is distinct from 'failed' or old.mp_payment_id is distinct from new.mp_payment_id) then
    select count(*) into v_fails from evt_orders
     where event_id = ev.id and status = 'failed'
       and lower(buyer_email) = lower(new.buyer_email)
       and created_at > now() - interval '24 hours';
    v_txt := ':no_entry: *' || ev.name || '* - pago RECHAZADO · ' || new.qty
          || case when new.qty = 1 then ' boleto' else ' boletos' end || ' ' || v_tipo
          || ' - ' || public.fmt_mxn(new.total, 'MXN') || coalesce(v_coach, ' - directo')
          || E'\nMotivo: *' || public.mp_motivo_rechazo(new.mp_status_detail) || '*'
          || E'\n' || new.buyer_name || ' - ' || coalesce(new.buyer_phone, 's/tel') || ' - ' || coalesce(new.buyer_email, '')
          || case when v_fails > 1 then E'\n:warning: ' || v_fails || ' intentos rechazados de este correo en 24 h' else '' end
          || case when new.mp_status_detail = 'cc_rejected_high_risk'
                  then E'\nSugerencia: dividir en compras más chicas y pagar con la cuenta de Mercado Pago del titular.' else '' end;
    perform public.slack_post(ev.slack_secret, v_txt);

  elsif old.status = 'paid' and new.status = 'refunded' then
    perform public.slack_post(ev.slack_secret,
      ':leftwards_arrow_with_hook: *' || ev.name || '* - devolución de ' || new.qty || ' boleto(s) ' || v_tipo || ' - ' || public.fmt_mxn(new.total, 'MXN')
      || ' - ' || new.buyer_name || E'\nQuedan *' || v_sold || ' / ' || v_cap || '* vendidos');
  end if;
  return new;
exception when others then
  raise warning 'notify_slack_evt_order: %', sqlerrm;
  return new;
end;
$function$;
