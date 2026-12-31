-- Vendedor de WhatsApp de LUKON (lib/lukonVentas.ts). Estado de cada plática.
-- RLS sin políticas: solo el service role.
create table if not exists public.lukon_ventas_chats (
  wa_id text primary key,
  activo boolean not null default true,
  pausado boolean not null default false,
  respuestas integer not null default 0,
  pdf_enviado boolean not null default false,
  datos jsonb not null default '{}'::jsonb,
  iniciado_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.lukon_ventas_chats enable row level security;
