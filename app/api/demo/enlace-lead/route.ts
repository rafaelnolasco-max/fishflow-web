import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { SENDERS, enlaceNotifyTo, ENLACE_DEFAULT_TO } from '@/lib/email'
import { emailUI, escHtml } from '@/lib/emailLayout'
import { corsHeaders, preflight } from '@/lib/cors'
import { revisarAntibot, logDescarte } from '@/lib/antibot'
import { notifySlack, slackEscape } from '@/lib/slack'

export const runtime = 'nodejs'

// La landing productiva vive en enlaceintegralseguros.com (otro proyecto de
// Vercel), así que esta ruta se llama cross-origin. Ver lib/cors.ts.
export async function OPTIONS(req: Request) {
  return preflight(req)
}

// Captura de leads de la landing de Enlace Integral Seguros (/demos/enlaceintegral).
// 1) Guarda el lead en Supabase (tabla `leads`, visible en /admin → Leads).
// 2) Envía aviso inmediato por Resend a Enlace y por Slack (#cli-enlace) a Rafa.
// Reutiliza la infraestructura existente; no requiere migración.

// client_id de Enlace Integral en la tabla `clients` (multi-tenant).
// Los leads de la landing quedan etiquetados a Enlace → Ivonne solo ve los suyos
// en /app/enlace, separados de los leads generales de FishFlow en /admin.
const ENLACE_CLIENT_ID = 'e8094119-0414-4d46-8506-6ee1a52e852c'

// Destinatarios del aviso (Rafa + Enlace). Centralizado en lib/email.ts —
// ver la nota ahí sobre por qué `contacto@...com.mx` no sirve.

const PLAN_LABEL: Record<string, string> = {
  ahorro: 'Ahorro para el retiro (OptiMaxx Plus)',
  vida: 'Protección de vida',
  gmm: 'Gastos médicos mayores',
  educacion: 'Ahorro educativo',
  auto: 'Seguro de auto',
}

/** Etiquetas legibles de la página /auto (uso del vehículo y vencimiento de su póliza actual). */
const AUTO_USO: Record<string, string> = {
  particular: 'Particular',
  plataforma: 'Plataforma (Uber, DiDi…)',
  trabajo: 'Trabajo / reparto',
}
const AUTO_VENCE: Record<string, string> = {
  este_mes: 'Este mes',
  '1-3_meses': 'En 1 a 3 meses',
  mas_3_meses: 'En más de 3 meses',
  sin_seguro: 'No tiene seguro',
}

/**
 * Horario de atención de Enlace, en CDMX (UTC-6 fijo, sin horario de verano —
 * ver lib/socialTargets.ts). Confirmado por Edna Cruz el 2026-08-27:
 * **lunes a viernes de 9:00 a 17:00. No se atiende sábado ni domingo.**
 * Devuelve la frase que se le promete al prospecto en el acuse de recibo.
 * Sin esto, quien llena el cuestionario un viernes a las 22:00 se queda en
 * silencio hasta el lunes y para entonces ya cotizó en otro lado.
 */
const CDMX_OFFSET_MS = -6 * 60 * 60 * 1000
const ABRE = 9
const CIERRA = 17
function siguienteContacto(nowUtc: Date = new Date()): string {
  const cdmx = new Date(nowUtc.getTime() + CDMX_OFFSET_MS)
  const dia = cdmx.getUTCDay()          // 0 = domingo, 6 = sábado
  const hora = cdmx.getUTCHours()

  if (dia === 0) return 'mañana lunes a partir de las 9:00 de la mañana'
  if (dia === 6) return 'el lunes a partir de las 9:00 de la mañana'
  if (hora < ABRE) return 'hoy mismo, a partir de las 9:00 de la mañana'
  if (hora < CIERRA) return 'dentro de la próxima hora'
  // Ya cerró, entre semana
  if (dia === 5) return 'el lunes a partir de las 9:00 de la mañana'
  return 'mañana a partir de las 9:00 de la mañana'
}

/** Acuse de recibo para el PROSPECTO. Confirma, fija expectativa y deja salida por WhatsApp. */
function prospectoHtml(d: { nombre: string; plan: string; cuando: string; wa: string; vehiculo?: string }) {
  const ui = emailUI('enlace')
  const primerNombre = d.nombre.trim().split(/\s+/)[0] || ''
  if (d.vehiculo) {
    return ui.layout({
      audiencia: 'externo',
      preheader: `Tu cotización de seguro de auto. Un asesor te contacta ${d.cuando}.`,
      titulo: `Recibimos tus datos${primerNombre ? ', ' + primerNombre : ''}`,
      cuerpo:
        ui.p('Gracias por mandarnos los datos de tu auto. Con ellos preparamos tu cotización de seguro con el respaldo de Allianz.') +
        ui.dato('Tu auto', d.vehiculo) +
        ui.p(
          `<strong>Un asesor te contacta ${escHtml(d.cuando)}</strong> para confirmar la versión de tu auto ` +
            'y darte tus opciones de cobertura, sin compromiso.'
        ) +
        ui.p('¿Prefieres adelantarlo? Escríbenos directo:') +
        ui.botones([{ texto: 'Hablar por WhatsApp', href: d.wa }]),
      nota:
        'Tus datos se usan únicamente para contactarte sobre tu solicitud. ' +
        'Si no deseas que te contactemos, responde este correo y lo damos de baja.',
    })
  }
  return ui.layout({
    audiencia: 'externo',
    preheader: `Tu plan recomendado: ${d.plan}. Un asesor te contacta ${d.cuando}.`,
    titulo: `Recibimos tus datos${primerNombre ? ', ' + primerNombre : ''}`,
    cuerpo:
      ui.p(
        'Gracias por tomarte el minuto para responder el cuestionario. Según tus respuestas, ' +
          'el plan que mejor se ajusta a lo que buscas es:'
      ) +
      ui.dato('Tu plan recomendado', d.plan) +
      ui.p(
        `<strong>Un asesor te contacta ${escHtml(d.cuando)}</strong> para explicarte las opciones ` +
          'sin compromiso y resolver tus dudas.'
      ) +
      ui.p('¿Prefieres adelantarlo? Escríbenos directo:') +
      ui.botones([{ texto: 'Hablar por WhatsApp', href: d.wa }]),
    nota:
      'Tus datos se usan únicamente para contactarte sobre tu solicitud. ' +
      'Si no deseas que te contactemos, responde este correo y lo damos de baja.',
  })
}

/** Aviso al equipo de Enlace (y Rafa). */
function adminHtml(d: Record<string, string>) {
  const ui = emailUI('enlace')
  const tel = String(d.whatsapp ?? '').replace(/\D/g, '')
  return ui.layout({
    audiencia: 'interno',
    preheader: `${d.repetido ? 'Lead repetido · ' : ''}${d.nombre} · ${d.plan}`,
    etiqueta: d.repetido ? 'Prospecto repetido' : d.vehiculo ? 'Nuevo prospecto · Seguro de auto' : 'Nuevo prospecto',
    titulo: d.repetido
      ? 'Un prospecto volvió a llenar el cuestionario'
      : 'Llegó un prospecto desde tu página',
    cuerpo:
      ui.tabla([
        ...(d.repetido ? ([['Aviso', d.repetido], ['Estado actual', d.estadoPrevio]] as [string, string][]) : []),
        ['Nombre', d.nombre],
        ['WhatsApp', d.whatsapp],
        ['Correo', d.email],
        ['Plan recomendado', d.plan],
        ...((d.vehiculo
          ? [['Auto', d.vehiculo], ['Código postal', d.cp], ['Edad de quien maneja', d.conductor],
             ['Uso', d.uso], ['Su seguro actual vence', d.vence]]
          : [['Objetivo', d.objetivo], ['Edad', d.edad], ['Dependientes', d.dependientes],
             ['Capacidad mensual', d.capacidad], ['Ocupación', d.ocupacion]]) as [string, string][]),
        ['Origen', d.origen],
      ]) +
      ui.botones([
        { texto: 'Escribirle por WhatsApp', href: tel ? `https://wa.me/52${tel}` : '' },
        { texto: 'Ver en el panel', href: 'https://www.fishflow.mx/app/enlace', estilo: 'secundario' },
      ]),
    nota: d.vehiculo
      ? 'Llegó desde la página de seguro de auto (enlaceintegralseguros.com/auto).'
      : 'Llegó desde el cuestionario de enlaceintegralseguros.com.',
  })
}


/** Ventana en la que un mismo correo o teléfono cuenta como el mismo prospecto. */
const DUP_DIAS = 30
const soloDigitos = (v: string) => v.replace(/\D/g, '')
const ult10 = (v: string) => soloDigitos(v).slice(-10)

export async function POST(req: Request) {
  const cors = corsHeaders(req.headers.get('origin'))
  try {
    const b = await req.json().catch(() => ({}))

    // Filtro antibot (ver lib/antibot.ts). Mismo tratamiento que en los
    // formularios de Mario: se responde como un alta buena y no se guarda ni
    // se manda nada. El CORS de arriba solo frena al navegador; un POST con
    // curl lo ignora y llegaba hasta el insert.
    const veredicto = revisarAntibot(req, b)
    if (!veredicto.ok) {
      logDescarte('demo/enlace-lead', veredicto.motivo, b.email)
      return NextResponse.json({ ok: true, cuando: siguienteContacto() }, { headers: cors })
    }
    const nombre = (b.nombre ?? '').toString().trim()
    const whatsapp = (b.whatsapp ?? '').toString().trim()
    const email = (b.email ?? '').toString().trim().toLowerCase()
    const segmento = (b.segmento ?? '').toString().trim()
    const plan = PLAN_LABEL[segmento] || (b.plan_recomendado ?? '').toString().trim() || '—'
    const objetivo = (b.objetivo ?? '').toString().trim()
    const edad = (b.edad ?? '').toString().trim()
    const dependientes = (b.dependientes ?? '').toString().trim()
    const capacidad = (b.capacidad ?? '').toString().trim()
    const ocupacion = (b.ocupacion ?? '').toString().trim()

    /* Página /auto: datos del vehículo. Se limpian de "·" porque el resumen
       guardado en `leads.problem` usa ese separador y el panel lo parte por ahí. */
    const limpio = (v: unknown, max = 60) => (v ?? '').toString().replace(/·/g, ' ').trim().slice(0, max)
    const esAuto = segmento === 'auto'
    const autoAnio = limpio(b.auto_anio, 10)
    const autoMarca = limpio(b.auto_marca, 40)
    const autoModelo = limpio(b.auto_modelo, 60)
    const autoCp = limpio(b.auto_cp, 5).replace(/\D/g, '')
    const autoUso = AUTO_USO[limpio(b.auto_uso, 20)] || limpio(b.auto_uso, 40)
    const autoVence = AUTO_VENCE[limpio(b.auto_vence, 20)] || limpio(b.auto_vence, 40)
    /* Edad de quien maneja: Enlace la necesita para cotizar (Edna, 4-dic-2026).
       Va en su propia clave "Conductor" y también dentro de "Uso", porque la
       tarjeta del panel y el correo de asignación ya muestran "Uso". */
    const autoEdad = limpio(b.auto_edad, 3).replace(/\D/g, '')
    const conductor = autoEdad ? `${autoEdad} años` : ''
    const vehiculo = esAuto ? [autoMarca, autoModelo, autoAnio].filter(Boolean).join(' ') : ''

    /* Atribucion. Los anuncios de la pauta mandan
         ?utm_source=facebook&utm_medium=paid&utm_campaign=lal1_sep2026&utm_content=<ppr|sat|tanda|universidad>
       y la landing los reenvia aqui. Sin esto no hay forma de separar un lead
       pagado de uno organico, y el costo por prospecto que se le reporta al
       cliente seria una adivinanza. Se recorta a 200 para que un query string
       inflado no ensucie la tabla. */
    const utm = (k: string) => {
      const v = (b[k] ?? '').toString().trim()
      return v ? v.slice(0, 200) : null
    }
    const utmSource = utm('utm_source')
    const utmMedium = utm('utm_medium')
    const utmCampaign = utm('utm_campaign')
    const utmContent = utm('utm_content')
    const utmTerm = utm('utm_term')
    const landingUrl = (b.landing_url ?? '').toString().trim().slice(0, 500) || null
    const referrer = (b.referrer ?? '').toString().trim().slice(0, 500) || null
    const origen = utmCampaign
      ? `${utmSource || 'desconocido'} / ${utmCampaign}${utmContent ? ' / ' + utmContent : ''}`
      : 'Organico (sin UTM)'

    if (!nombre || !whatsapp) {
      return NextResponse.json({ error: 'Falta nombre o WhatsApp.' }, { status: 400, headers: cors })
    }

    /* Se calcula UNA sola vez y se usa en dos lugares: el acuse por correo y
       la respuesta al navegador (la pantalla de gracias). Antes la landing
       decia "muy pronto" y el correo daba una hora concreta: si el prospecto
       entraba un viernes 22:00 leia dos promesas distintas. Una sola fuente. */
    const cuando = siguienteContacto()

    const resumen = (esAuto
      ? [
          '[Landing Enlace Integral · Auto]',
          `Plan: ${plan}`,
          `WhatsApp: ${whatsapp}`,
          'Objetivo: auto',
          `Auto: ${vehiculo}`,
          `CP: ${autoCp}`,
          `Conductor: ${conductor}`,
          `Uso: ${autoUso}${conductor ? ` (maneja: ${conductor})` : ''}`,
          `Vence: ${autoVence}`,
        ]
      : [
          '[Landing Enlace Integral]',
          `Plan: ${plan}`,
          `WhatsApp: ${whatsapp}`,
          `Objetivo: ${objetivo}`,
          `Edad: ${edad}`,
          `Dependientes: ${dependientes}`,
          `Capacidad: ${capacidad}`,
          `Ocupación: ${ocupacion}`,
        ]
    ).join(' · ')

    // 1) Guardar en Supabase (best-effort; no bloquea al usuario si falla).
    //    Antes de insertar se busca al mismo prospecto (correo real o teléfono,
    //    últimos 10 dígitos) en los últimos DUP_DIAS días. Si ya existe NO se
    //    crea otro lead: se anota el reenvío en `notes`, se conserva su estado
    //    y el aviso a Enlace sale marcado como "repetido". Sin esto, quien
    //    volvía a ver el anuncio y llenaba el formulario otra vez inflaba el
    //    conteo de leads (y el costo por prospecto real quedaba subestimado).
    let repetido: { id: string; status: string | null; veces: number } | null = null
    try {
      const supabase = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.SUPABASE_SERVICE_ROLE_KEY!
      )

      const desde = new Date(Date.now() - DUP_DIAS * 86400_000).toISOString()
      const correoReal = email && !email.endsWith('@enlace.local') ? email : ''
      const tel10 = ult10(whatsapp)
      const { data: recientes, error: errBusca } = await supabase
        .from('leads')
        .select('id, email, phone, status, notes')
        .eq('client_id', ENLACE_CLIENT_ID)
        .eq('source', 'enlace_landing')
        .gte('created_at', desde)
        .order('created_at', { ascending: true })
        .limit(1000)
      if (errBusca) console.error('[demo/enlace-lead] busqueda de duplicado error:', errBusca)

      const previo = (recientes ?? []).find(
        (r) =>
          (correoReal && (r.email ?? '').toLowerCase() === correoReal) ||
          (tel10.length === 10 && ult10(r.phone ?? '') === tel10)
      )

      if (previo) {
        const veces = ((previo.notes ?? '').match(/\[Reenvi[oó] #/g) ?? []).length + 1
        const stamp = new Date(Date.now() + CDMX_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ')
        const nota =
          `[Reenvió #${veces}] ${stamp} CDMX · WhatsApp: ${whatsapp} · Plan: ${plan}` +
          (utmContent ? ` · anuncio: ${utmContent}` : '')
        const { error: errUp } = await supabase
          .from('leads')
          .update({ notes: [previo.notes, nota].filter(Boolean).join('\n') })
          .eq('id', previo.id)
        if (errUp) console.error('[demo/enlace-lead] update de repetido error:', errUp)
        else repetido = { id: previo.id, status: previo.status ?? null, veces }
      } else {
        const { error } = await supabase.from('leads').insert({
          name: nombre,
          email: email || `wa-${whatsapp.replace(/\D/g, '')}@enlace.local`,
          // El WhatsApp tambien va en su propia columna. Antes solo vivia dentro
          // del texto de `problem`, asi que toda vista o export que leyera
          // `leads.phone` mostraba el prospecto sin telefono.
          phone: whatsapp || null,
          problem: resumen,
          ai_response: `Plan recomendado: ${plan}`,
          source: 'enlace_landing',
          client_id: ENLACE_CLIENT_ID,
          utm_source: utmSource,
          utm_medium: utmMedium,
          utm_campaign: utmCampaign,
          utm_content: utmContent,
          utm_term: utmTerm,
          landing_url: landingUrl,
          referrer: referrer,
        })
        if (error) console.error('[demo/enlace-lead] Supabase insert error:', error)
      }
    } catch (e) {
      console.error('[demo/enlace-lead] Supabase error:', e)
    }

    // 2) Aviso inmediato por correo
    const resendKey = process.env.RESEND_API_KEY
    if (resendKey) {
      const resend = new Resend(resendKey)
      const { error: mailErr } = await resend.emails.send({
        from: SENDERS.enlace,
        to: enlaceNotifyTo(),
        replyTo: email || undefined,
        subject: `${repetido ? 'Lead repetido' : 'Nuevo lead'} — ${nombre} · ${plan}`,
        html: adminHtml({
          nombre, whatsapp, email, plan, objetivo, edad, dependientes, capacidad, ocupacion, origen,
          vehiculo, cp: autoCp, conductor, uso: autoUso, vence: autoVence,
          repetido: repetido
            ? `Ya estaba registrado; es su envío #${repetido.veces + 1}. No se creó otro lead.`
            : '',
          estadoPrevio: repetido?.status ?? '',
        }),
      })
      if (mailErr) console.error('[demo/enlace-lead] email error:', mailErr)

      await notifySlack('enlace', {
        text: `${repetido ? 'Lead repetido' : 'Nuevo lead'} de Enlace — ${nombre}`,
        body: [
          `*Plan:* ${slackEscape(plan)}`,
          vehiculo
            ? `*Auto:* ${slackEscape(vehiculo)}${autoCp ? ' · CP ' + slackEscape(autoCp) : ''}${conductor ? ' · maneja ' + slackEscape(conductor) : ''}`
            : '',
          `*WhatsApp:* ${slackEscape(whatsapp || '—')}`,
          email ? `*Correo:* ${slackEscape(email)}` : '',
          origen ? `*Origen:* ${slackEscape(origen)}` : '',
          repetido ? `_Ya estaba registrado; es su envío #${repetido.veces + 1}._` : '',
        ].filter(Boolean).join('\n'),
        button: { label: 'Ver en el panel', url: 'https://www.fishflow.mx/app/enlace' },
      })

      // 3) Acuse de recibo al PROSPECTO. Solo si dejó correo — en el formulario
      //    es opcional, así que esto NO cubre a todos. Falla en silencio: si el
      //    acuse rebota, el lead ya quedó guardado y Enlace ya fue avisada.
      if (email && !repetido) {
        const wa = `https://wa.me/5215570475147?text=${encodeURIComponent(
          vehiculo
            ? `Hola, soy ${nombre}. Mandé los datos de mi auto (${vehiculo}) para cotizar el seguro.`
            : `Hola, soy ${nombre}. Acabo de llenar el cuestionario y me interesa el ${plan}.`
        )}`
        const { error: ackErr } = await resend.emails.send({
          from: SENDERS.enlace,
          to: email,
          replyTo: ENLACE_DEFAULT_TO,
          subject: vehiculo
            ? 'Recibimos los datos de tu auto — Enlace Integral Seguros'
            : 'Recibimos tus datos — Enlace Integral Seguros',
          html: prospectoHtml({ nombre, plan, cuando, wa, vehiculo }),
        })
        if (ackErr) console.error('[demo/enlace-lead] acuse al prospecto error:', ackErr)
      }
    } else {
      console.error('[demo/enlace-lead] RESEND_API_KEY no configurada')
    }

    return NextResponse.json({ ok: true, cuando }, { headers: cors })
  } catch (err: any) {
    console.error('[demo/enlace-lead] Error:', err?.message ?? err)
    return NextResponse.json({ error: 'Error al procesar.' }, { status: 500, headers: cors })
  }
}
