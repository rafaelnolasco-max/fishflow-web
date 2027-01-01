-- Cierre de venta desde la bandeja de LUKON y recordatorio si nadie contesta.
-- espera_desde: desde cuándo espera el cliente respuesta de una persona.
-- links_pago: link de cobro propio de LUKON por servicio (gps, dashcam, gps_dashcam).
alter table public.lukon_ventas_chats
  add column if not exists installation_id uuid references public.telematica_installations(id) on delete set null,
  add column if not exists espera_desde timestamptz,
  add column if not exists recordatorios smallint not null default 0;
alter table public.whatsapp_lineas add column if not exists links_pago jsonb not null default '{}'::jsonb;
