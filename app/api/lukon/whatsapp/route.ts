/**
 * Bandeja de la línea de ventas de LUKON (/app/lukon → WhatsApp).
 * Alex y Rafa (requireClientAccess).
 *
 *  GET  → línea, pláticas y mensajes.
 *  POST → { accion: 'enviar', wa, texto }        contesta y calla al bot en esa plática
 *         { accion: 'bot', wa, activo }          prende o apaga el bot en una plática
 *         { accion: 'bot_linea', activo }        prende o apaga el bot en toda la línea
 *         { accion: 'cerrar', wa, orden, mensaje }  crea la orden de instalación y confirma la cita
 *         { accion: 'cobrar', wa, servicio, link, mensaje }  manda el link de cobro y lo recuerda
 *         { accion: 'ganado', wa }               marca al prospecto como ganado
 *         { accion: 'simular', mensajes }        solo Rafa: qué contestaría el bot, sin enviar
 *         { accion: 'resumen', turno }           solo Rafa: ve el resumen diario sin mandarlo
 *         { accion: 'plantilla', crear }         solo Rafa: estado de la plantilla del formulario (o la manda a aprobación)
 *         { accion: 'activar', waba }            solo Rafa: conecta la línea con la app de Meta
 *         { accion: 'perfil' }                   solo Rafa: foto y datos del perfil de WhatsApp
 */
import { NextRequest, NextResponse } from 'next/server'
import { createHmac } from 'crypto'
import { createClient } from '@supabase/supabase-js'
import { requireClientAccess } from '@/lib/apiAuth'
import { sendText, WA_GRAPH_VERSION } from '@/lib/whatsapp'
import { crearPlantilla, verPlantilla } from '@/lib/lukonFormulario'
import { armarResumen } from '@/lib/lukonResumen'
import { cleanOrder } from '@/app/api/lukon/instalaciones/validate'
import { folioTxt } from '@/lib/installations'
import { logEvent } from '@/lib/installationsLog'
import { notifyOps } from '@/lib/installationsReport'
import { LUKON_CLIENT_ID, pensarRespuesta, type Datos, type Turno } from '@/lib/lukonVentas'

export const runtime = 'nodejs'
export const maxDuration = 60

const db = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const SIN_ESPERA = { espera_desde: null, recordatorios: 0 }
const falla = (error: string, status = 400) => NextResponse.json({ error }, { status })

async function lineaLukon() {
  const { data, error } = await db().from('whatsapp_lineas').select('*')
    .eq('client_id', LUKON_CLIENT_ID).order('created_at').limit(1).maybeSingle()
  if (error) console.error('[lukon/whatsapp] línea', error)
  return data as { phone_number_id: string; waba_id: string; numero: string; nombre: string; bot_activo: boolean; links_pago: Record<string, string> } | null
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
    db().from('lukon_ventas_chats').select('wa_id,nombre,pausado,motivo,datos,espera_desde,updated_at,orden:telematica_installations(id,folio,status,service,scheduled_at),prospecto:leads(status)')
      .eq('phone_number_id', linea.phone_number_id).limit(1000),
  ])
  if (m.error || c.error) {
    console.error('[lukon/whatsapp] leer', m.error ?? c.error)
    return falla('No se pudieron cargar las pláticas', 500)
  }
  return NextResponse.json({
    linea: { numero: linea.numero, nombre: linea.nombre, bot_activo: linea.bot_activo, links_pago: linea.links_pago },
    chats: c.data, mensajes: (m.data ?? []).reverse(),
  })
}

export async function POST(req: NextRequest) {
  const auth = await requireClientAccess(LUKON_CLIENT_ID)
  if (!auth.ok) return auth.response
  const b = (await req.json().catch(() => null)) as
    | { accion?: string; wa?: string; texto?: string; activo?: boolean; mensajes?: Turno[]; datos?: Datos; waba?: string; turno?: string; crear?: boolean
        orden?: Record<string, unknown>; mensaje?: string; servicio?: string; link?: string } | null

  if (b?.accion === 'simular') {
    if (!auth.isAdmin) return falla('Solo administrador', 403)
    const messages = (b.mensajes ?? []).filter((x) => (x?.role === 'user' || x?.role === 'assistant') && typeof x.content === 'string').slice(-40)
    if (!messages.length) return falla('Faltan mensajes')
    return NextResponse.json({
      respuesta: await pensarRespuesta({ messages, name: null, pdfEnviado: false, saludado: messages.some((x) => x.role === 'assistant'), datos: b.datos }),
    })
  }
  if (b?.accion === 'resumen') {
    if (!auth.isAdmin) return falla('Solo administrador', 403)
    return NextResponse.json(await armarResumen(b.turno === 'manana' ? 'manana' : 'tarde'))
  }
  if (b?.accion === 'activar') {
    if (!auth.isAdmin) return falla('Solo administrador', 403)
    return activar(String(b.waba ?? '').replace(/\D/g, ''))
  }

  if (b?.accion === 'perfil') {
    if (!auth.isAdmin) return falla('Solo administrador', 403)
    return perfil()
  }

  const linea = await lineaLukon()
  if (!linea) return falla('La línea todavía no está conectada', 409)
  const ya = new Date().toISOString()

  if (b?.accion === 'plantilla') {
    if (!auth.isAdmin) return falla('Solo administrador', 403)
    return NextResponse.json(await (b.crear ? crearPlantilla : verPlantilla)(linea.waba_id))
  }

  if (b?.accion === 'bot_linea' && typeof b.activo === 'boolean') {
    const { error } = await db().from('whatsapp_lineas').update({ bot_activo: b.activo, updated_at: ya }).eq('phone_number_id', linea.phone_number_id)
    return error ? falla('No se pudo guardar', 500) : NextResponse.json({ ok: true })
  }

  // De aquí en adelante, solo con alguien que ya escribió a esta línea.
  if (!b?.wa) return falla('Falta la plática')
  const chats = () => db().from('lukon_ventas_chats')
  const { data: chat } = await chats().select('wa_id, lead_id, installation_id').eq('wa_id', b.wa).eq('phone_number_id', linea.phone_number_id).maybeSingle()
  if (!chat) return falla('Esa plática no existe', 404)

  if (b.accion === 'bot' && typeof b.activo === 'boolean') {
    const { error } = await chats()
      .update({ pausado: !b.activo, motivo: null, updated_at: ya, ...(b.activo ? { respuestas: 0, ...SIN_ESPERA } : {}) })
      .eq('wa_id', b.wa).eq('phone_number_id', linea.phone_number_id)
    return error ? falla('No se pudo guardar', 500) : NextResponse.json({ ok: true })
  }
  const mandar = async (texto: string): Promise<string | null> => {
    const res = await sendText({ to: b.wa!, body: texto, clientId: LUKON_CLIENT_ID, sentBy: 'admin', from: linea.phone_number_id })
    if (res.ok) return null
    const e = res.error as { error?: { message?: string } } | string
    return typeof e === 'string' ? e : e?.error?.message ?? 'Meta rechazó el envío'
  }
  const estatus = async (status: string) => {
    if (!chat.lead_id) return 'Esta plática no tiene prospecto en el panel'
    const { error } = await db().from('leads').update({ status }).eq('id', chat.lead_id).eq('client_id', LUKON_CLIENT_ID)
    return error ? 'No se pudo cambiar el estatus' : null
  }

  if (b.accion === 'cerrar') {
    const v = cleanOrder(b.orden ?? {}, true)
    if ('error' in v) return falla(v.error)
    if (!v.row.scheduled_at || new Date(String(v.row.scheduled_at)).getTime() < Date.now()) return falla('Elige una fecha y hora futuras')
    if (!v.row.address) return falla('Falta la dirección')
    if (chat.installation_id) {
      const { data: previa } = await db().from('telematica_installations').select('folio,status').eq('id', chat.installation_id).maybeSingle()
      if (previa && previa.status !== 'cancelada') return falla(`Ya tiene la orden ${folioTxt(previa.folio)}. Cámbiala en Instalaciones.`, 409)
    }
    const { data: orden, error } = await db().from('telematica_installations')
      .insert({ ...v.row, customer_phone: b.wa.replace(/\D/g, '').slice(-10), client_id: LUKON_CLIENT_ID, created_by: auth.email }).select('*').single()
    if (error || !orden) {
      console.error('[lukon/whatsapp] orden', error)
      return falla('No se pudo crear la orden', 500)
    }
    // Si dos personas cierran a la vez, solo una orden se queda.
    const libre = chats().update({ installation_id: orden.id, pausado: true, motivo: null, updated_at: ya, ...SIN_ESPERA })
      .eq('wa_id', b.wa).eq('phone_number_id', linea.phone_number_id)
    const { data: mia } = await (chat.installation_id ? libre.eq('installation_id', chat.installation_id) : libre.is('installation_id', null)).select('wa_id')
    if (!mia?.length) {
      await db().from('telematica_installations').delete().eq('id', orden.id)
      return falla('Alguien más acaba de cerrar esta venta. Actualiza la plática.', 409)
    }
    await logEvent(db(), orden, 'creada', 'Desde la plática de WhatsApp', auth.email)
    const mensaje = b.mensaje?.trim().slice(0, 4000)
    const aviso = mensaje ? await mandar(mensaje) : null
    await estatus('cotizado')
    await notifyOps(orden, 'nueva')
    return NextResponse.json({ ok: true, folio: folioTxt(orden.folio), aviso })
  }
  if (b.accion === 'cobrar') {
    const mensaje = b.mensaje?.trim().slice(0, 4000)
    const link = b.link?.trim() ?? ''
    if (!['gps', 'dashcam', 'gps_dashcam'].includes(b.servicio ?? '')) return falla('Servicio inválido')
    if (!/^https:\/\/\S+\.\S+$/.test(link) || !mensaje?.includes(link)) return falla('Pega el link de pago completo (https://…)')
    const mal = await mandar(mensaje)
    if (mal) return falla(mal, 502)
    await chats().update({ pausado: true, motivo: null, updated_at: ya, ...SIN_ESPERA }).eq('wa_id', b.wa).eq('phone_number_id', linea.phone_number_id)
    await db().from('whatsapp_lineas').update({ links_pago: { ...linea.links_pago, [b.servicio!]: link }, updated_at: ya }).eq('phone_number_id', linea.phone_number_id)
    return NextResponse.json({ ok: true })
  }
  if (b.accion === 'ganado') {
    const mal = await estatus('ganado')
    return mal ? falla(mal, 500) : NextResponse.json({ ok: true })
  }
  if (b.accion === 'enviar') {
    const texto = b.texto?.trim().slice(0, 4000)
    if (!texto) return falla('Mensaje vacío')
    // Primero se calla al bot, para que no conteste encima.
    const { error } = await chats().update({ pausado: true, motivo: null, updated_at: ya, ...SIN_ESPERA }).eq('wa_id', b.wa).eq('phone_number_id', linea.phone_number_id)
    if (error) return falla('No se pudo tomar la plática', 500)
    const mal = await mandar(texto)
    if (mal) return falla(mal, 502)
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

/** Foto (public/clients/lukon/whatsapp-perfil.jpg) y datos que ve el cliente en WhatsApp. */
async function perfil() {
  const token = process.env.WHATSAPP_TOKEN
  const linea = await lineaLukon()
  if (!token || !linea) return falla('La línea todavía no está conectada', 409)
  const graph = `https://graph.facebook.com/${WA_GRAPH_VERSION}`
  const leer = async (r: Response) => ({ ok: r.ok, j: await r.json().catch(() => null) })
  const corte = () => AbortSignal.timeout(20_000)

  const foto = await fetch('https://www.fishflow.mx/clients/lukon/whatsapp-perfil.jpg', { cache: 'no-store', signal: corte() })
  if (!foto.ok) return falla('No se encontró la foto', 500)
  const bytes = await foto.arrayBuffer()
  // La foto se sube a la app "FishFlow Mensajeria" y Meta regresa un identificador.
  const q = new URLSearchParams({ file_length: String(bytes.byteLength), file_type: 'image/jpeg', file_name: 'lukon.jpg' })
  const sesion = await leer(await fetch(`${graph}/1077299065281903/uploads?${q}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal: corte() }))
  if (!sesion.ok || !sesion.j?.id) return NextResponse.json({ paso: 'sesión', error: sesion.j }, { status: 502 })
  const subida = await leer(await fetch(`${graph}/${sesion.j.id}`, { method: 'POST', headers: { Authorization: `OAuth ${token}`, file_offset: '0' }, body: bytes, signal: corte() }))
  if (!subida.ok || !subida.j?.h) return NextResponse.json({ paso: 'foto', error: subida.j }, { status: 502 })

  const ruta = `${graph}/${linea.phone_number_id}/whatsapp_business_profile`
  const cambio = await leer(await fetch(ruta, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, signal: corte(),
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      profile_picture_handle: subida.j.h,
      about: 'Siempre Inteligente. Siempre Seguro.',
      description: 'GPS y dashcam con inteligencia artificial para tu auto, moto, camioneta o flotilla. Instalación a domicilio en CDMX y área metropolitana.',
      email: 'servicioalcliente@lukon.com.mx',
      websites: ['https://gpslukon.com/'],
      vertical: 'AUTO',
    }),
  }))
  if (!cambio.ok) return NextResponse.json({ paso: 'perfil', error: cambio.j }, { status: 502 })
  const fin = await leer(await fetch(`${ruta}?fields=about,description,email,websites,vertical,profile_picture_url`, { headers: { Authorization: `Bearer ${token}` }, signal: corte() }))
  return NextResponse.json({ ok: true, perfil: fin.j?.data?.[0] ?? null })
}
