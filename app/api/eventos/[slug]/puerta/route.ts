// POST /api/eventos/[slug]/puerta/ — validación en la entrada (PIN de puerta).
// Body: { pin, action: 'stats' } | { pin, action: 'scan', code, device? }
// Con el PIN de acceso de seguridad (guard_pin_hash) la respuesta solo trae
// el resultado, el folio, el tipo de pulsera y cuántos han entrado: sin
// nombres, método de pago, vendidos ni últimos accesos.
// La entrada se marca con un UPDATE condicionado (checked_in_at is null): si
// dos celulares escanean el mismo QR al mismo tiempo, solo uno gana.

import { NextRequest, NextResponse } from 'next/server'
import { doorRole, getEvent, parseCode, sbAdmin } from '@/lib/eventos'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

async function stats(eventId: string) {
  const [{ count: sold }, { count: inside }, { data: recent }] = await Promise.all([
    sbAdmin.from('evt_tickets').select('id', { count: 'exact', head: true }).eq('event_id', eventId),
    sbAdmin.from('evt_tickets').select('id', { count: 'exact', head: true }).eq('event_id', eventId).not('checked_in_at', 'is', null),
    sbAdmin.from('evt_tickets').select('folio, attendee, checked_in_at').eq('event_id', eventId)
      .not('checked_in_at', 'is', null).order('checked_in_at', { ascending: false }).limit(6),
  ])
  return { sold: sold ?? 0, inside: inside ?? 0, recent: recent ?? [] }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const ev = await getEvent(slug)
  if (!ev) return NextResponse.json({ error: 'Evento no encontrado' }, { status: 404 })
  const b = await req.json().catch(() => ({}))
  const role = doorRole(ev, b.pin)
  if (!role) return NextResponse.json({ error: 'PIN incorrecto' }, { status: 401 })
  const guard = role === 'guard'
  const st = async () => guard ? { inside: (await stats(ev.id)).inside } : await stats(ev.id)

  if (b.action === 'stats') return NextResponse.json({ role, ...(await st()) })

  const { folio, sigOk } = parseCode(b.code)
  if (!folio || !sigOk) return NextResponse.json({ result: 'bad', folio, ...(await st()) })

  const now = new Date().toISOString()
  const { data: won } = await sbAdmin
    .from('evt_tickets')
    .update({ checked_in_at: now, checked_in_by: (guard ? 'Acceso-' : '') + String(b.device ?? 'puerta').slice(0, 32) })
    .eq('event_id', ev.id).eq('folio', folio).is('checked_in_at', null)
    .select('folio, attendee, ticket_type, checked_in_at, order_id')

  const { data: t } = won?.length
    ? { data: won[0] }
    : await sbAdmin.from('evt_tickets').select('folio, attendee, ticket_type, checked_in_at, order_id')
        .eq('event_id', ev.id).eq('folio', folio).maybeSingle()

  if (!t) return NextResponse.json({ result: 'bad', folio, ...(await st()) })

  const typeInfo = {
    type: t.ticket_type,
    type_label: ev.ticket_types[t.ticket_type]?.label ?? t.ticket_type,
    // Letrero para la pulsera (VIP / GENERAL); null si el tipo no lo define
    type_door: ev.ticket_types[t.ticket_type]?.door ?? null,
  }
  if (guard) {
    return NextResponse.json({
      result: won?.length ? 'ok' : 'dup',
      folio: t.folio, ...typeInfo, checked_in_at: t.checked_in_at, ...(await st()),
    })
  }

  const { data: o } = await sbAdmin.from('evt_orders').select('socio, pay_method').eq('id', t.order_id).maybeSingle()
  return NextResponse.json({
    result: won?.length ? 'ok' : 'dup',
    folio: t.folio,
    attendee: t.attendee,
    ...typeInfo,
    socio: o?.socio ?? null,
    pay_method: o?.pay_method ?? null,
    checked_in_at: t.checked_in_at,
    ...(await stats(ev.id)),
  })
}
