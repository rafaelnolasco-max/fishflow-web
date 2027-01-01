"use client";

// ─── LUKON · Cierre desde la plática ──────────────────────────────────────────
// "Cerrar venta": crea la orden de instalación y confirma la cita al cliente.
// "Mandar cobro": envía el link de pago de LUKON; se recuerda uno por servicio.

import { useEffect, useRef, useState } from "react";
import { INSTALLERS, SERVICE_LABEL, type Service } from "@/lib/installations";
import { LUKON_EQUIPO_CON_IVA } from "@/lib/lukonPrecios";
import type { LukonTheme } from "./ProspectosTab";

export interface Orden { id: string; folio: number; status: string; service: Service; scheduled_at: string | null }
type Mandar = (body: Record<string, unknown>, ok?: string) => Promise<boolean>;

const servicioDe = (plan = ""): Service => /combo|total/i.test(plan) ? "gps_dashcam" : /dash|c[aá]mara/i.test(plan) ? "dashcam" : "gps";
const pesos = (n: number) => n.toLocaleString("es-MX", { style: "currency", currency: "MXN" });
const PRODUCTO: Record<Service, string> = { gps: "LUKON GPS", dashcam: "LUKON Dashcam", gps_dashcam: "el Combo LUKON (GPS + Dashcam)" };

function partirVehiculo(v = "") {
  const anio = v.match(/\b(19|20)\d{2}\b/)?.[0] ?? "";
  const resto = v.replace(anio, "").replace(/\s+/g, " ").trim().split(" ");
  return { marca: resto[0] ?? "", modelo: resto.slice(1).join(" "), anio };
}

function Hoja({ t, titulo, onCerrar, children }: { t: LukonTheme; titulo: string; onCerrar: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; d?.showModal(); return () => d?.close(); }, []);
  return (
    <dialog ref={ref} onCancel={(e) => { e.preventDefault(); onCerrar(); }} aria-label={titulo}
      style={{ border: "none", borderRadius: 18, padding: 0, width: "min(560px, calc(100vw - 24px))", maxHeight: "calc(100dvh - 24px)", margin: "auto", color: t.ink, fontFamily: t.fBody }}>
      <div style={{ padding: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 14 }}>
          <h3 style={{ margin: 0, fontSize: 21 }}>{titulo}</h3>
          <button onClick={onCerrar} style={{ border: "none", background: "none", fontSize: 15, fontWeight: 600, color: t.mutedL, minHeight: 44, cursor: "pointer" }}>Cancelar</button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

const estilos = (t: LukonTheme) => ({
  input: { width: "100%", boxSizing: "border-box", border: `1.5px solid ${t.lineL}`, borderRadius: 10, padding: "10px 12px", minHeight: 44, fontFamily: t.fBody, fontSize: 16, color: t.ink, background: "#fff" } as React.CSSProperties,
  label: { display: "grid", gap: 6, alignContent: "start", fontSize: 13.5, fontWeight: 600, color: t.ink, minWidth: 0 } as React.CSSProperties,
  dos: { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,200px),1fr))", gap: 12 } as React.CSSProperties,
  ok: { width: "100%", minHeight: 48, border: "none", borderRadius: 12, background: t.ink, color: "#fff", fontFamily: t.fBody, fontSize: 16, fontWeight: 700, cursor: "pointer", marginTop: 16 } as React.CSSProperties,
});

export function CerrarVenta({ t, wa, nombre, datos, abierta, ocupado, error, mandar, onCerrar }: {
  t: LukonTheme; wa: string; nombre: string; datos: Record<string, string>; abierta: boolean; ocupado: boolean; error: string | null; mandar: Mandar; onCerrar: () => void;
}) {
  const S = estilos(t);
  const v = partirVehiculo(datos.vehiculo);
  const [f, setF] = useState({
    customer_name: nombre, service: servicioDe(datos.plan) as string, vehicle_brand: v.marca, vehicle_model: v.modelo, vehicle_year: v.anio,
    address: "", scheduled_at: "", installer_no: "", customer_email: "", notes: "",
  });
  const [editado, setEditado] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  const fecha = f.scheduled_at ? new Date(f.scheduled_at) : null;
  const cuando = fecha && !isNaN(+fecha) ? `el ${fecha.toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long" })} a las ${fecha.toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit" })}` : "el [día y hora]";
  const sugerido = `Hola ${f.customer_name.trim().split(/\s+/)[0] || ""}, soy Alex, de LUKON. Tu instalación quedó confirmada para ${cuando}, en ${f.address.trim() || "[dirección]"}.\n\nInstalamos ${PRODUCTO[f.service as Service]} en tu ${[f.vehicle_brand, f.vehicle_model, f.vehicle_year].filter(Boolean).join(" ") || "vehículo"}. Pagas al terminar, con tarjeta o transferencia.\n\nSi necesitas cambiar algo, avísame por aquí.`;
  const mensaje = editado ?? sugerido;
  const listo = f.customer_name.trim() && f.address.trim() && fecha && !isNaN(+fecha);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (!listo || ocupado) return;
    if (await mandar({ accion: "cerrar", wa, orden: { ...f, scheduled_at: fecha!.toISOString() }, mensaje: abierta ? mensaje : "" }, "Orden de instalación creada")) onCerrar();
  }

  return (
    <Hoja t={t} titulo="Cerrar venta" onCerrar={onCerrar}>
      <form onSubmit={guardar} style={{ display: "grid", gap: 12 }}>
        {(datos.dia || datos.zona) && (
          <div style={{ background: t.paper2, borderRadius: 10, padding: "10px 12px", fontSize: 14 }}>
            En la plática dijo: <b>{[datos.dia, datos.zona].filter(Boolean).join(", en ")}</b>
          </div>
        )}
        <div style={S.dos}>
          <label style={S.label}>Cliente<input style={S.input} value={f.customer_name} onChange={set("customer_name")} required /></label>
          <label style={S.label}>Servicio<select style={S.input} value={f.service} onChange={set("service")}>{Object.entries(SERVICE_LABEL).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
          <label style={S.label}>Día y hora<input style={S.input} type="datetime-local" value={f.scheduled_at} onChange={set("scheduled_at")} required /></label>
          <label style={S.label}>Instalador<select style={S.input} value={f.installer_no} onChange={set("installer_no")}><option value="">Sin asignar</option>{INSTALLERS.map((n) => <option key={n} value={n}>Instalador {n}</option>)}</select></label>
        </div>
        <label style={S.label}>Dirección de la instalación<input style={S.input} value={f.address} onChange={set("address")} placeholder="Calle, número, colonia" required /></label>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 84px", gap: 12 }}>
          <label style={S.label}>Marca<input style={S.input} value={f.vehicle_brand} onChange={set("vehicle_brand")} /></label>
          <label style={S.label}>Modelo<input style={S.input} value={f.vehicle_model} onChange={set("vehicle_model")} /></label>
          <label style={S.label}>Año<input style={S.input} inputMode="numeric" value={f.vehicle_year} onChange={set("vehicle_year")} /></label>
        </div>
        <div style={S.dos}>
          <label style={S.label}>Correo, para su reporte (opcional)<input style={S.input} type="email" value={f.customer_email} onChange={set("customer_email")} /></label>
          <label style={S.label}>Notas (opcional)<input style={S.input} value={f.notes} onChange={set("notes")} /></label>
        </div>
        {abierta ? (
          <label style={S.label}>Mensaje que le llega al cliente
            <textarea style={{ ...S.input, fontSize: 15, lineHeight: 1.45 }} rows={8} value={mensaje} onChange={(e) => setEditado(e.target.value)} />
          </label>
        ) : <p style={{ margin: 0, fontSize: 14, color: "#8F4E10" }}>Pasaron más de 24 h desde su último mensaje: se crea la orden, pero hay que llamarle para confirmar.</p>}
        {error && <p role="alert" style={{ margin: 0, fontSize: 14.5, fontWeight: 600, color: "#B3261E" }}>{error}</p>}
        <button disabled={!listo || ocupado} style={{ ...S.ok, marginTop: 4, opacity: !listo || ocupado ? 0.45 : 1 }}>{ocupado ? "Guardando…" : abierta ? "Crear orden y confirmar al cliente" : "Crear orden"}</button>
      </form>
    </Hoja>
  );
}

export function MandarCobro({ t, wa, nombre, servicio, links, ocupado, error, mandar, onCerrar }: {
  t: LukonTheme; wa: string; nombre: string; servicio: Service; links: Record<string, string>; ocupado: boolean; error: string | null; mandar: Mandar; onCerrar: () => void;
}) {
  const S = estilos(t);
  const [link, setLink] = useState(links[servicio] ?? "");
  const [texto, setTexto] = useState<string | null>(null);
  const sugerido = `Gracias por tu confianza${nombre ? `, ${nombre.split(/\s+/)[0]}` : ""}. El total de ${PRODUCTO[servicio]} ya instalado es de ${pesos(LUKON_EQUIPO_CON_IVA[servicio])} con IVA. Puedes pagar con tarjeta aquí:`;
  const url = link.trim();
  const valido = /^https:\/\/\S+\.\S+$/.test(url);
  const mensaje = `${(texto ?? sugerido).trim()}\n${url}`;

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    if (!valido || ocupado) return;
    if (await mandar({ accion: "cobrar", wa, servicio, link: url, mensaje }, "Link de pago enviado")) onCerrar();
  }
  return (
    <Hoja t={t} titulo="Mandar cobro" onCerrar={onCerrar}>
      <form onSubmit={enviar} style={{ display: "grid", gap: 12 }}>
        <label style={S.label}>Link de pago de LUKON para {SERVICE_LABEL[servicio]}
          <input style={S.input} type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://buy.stripe.com/…" required />
        </label>
        <p style={{ margin: 0, fontSize: 14, color: t.mutedL }}>Revisa que el monto del link sea el mismo del mensaje. El link se guarda para la próxima venta de este servicio.</p>
        <label style={S.label}>Mensaje<textarea style={{ ...S.input, fontSize: 15, lineHeight: 1.45 }} rows={5} value={texto ?? sugerido} onChange={(e) => setTexto(e.target.value)} /></label>
        {error && <p role="alert" style={{ margin: 0, fontSize: 14.5, fontWeight: 600, color: "#B3261E" }}>{error}</p>}
        <button disabled={!valido || ocupado} style={{ ...S.ok, marginTop: 4, opacity: !valido || ocupado ? 0.45 : 1 }}>{ocupado ? "Enviando…" : "Enviar al cliente"}</button>
      </form>
    </Hoja>
  );
}
