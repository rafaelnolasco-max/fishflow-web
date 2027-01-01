-- Líneas de WhatsApp de clientes (además de la de FishFlow) y estado de las
-- pláticas de la línea de ventas de LUKON. RLS sin políticas: solo service role;
-- el panel lee y escribe por /api/lukon/whatsapp.
create table if not exists public.whatsapp_lineas (
  phone_number_id text primary key,
  client_id uuid not null references public.clients(id) on delete cascade,
  waba_id text not null,
  numero text not null,
  nombre text not null,
  bot_activo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.whatsapp_lineas enable row level security;

alter table public.lukon_ventas_chats
  add column if not exists phone_number_id text not null default '1380615565128781',
  add column if not exists nombre text,
  add column if not exists lead_id uuid references public.leads(id) on delete set null,
  add column if not exists motivo text,
  add column if not exists avisado_at timestamptz;
alter table public.lukon_ventas_chats drop constraint lukon_ventas_chats_pkey;
alter table public.lukon_ventas_chats add primary key (wa_id, phone_number_id);
create index if not exists whatsapp_messages_linea_idx on public.whatsapp_messages (phone_number_id, created_at desc);
