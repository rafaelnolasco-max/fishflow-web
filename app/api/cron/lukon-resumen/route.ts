import { NextResponse } from 'next/server'
import { withSlackAlert } from '@/lib/slack'
import { enviarResumen } from '@/lib/lukonResumen'

export const runtime = 'nodejs'
export const maxDuration = 60

// Resumen de pauta y WhatsApp de LUKON en #cli-lukon. Cron de Vercel, todos los
// días: 14:50 UTC (8:50 CDMX, mañana) y 00:50 UTC (18:50 CDMX, tarde).
async function handler(req: Request) {
  const secret = process.env.CRON_SECRET
  if (secret && req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  }
  // Por la hora, no por un parámetro: CDMX es UTC-6 todo el año.
  const hora = (new Date().getUTCHours() + 18) % 24
  const r = await enviarResumen(hora < 13 ? 'manana' : 'tarde')
  return NextResponse.json(r, { status: r.ok ? 200 : 500 })
}

export const GET = withSlackAlert('cron/lukon-resumen', handler)
