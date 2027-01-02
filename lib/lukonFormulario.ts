/**
 * Prospectos de LUKON que llenaron el formulario y NO mandaron el WhatsApp.
 *
 * Al enviar el formulario se abre WhatsApp con el mensaje armado, pero la
 * persona tiene que tocar "Enviar". Si no lo hace, a los 5 minutos Don Macario
 * le escribe con una plantilla aprobada por Meta (fuera de la ventana de 24 h
 * no se permite texto libre). Cuando contesta, sigue handleLukonLineaInbound.
 *
 * Un solo intento por teléfono. Si Meta lo rechaza (sin método de pago, número
 * sin WhatsApp…), se avisa a Alex para que lo contacte él.
 * Lo llama /api/cron/lukon-ventas-espera (cada 5 min).
 */
import { createClient } from '@supabase/supabase-js'
import { sendTemplate, WA_GRAPH_VERSION } from '@/lib/whatsapp'
import { notifySlack, slackEscape } from '@/lib/slack'

const LUKON_CLIENT_ID = '1aa4a82b-e524-40f4-808e-c02e87e82427'
const ALEX_SLACK = '<@U0C7BD2KVNG>'
const MIN = 60_000

export const PLANTILLA = {
  name: 'lukon_solicitud_recibida',
  language: 'es_MX',
  category: 'UTILITY',
  components: [
    {
      type: 'BODY',
      text: 'Hola {{1}}, soy Don Macario, el asistente virtual de LUKON. Recibimos tu solicitud de cotización para tu {{2}}. ¿Quieres que te pase por aquí las opciones y los precios?',
      example: { body_text: [['Enrique', 'auto']] },
    },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Sí, pásame los precios' }, { type: 'QUICK_REPLY', text: 'Tengo una duda' }] },
  ],
} as const

const db = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const ult10 = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '').slice(-10)

async function meta(ruta: string, body?: unknown) {
  const r = await fetch(`https://graph.facebook.com/${WA_GRAPH_VERSION}/${ruta}`, {
    method: body ? 'POST' : 'GET', cache: 'no-store',
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  })
  const j = await r.json().catch(() => null)
  return { ok: r.ok, data: j }
}

/** Estado de la plantilla en Meta (null si no existe). */
export async function verPlantilla(waba: string) {
  const r = await meta(`${waba}/message_templates?name=${PLANTILLA.name}&fields=name,status,category,rejected_reason`)
  return { ok: r.ok, plantilla: r.data?.data?.[0] ?? null, error: r.ok ? null : r.data?.error ?? null }
}

/** La manda a aprobación si todavía no existe. */
export async function crearPlantilla(waba: string) {
  const antes = await verPlantilla(waba)
  if (!antes.ok || antes.plantilla) return antes
  const r = await meta(`${waba}/message_templates`, PLANTILLA)
  return { ok: r.ok, plantilla: r.ok ? r.data : null, error: r.ok ? null : r.data?.error ?? null }
}

const COMO: Record<string, string> = { Auto: 'auto', Moto: 'moto', Carga: 'vehículo de carga', Flotilla: 'flotilla' }
const primerNombre = (n: string) => {
  const p = n.trim().split(/\s+/)[0]?.replace(/[^\p{L}]/gu, '') ?? ''
  return p.length > 1 ? p[0].toUpperCase() + p.slice(1).toLowerCase() : ''
}

export async function escribirAlFormulario(): Promise<{ enviados: number; fallidos: number }> {
  const res = { enviados: 0, fallidos: 0 }
  const sb = db()
  res.fallidos = await avisarFallidos(sb)
  const hora = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Mexico_City', hour: 'numeric', hourCycle: 'h23' }).format(new Date()))
  if (hora < 8 || hora >= 22) return res

  const { data: linea } = await sb.from('whatsapp_lineas').select('phone_number_id, waba_id, bot_activo')
    .eq('client_id', LUKON_CLIENT_ID).order('created_at').limit(1).maybeSingle()
  if (!linea?.bot_activo) return res

  // 14 h hacia atrás: alcanza a los que llegaron de noche.
  const { data: leads, error } = await sb.from('leads').select('id, name, phone, answers, created_at')
    .eq('client_id', LUKON_CLIENT_ID).eq('source', 'lukon_landing').eq('status', 'nuevo')
    .gte('created_at', new Date(Date.now() - 14 * 60 * MIN).toISOString())
    .lte('created_at', new Date(Date.now() - 5 * MIN).toISOString())
    .order('created_at').limit(50)
  if (error) throw new Error(error.message)
  if (!leads?.length) return res

  const { data: chats, error: e2 } = await sb.from('lukon_ventas_chats').select('wa_id').eq('phone_number_id', linea.phone_number_id).limit(5000)
  if (e2) throw new Error(e2.message)
  const conPlatica = new Set((chats ?? []).map((c) => ult10(c.wa_id)))
  const faltan = leads.filter((l) => ult10(l.phone).length === 10 && !conPlatica.has(ult10(l.phone)))
  if (!faltan.length) return res
  // Si la plantilla no existe, la manda a aprobación; mientras no esté aprobada, no escribe.
  const p = await crearPlantilla(linea.waba_id)
  if (p.plantilla?.status !== 'APPROVED') {
    console.log('[lukon-formulario] plantilla', JSON.stringify(p))
    return res
  }

  for (const l of faltan.slice(0, 10)) {
    const a = (l.answers ?? {}) as { vehiculo?: string; plan?: string }
    const waId = `521${ult10(l.phone)}` // mismo formato con el que Meta entrega los mensajes de México
    // Abrir la plática aparta el turno: si dos corridas coinciden, solo una escribe.
    const { data: mia, error: e3 } = await sb.from('lukon_ventas_chats').upsert({
      wa_id: waId, phone_number_id: linea.phone_number_id, nombre: l.name, lead_id: l.id,
      datos: { nombre: l.name, ...(a.vehiculo ? { tipo: a.vehiculo } : {}), ...(a.plan ? { plan: a.plan } : {}) },
      iniciado_at: new Date(Date.now() - MIN).toISOString(),
    }, { onConflict: 'wa_id,phone_number_id', ignoreDuplicates: true }).select('wa_id')
    if (e3) console.error('[lukon-formulario] abrir plática', e3)
    if (!mia?.length) continue
    const params = [primerNombre(l.name) || 'qué tal', COMO[a.vehiculo ?? ''] ?? 'vehículo']
    const r = await sendTemplate({
      to: waId, name: PLANTILLA.name, lang: PLANTILLA.language, params, ref: l.id,
      clientId: LUKON_CLIENT_ID, from: linea.phone_number_id, sentBy: 'bot',
      texto: PLANTILLA.components[0].text.replace('{{1}}', params[0]).replace('{{2}}', params[1]),
    })
    if (r.ok) res.enviados++
  }
  return res
}

/** Lo que Meta no entregó: que Alex le escriba. Cada uno se avisa una vez. */
async function avisarFallidos(sb: ReturnType<typeof db>): Promise<number> {
  const { data, error } = await sb.from('whatsapp_messages').select('id, ref, contact_wa_id, error')
    .eq('client_id', LUKON_CLIENT_ID).eq('template_name', PLANTILLA.name).eq('status', 'failed')
    .not('ref', 'like', '%:avisado').gte('created_at', new Date(Date.now() - 2 * 24 * 60 * MIN).toISOString()).limit(20)
  if (error) { console.error('[lukon-formulario] fallidos', error); return 0 }
  let n = 0
  for (const m of data ?? []) {
    const { data: mio } = await sb.from('whatsapp_messages').update({ ref: `${m.ref}:avisado` }).eq('id', m.id).eq('ref', m.ref).select('id')
    if (!mio?.length) continue
    const { data: l } = await sb.from('leads').select('name').eq('id', m.ref).maybeSingle()
    const tel = ult10(m.contact_wa_id)
    await notifySlack('lukon', {
      text: `Don Macario no pudo escribirle a ${slackEscape(l?.name ?? tel)}`,
      body: `${ALEX_SLACK} Llenó el formulario y Meta no entregó el mensaje. Contáctalo tú: +52 ${tel}`,
      button: { label: 'Escribirle por WhatsApp', url: `https://wa.me/52${tel}` },
    })
    n++
  }
  return n
}
