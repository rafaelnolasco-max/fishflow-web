import { NextResponse } from 'next/server'
import { withSlackAlert } from '@/lib/slack'
import { recordarPendientes } from '@/lib/lukonVentas'

export const runtime = 'nodejs'
export const maxDuration = 60

// Avisa a Alex (#cli-lukon) cuando un cliente lleva 15 min esperando que le
// conteste una persona, y otra vez antes de que se cierre la ventana de 24 h de
// Meta. Cron de Vercel cada 5 min; solo de 8 a 21 h de CDMX.
async function handler(req: Request) {
  const secret = process.env.CRON_SECRET
  if (secret && req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  }
  return NextResponse.json(await recordarPendientes())
}

export const GET = withSlackAlert('cron/lukon-ventas-espera', handler)
