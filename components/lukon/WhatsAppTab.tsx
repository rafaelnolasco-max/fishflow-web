"use client";

// ─── LUKON · Bandeja de la línea de ventas ────────────────────────────────────
// Alex lee aquí lo que platica el asistente y contesta él mismo. Cuando escribe,
// el asistente se calla en esa plática hasta que lo vuelva a prender.
// Todo pasa por /api/lukon/whatsapp; se refresca cada 10 s.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { folioTxt, STATUS_LABEL, type Status } from "@/lib/installations";
import type { LukonTheme } from "./ProspectosTab";
import { CerrarVenta, MandarCobro, type Orden } from "./CerrarVenta";

interface Msg { id: string; direction: "inbound" | "outbound"; contact_wa_id: string; msg_type: string; body: string | null; status: string | null; sent_by: string | null; created_at: string }
interface Chat { wa_id: string; nombre: string | null; pausado: boolean; motivo: string | null; datos: Record<string, string> | null; orden: Orden | null; prospecto: { status: string | null } | null }
interface Linea { numero: string; nombre: string; bot_activo: boolean; links_pago: Record<string, string> | null }

const DIA = 864e5;
const MOTIVO: Record<string, string> = {
  agendar: "Listo para agendar", flotilla: "Flotilla", descuento: "Pide descuento", persona: "Quiere hablar contigo", llamada: "Quiere que le llames", fotos: "Pide fotos",
  queja: "Cliente con un problema", robo: "ROBO reportado", otro: "Duda para ti",
};
const DATOS: [string, string][] = [["vehiculo", "Vehículo"], ["zona", "Zona"], ["plan", "Plan"], ["dia", "Día"], ["llamada", "Llamarle"], ["pago", "Pago"]];

const fmtWa = (wa: string) => { const m = wa.match(/^521?(\d{2})(\d{4})(\d{4})$/); return m ? `${m[1]} ${m[2]} ${m[3]}` : `+${wa}`; };
const fmtHora = (iso: string) => {
  const d = new Date(iso);
  const hoy = new Date().toDateString() === d.toDateString();
  return d.toLocaleString("es-MX", hoy ? { hour: "numeric", minute: "2-digit" } : { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
};

export default function WhatsAppTab({ t, onToast }: { t: LukonTheme; onToast: (msg: string, ok: boolean) => void }) {
  const [linea, setLinea] = useState<Linea | null>(null);
  const [chats, setChats] = useState<Chat[]>([]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [estado, setEstado] = useState<"cargando" | "listo" | "error">("cargando");
  const [sel, setSel] = useState<string | null>(null);
  const [texto, setTexto] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [hoja, setHoja] = useState<"cerrar" | "cobrar" | null>(null);
  const [error, setError] = useState<string | null>(null); // se ve dentro de la hoja abierta
  const [ahora, setAhora] = useState(() => Date.now());
  const fin = useRef<HTMLDivElement>(null);

  const cargar = useCallback(async () => {
    try {
      const r = await fetch("/api/lukon/whatsapp", { cache: "no-store", signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error();
      const j = await r.json();
      setLinea(j.linea); setChats(j.chats ?? []); setMsgs(j.mensajes ?? []); setEstado("listo");
    } catch {
      setEstado((e) => (e === "listo" ? e : "error"));
    }
    setAhora(Date.now());
  }, []);

  useEffect(() => {
    cargar();
    const id = setInterval(cargar, 10000);
    return () => clearInterval(id);
  }, [cargar]);

  async function mandar(body: Record<string, unknown>, ok?: string) {
    setOcupado(true); setError(null);
    try {
      const r = await fetch("/api/lukon/whatsapp", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { const e = j.error ?? "No se pudo guardar"; setError(e); onToast(e, false); return false; }
      if (j.aviso) onToast(`${ok ?? "Guardado"}, pero el mensaje no salió: ${j.aviso}`, false);
      else if (ok) onToast(j.folio ? `${ok}: ${j.folio}` : ok, true);
      await cargar();
      return true;
    } catch {
      setError("Sin respuesta. Cierra y revisa la plática antes de volver a mandarlo.");
      onToast("Sin respuesta. Revisa la plática antes de volver a mandarlo.", false);
      await cargar();
      return false;
    } finally { setOcupado(false); }
  }

  const lista = useMemo(() => {
    const ultimo = new Map<string, Msg>(), entrada = new Map<string, number>();
    for (const m of msgs) {
      ultimo.set(m.contact_wa_id, m);
      if (m.direction === "inbound") entrada.set(m.contact_wa_id, new Date(m.created_at).getTime());
    }
    return chats.map((c) => {
      const u = ultimo.get(c.wa_id) ?? null;
      return { ...c, ultimo: u, entrada: entrada.get(c.wa_id) ?? 0, pendiente: (c.pausado || !linea?.bot_activo) && (u?.direction === "inbound" || !!c.motivo) };
    }).sort((a, b) => Number(b.pendiente) - Number(a.pendiente) ||
      (b.ultimo?.created_at ?? "").localeCompare(a.ultimo?.created_at ?? ""));
  }, [chats, msgs, linea]);

  const actual = lista.find((c) => c.wa_id === sel) ?? null;
  const venta = actual?.orden && actual.orden.status !== "cancelada" ? actual.orden : null;
  const hilo = useMemo(() => msgs.filter((m) => m.contact_wa_id === sel), [msgs, sel]);
  const abierta = !!actual?.entrada && ahora - actual.entrada < DIA;
  useEffect(() => { fin.current?.scrollIntoView({ block: "nearest" }); }, [sel, hilo.length]);

  async function enviar() {
    if (!sel || !texto.trim() || ocupado) return;
    if (await mandar({ accion: "enviar", wa: sel, texto })) setTexto("");
  }

  const caja: React.CSSProperties = { background: "#fff", border: `1px solid ${t.lineL}`, borderRadius: 16, overflow: "hidden", minWidth: 0 };
  const boton: React.CSSProperties = { border: `1.5px solid ${t.lineL}`, background: "#fff", color: t.ink, borderRadius: 10, padding: "9px 14px", minHeight: 44, fontFamily: t.fBody, fontWeight: 600, fontSize: 14, cursor: "pointer" };

  return (
    <div>
      <style>{`
        .lkw{ display:grid; grid-template-columns:300px minmax(0,1fr); gap:14px; align-items:start; }
        .lkw-volver{ display:none; }
        @media (max-width:760px){
          .lkw{ grid-template-columns:minmax(0,1fr); }
          .lkw[data-sel="1"] .lkw-lista, .lkw[data-sel="0"] .lkw-hilo{ display:none !important; }
          .lkw-volver{ display:inline-flex; align-items:center; }
        }
      `}</style>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap", marginBottom: 20 }}>
        <div>
          <h2 style={{ fontFamily: t.fDisplay, fontWeight: 400, fontSize: 44, lineHeight: 1, margin: 0, color: t.ink, textTransform: "uppercase" }}>WhatsApp</h2>
          {linea && <div style={{ fontSize: 14, color: t.mutedL, marginTop: 6 }}>Línea de ventas {linea.numero.replace(/^\+52 1? ?/, "")}</div>}
        </div>
        {linea && (
          <button disabled={ocupado} style={{ ...boton, background: linea.bot_activo ? "#E6F7EE" : "#FFF4E5", color: linea.bot_activo ? "#14713F" : "#8F4E10", borderColor: "transparent" }}
            onClick={() => mandar({ accion: "bot_linea", activo: !linea.bot_activo }, linea.bot_activo ? "Don Macario apagado: contestas tú" : "Don Macario prendido")}>
            {linea.bot_activo ? "Don Macario prendido · Apagar" : "Don Macario apagado · Prender"}
          </button>
        )}
      </div>

      {estado === "cargando" ? <p style={{ color: t.mutedL }}>Cargando pláticas…</p>
      : estado === "error" ? (
        <div style={{ ...caja, padding: 24, color: t.ink }}>No se pudieron cargar las pláticas. <button style={{ ...boton, marginLeft: 8 }} onClick={cargar}>Reintentar</button></div>
      ) : !lista.length ? (
        <div style={{ ...caja, borderStyle: "dashed", padding: "36px 20px", textAlign: "center", color: t.mutedL }}>
          {linea ? "Aún no escribe nadie a esta línea. Las pláticas aparecen aquí." : "La línea de ventas todavía no está conectada."}
        </div>
      ) : (
        <div className="lkw" data-sel={actual ? "1" : "0"}>
          <div className="lkw-lista" style={{ ...caja, maxHeight: 640, overflowY: "auto" }}>
            {lista.map((c) => (
              <button key={c.wa_id} onClick={() => { setSel(c.wa_id); setTexto(""); setHoja(null); }} style={{
                display: "block", width: "100%", textAlign: "left", padding: "12px 14px", border: "none", borderBottom: `1px solid ${t.lineL}`,
                background: sel === c.wa_id ? t.paper2 : "#fff", cursor: "pointer", fontFamily: t.fBody, color: t.ink,
              }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <b style={{ fontSize: 15, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.datos?.nombre || c.nombre || fmtWa(c.wa_id)}</b>
                  <span style={{ fontSize: 12, color: t.mutedL, whiteSpace: "nowrap" }}>{c.ultimo ? fmtHora(c.ultimo.created_at) : ""}</span>
                </div>
                <div style={{ fontSize: 13, color: t.mutedL, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginTop: 3 }}>
                  {c.ultimo?.direction === "outbound" ? (c.ultimo.sent_by === "bot" ? "Don Macario: " : "Tú: ") : ""}{c.ultimo?.body ?? ""}
                </div>
                {c.pendiente && <span style={{ display: "inline-block", marginTop: 7, fontSize: 12, fontWeight: 700, background: c.motivo === "robo" ? t.crimson : "#0062C4", color: "#fff", padding: "3px 9px", borderRadius: 99 }}>{MOTIVO[c.motivo ?? ""] ?? "Te toca contestar"}</span>}
              </button>
            ))}
          </div>

          <div className="lkw-hilo" style={{ ...caja, display: "flex", flexDirection: "column" }}>
            {!actual ? <div style={{ padding: 32, color: t.mutedL, textAlign: "center" }}>Elige una plática.</div> : (
              <>
                <div style={{ padding: "12px 14px", borderBottom: `1px solid ${t.lineL}`, display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                  <button className="lkw-volver" onClick={() => setSel(null)} style={{ ...boton, padding: "9px 12px" }}>‹ Pláticas</button>
                  <div style={{ flex: "1 1 140px", minWidth: 0 }}>
                    <b style={{ fontSize: 16, color: t.ink }}>{actual.datos?.nombre || actual.nombre || "Sin nombre"}</b>
                    <div style={{ fontSize: 13, color: t.mutedL }}>{fmtWa(actual.wa_id)}</div>
                  </div>
                  <button disabled={ocupado} style={boton}
                    onClick={() => mandar({ accion: "bot", wa: actual.wa_id, activo: actual.pausado }, actual.pausado ? "Don Macario vuelve a contestar aquí" : "Ahora contestas tú")}>
                    {actual.pausado ? "Devolver a Don Macario" : "Contestar yo"}
                  </button>
                </div>
                <div style={{ padding: "10px 14px", borderBottom: `1px solid ${t.lineL}`, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <a href={`tel:+52${actual.wa_id.slice(-10)}`} style={{ ...boton, display: "inline-flex", alignItems: "center", textDecoration: "none" }}>Llamar</a>
                  {!venta ? (
                    <button disabled={ocupado} onClick={() => { setError(null); setHoja("cerrar"); }} style={{ ...boton, background: "#0062C4", borderColor: "#0062C4", color: "#fff" }}>Cerrar venta</button>
                  ) : (
                    <>
                      <a href={`/app/lukon/?tab=instalaciones&orden=${venta.id}`} style={{ flex: "1 1 190px", minWidth: 0, color: t.ink, fontSize: 14, fontWeight: 600 }}>
                        {folioTxt(venta.folio)} · {STATUS_LABEL[venta.status as Status] ?? venta.status}{venta.scheduled_at ? ` · ${new Date(venta.scheduled_at).toLocaleString("es-MX", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : ""}
                      </a>
                      {actual.prospecto?.status === "ganado" ? <b style={{ color: "#14713F", fontSize: 14 }}>Pagada · Ganado</b> : (
                        <>
                          <button disabled={ocupado || !abierta} onClick={() => { setError(null); setHoja("cobrar"); }} style={{ ...boton, opacity: abierta ? 1 : 0.45 }}>Mandar cobro</button>
                          <button disabled={ocupado} onClick={() => mandar({ accion: "ganado", wa: actual.wa_id }, "Marcado como Ganado")} style={boton}>Ya pagó</button>
                        </>
                      )}
                    </>
                  )}
                </div>
                {DATOS.some(([k]) => actual.datos?.[k]) && (
                  <div style={{ padding: "10px 14px", background: t.paper, borderBottom: `1px solid ${t.lineL}`, fontSize: 13, color: t.ink, display: "flex", flexWrap: "wrap", gap: "4px 16px" }}>
                    {DATOS.filter(([k]) => actual.datos?.[k]).map(([k, n]) => <span key={k}><span style={{ color: t.mutedL }}>{n}:</span> <b>{actual.datos![k]}</b></span>)}
                  </div>
                )}
                <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8, height: 420, overflowY: "auto" }}>
                  {hilo.map((m) => {
                    const sale = m.direction === "outbound", mal = m.status === "failed";
                    return (
                      <div key={m.id} style={{ alignSelf: sale ? "flex-end" : "flex-start", maxWidth: "84%", background: sale ? t.paper2 : "#F2F4F7", color: t.ink, borderRadius: 12, padding: "9px 12px", fontSize: 14.5, lineHeight: 1.45, border: mal ? `1.5px solid ${t.crimson}` : "1.5px solid transparent" }}>
                        {sale && <div style={{ fontSize: 12, fontWeight: 700, color: "#0062C4", marginBottom: 2 }}>{m.sent_by === "bot" ? "Don Macario" : "LUKON"}</div>}
                        <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{m.body?.replace(/\*([^*\n]+)\*/g, "$1") ?? `[${m.msg_type}]`}</div>
                        <div style={{ fontSize: 12, color: mal ? t.crimson : t.mutedL, textAlign: "right", marginTop: 3 }}>{mal ? "No se entregó · " : m.status === "read" && sale ? "Leído · " : ""}{fmtHora(m.created_at)}</div>
                      </div>
                    );
                  })}
                  <div ref={fin} />
                </div>
                <div style={{ borderTop: `1px solid ${t.lineL}`, padding: 12 }}>
                  <div style={{ fontSize: 13, color: abierta ? t.mutedL : "#8F4E10", marginBottom: 8 }}>
                    {!abierta ? "Pasaron más de 24 h desde su último mensaje. Meta no deja escribirle hasta que él vuelva a hacerlo; puedes llamarle."
                      : actual.pausado || !linea?.bot_activo ? "Contestas tú. Don Macario no escribe aquí." : "Si escribes, Don Macario se calla en esta plática."}
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <textarea aria-label="Tu respuesta" value={texto} onChange={(e) => setTexto(e.target.value)} disabled={!abierta || ocupado} rows={2} placeholder="Escribe tu respuesta"
                      style={{ flex: 1, minWidth: 0, resize: "vertical", border: `1.5px solid ${t.lineL}`, borderRadius: 10, padding: "10px 12px", fontFamily: t.fBody, fontSize: 16, color: t.ink }} />
                    <button onClick={enviar} disabled={!abierta || ocupado || !texto.trim()}
                      style={{ ...boton, background: t.ink, color: "#fff", borderColor: t.ink, opacity: !abierta || ocupado || !texto.trim() ? 0.45 : 1 }}>{ocupado ? "…" : "Enviar"}</button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {actual && hoja === "cerrar" && (
        <CerrarVenta key={actual.wa_id} t={t} wa={actual.wa_id} nombre={actual.datos?.nombre || actual.nombre || ""} datos={actual.datos ?? {}}
          abierta={abierta} ocupado={ocupado} error={error} mandar={mandar} onCerrar={() => setHoja(null)} />
      )}
      {actual && venta && hoja === "cobrar" && (
        <MandarCobro key={actual.wa_id} t={t} wa={actual.wa_id} nombre={actual.datos?.nombre || actual.nombre || ""} servicio={venta.service}
          links={linea?.links_pago ?? {}} ocupado={ocupado} error={error} mandar={mandar} onCerrar={() => setHoja(null)} />
      )}
    </div>
  );
}
