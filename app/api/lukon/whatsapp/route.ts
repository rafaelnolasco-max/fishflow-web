/**
 * Bandeja de la línea de ventas de LUKON (/app/lukon → WhatsApp).
 * Alex y Rafa (requireClientAccess).
 *
 *  GET  → línea, pláticas y mensajes.
 *  POST → { accion: 'enviar', wa, texto }        contesta y calla al bot en esa plática
 *         { accion: 'bot', wa, activo }          prende o apaga el bot en una plática
 *         { accion: 'bot_linea', activo }        prende o apaga el bot en toda la línea
 *         { accion: 'simular', mensajes }        solo Rafa: qué contestaría el bot, sin enviar
 *         { accion: 'activar', waba }            solo Rafa: conecta la línea con la app de Meta
 */
import { NextRequest, NextResponse } from 'next/server'
import { createHmac } from 'crypto'
import { createClient } from '@supabase/supabase-js'
import { requireClientAccess } from '@/lib/apiAuth'
import { sendText, WA_GRAPH_VERSION } from '@/lib/whatsapp'
import { LUKON_CLIENT_ID, pensarRespuesta, type Datos, type Turno } from '@/lib/lukonVentas'

export const runtime = 'nodejs'
export const maxDuration = 60

const db = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const falla = (error: string, status = 400) => NextResponse.json({ error }, { status })

async function lineaLukon() {
  const { data, error } = await db().from('whatsapp_lineas').select('*')
    .eq('client_id', LUKON_CLIENT_ID).order('created_at').limit(1).maybeSingle()
  if (error) console.error('[lukon/whatsapp] línea', error)
  return data as { phone_number_id: string; waba_id: string; numero: string; nombre: string; bot_activo: boolean } | null
}

export async function GET() {
  const auth = await requireClientAccess(LUKON_CLIENT_ID)
  if (!auth.ok) return auth.response
  const linea = await lineaLukon()
  if (!linea) return NextResponse.json({ linea: null, chats: [], mensajes: [] })
  const [m, c] = await Promise.all([
    db().from('whatsapp_messages')
      .select('id,direction,contact_wa_id,msg_type,body,status,sent_by,created_at')
      .eq('phone_number_id', linea.phone_number_id).order('created_at', { ascending: false }).range(0, 999),
    db().from('lukon_ventas_chats').select('wa_id,nombre,pausado,motivo,datos,updated_at')
      .eq('phone_number_id', linea.phone_number_id).limit(1000),
  ])
  if (m.error || c.error) {
    console.error('[lukon/whatsapp] leer', m.error ?? c.error)
    return falla('No se pudieron cargar las pláticas', 500)
  }
  return NextResponse.json({
    linea: { numero: linea.numero, nombre: linea.nombre, bot_activo: linea.bot_activo },
    chats: c.data, mensajes: (m.data ?? []).reverse(),
  })
}

export async function POST(req: NextRequest) {
  const auth = await requireClientAccess(LUKON_CLIENT_ID)
  if (!auth.ok) return auth.response
  const b = (await req.json().catch(() => null)) as
    | { accion?: string; wa?: string; texto?: string; activo?: boolean; mensajes?: Turno[]; datos?: Datos; waba?: string } | null

  if (b?.accion === 'simular') {
    if (!auth.isAdmin) return falla('Solo administrador', 403)
    const messages = (b.mensajes ?? []).filter((x) => (x?.role === 'user' || x?.role === 'assistant') && typeof x.content === 'string').slice(-40)
    if (!messages.length) return falla('Faltan mensajes')
    return NextResponse.json({
      respuesta: await pensarRespuesta({ messages, name: null, pdfEnviado: false, saludado: messages.some((x) => x.role === 'assistant'), datos: b.datos }),
    })
  }
  if (b?.accion === 'activar') {
    if (!auth.isAdmin) return falla('Solo administrador', 403)
    return activar(String(b.waba ?? '').replace(/\D/g, ''))
  }

  const linea = await lineaLukon()
  if (!linea) return falla('La línea todavía no está conectada', 409)
  const ya = new Date().toISOString()

  if (b?.accion === 'bot_linea' && typeof b.activo === 'boolean') {
    const { error } = await db().from('whatsapp_lineas').update({ bot_activo: b.activo, updated_at: ya }).eq('phone_number_id', linea.phone_number_id)
    return error ? falla('No se pudo guardar', 500) : NextResponse.json({ ok: true })
  }

  // De aquí en adelante, solo con alguien que ya escribió a esta línea.
  if (!b?.wa) return falla('Falta la plática')
  const chats = () => db().from('lukon_ventas_chats')
  const { data: chat } = await chats().select('wa_id').eq('wa_id', b.wa).eq('phone_number_id', linea.phone_number_id).maybeSingle()
  if (!chat) return falla('Esa plática no existe', 404)

  if (b.accion === 'bot' && typeof b.activo === 'boolean') {
    const { error } = await chats()
      .update({ pausado: !b.activo, motivo: null, updated_at: ya, ...(b.activo ? { respuestas: 0 } : {}) })
      .eq('wa_id', b.wa).eq('phone_number_id', linea.phone_number_id)
    return error ? falla('No se pudo guardar', 500) : NextResponse.json({ ok: true })
  }
  if (b.accion === 'enviar') {
    const texto = b.texto?.trim().slice(0, 4000)
    if (!texto) return falla('Mensaje vacío')
    // Primero se calla al bot, para que no conteste encima.
    const { error } = await chats().update({ pausado: true, motivo: null, updated_at: ya }).eq('wa_id', b.wa).eq('phone_number_id', linea.phone_number_id)
    if (error) return falla('No se pudo tomar la plática', 500)
    const res = await sendText({ to: b.wa, body: texto, clientId: LUKON_CLIENT_ID, sentBy: 'admin', from: linea.phone_number_id })
    if (!res.ok) {
      const e = res.error as { error?: { message?: string } } | string
      return falla(typeof e === 'string' ? e : e?.error?.message ?? 'Meta rechazó el envío', 502)
    }
    return NextResponse.json({ ok: true })
  }
  return falla('Acción desconocida')
}

/** Suscribe la app a la cuenta, registra el número en Cloud API y guarda la línea. */
async function activar(waba: string) {
  const token = process.env.WHATSAPP_TOKEN
  const secreto = process.env.WHATSAPP_APP_SECRET
  if (!token || !secreto || !waba) return falla('Faltan datos para conectar la línea', 500)
  const meta = async (ruta: string, init?: { method: string; body?: unknown }) => {
    const r = await fetch(`https://graph.facebook.com/${WA_GRAPH_VERSION}/${ruta}`, {
      method: init?.method ?? 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: init?.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(20_000),
    })
    const j = await r.json().catch(() => null)
    return { ok: r.ok, data: j, error: r.ok ? null : j?.error ?? r.status }
  }
  const campos = 'id,display_phone_number,verified_name,status,name_status,code_verification_status,platform_type'
  const nums = await meta(`${waba}/phone_numbers?fields=${campos}`)
  if (!nums.ok) return NextResponse.json({ paso: 'números', error: nums.error }, { status: 502 })
  const num = nums.data?.data?.[0]
  if (!num) return falla('La cuenta no tiene números', 404)

  const app = await meta(`${waba}/subscribed_apps`, { method: 'POST' })
  if (!app.ok) return NextResponse.json({ paso: 'suscripción', error: app.error }, { status: 502 })

  let registro: unknown = 'ya estaba'
  if (num.platform_type !== 'CLOUD_API') {
    // PIN de dos pasos derivado del secreto de la app: se puede recalcular y no se guarda.
    const pin = String(parseInt(createHmac('sha256', secreto).update(`pin:${num.id}`).digest('hex').slice(0, 10), 16) % 1_000_000).padStart(6, '0')
    const reg = await meta(`${num.id}/register`, { method: 'POST', body: { messaging_product: 'whatsapp', pin } })
    if (!reg.ok) return NextResponse.json({ paso: 'registro', numero: num, error: reg.error }, { status: 502 })
    registro = reg.data
  }
  const { error } = await db().from('whatsapp_lineas').upsert({
    phone_number_id: num.id, client_id: LUKON_CLIENT_ID, waba_id: waba,
    numero: num.display_phone_number, nombre: num.verified_name ?? 'Lukon', updated_at: new Date().toISOString(),
  })
  if (error) return NextResponse.json({ paso: 'guardar', error: error.message }, { status: 500 })
  const fin = await meta(`${num.id}?fields=${campos}`)
  return NextResponse.json({ ok: true, registro, numero: fin.data })
}
