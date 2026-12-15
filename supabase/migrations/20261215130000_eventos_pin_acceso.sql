-- PIN de acceso para seguridad (policías / staff externo) en la puerta.
-- Con este PIN, /api/eventos/[slug]/puerta/ solo devuelve el resultado del
-- escaneo, el folio, la pulsera y cuántos han entrado (sin nombres, pagos ni
-- vendidos). Página: /eventos/<slug>/acceso/ (megaclase.fishflow.mx/acceso/).
-- El hash se carga aparte: update evt_events set guard_pin_hash = encode(sha256(upper('<PIN>')::bytea), 'hex') where slug = '...';
alter table evt_events add column if not exists guard_pin_hash text;
