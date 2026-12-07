/* DG AudioSound · demo FishFlow · lógica compartida (clasificación + cotizador) */
(function (w) {
  var KEY = 'dg_demo_leads_v1';

  var AREAS = {
    residencial: { nombre: 'Residencial Premium', apps: ['Cine en casa', 'Audio distribuido', 'Audio Hi-Fi', 'Family room', 'Home office', 'Terrazas y jardín'] },
    negocios: { nombre: 'Negocios y Experiencias', apps: ['Restaurante', 'Bar o antro', 'Cafetería', 'Gimnasio', 'Barbería', 'Retail / tienda', 'Clínica o consultorio'] },
    corporativo: { nombre: 'Corporativo e Institucional', apps: ['Sala de juntas', 'Oficinas', 'Auditorio', 'Hotel', 'Educación', 'Gobierno'] },
    eventos: { nombre: 'Eventos y Producción', apps: ['Sonido y DJ', 'Músicos y vocalistas', 'Podcast', 'Streaming', 'Cine independiente', 'Centro de culto'] }
  };

  /* Paquetes base de ejemplo por área (precios de ejemplo, Daniel define los reales) */
  var CATALOGO = {
    residencial: [
      ['Bocinas arquitectónicas in-ceiling (par)', 9800],
      ['Amplificador / receptor multizona', 18500],
      ['Streamer y control desde app', 7400],
      ['Cableado y accesorios de instalación', 3900]
    ],
    negocios: [
      ['Bocinas ambientales por zona (par)', 7600],
      ['Amplificador comercial de zonas', 14200],
      ['Procesador / control de volumen por zona', 9300],
      ['Cableado, soportería y accesorios', 4800]
    ],
    corporativo: [
      ['Pantalla profesional 75"', 32500],
      ['Barra de videoconferencia con cámara PTZ', 27900],
      ['Micrófonos de techo / mesa', 16400],
      ['Control y conectividad (HDMI / USB-C)', 8700]
    ],
    eventos: [
      ['Bocinas activas de escenario (par)', 21800],
      ['Mezcladora digital', 19500],
      ['Micrófonos inalámbricos (2 canales)', 11200],
      ['Cableado, stands y accesorios', 5200]
    ]
  };
  var MULT = { chico: 1, mediano: 1.9, grande: 3.6, nose: 1.4 };
  var DIAS = { chico: 1, mediano: 2, grande: 4, nose: 1 };
  var MARGEN = 0.30, TARIFA_DIA = 1500, IVA = 0.16;

  function money(n) { return '$' + Math.round(n).toLocaleString('es-MX') + ' MXN'; }

  function clasificar(l) {
    var p = l.presupuesto || '', t = l.tamano || '', a = l.area, app = (l.aplicacion || '').toLowerCase(), det = (l.detalles || '').toLowerCase();
    if (l.necesidad === 'instalacion') return { tipo: 'instalacion', etiqueta: 'Solo instalación', ruta: 'Isaac (técnico)', razon: 'Pide solo mano de obra: se manda directo a Isaac para que acuerde fecha con el cliente.' };
    var sucursales = /sucursal|cadena|varias|franquicia/.test(det);
    var grande = p === '150+' || t === 'grande' || sucursales || (a === 'corporativo' && /auditorio|hotel|gobierno/.test(app));
    if (grande) return { tipo: 'grande', etiqueta: 'Proyecto grande', ruta: 'Daniel (atención personal)', razon: (sucursales ? 'Varias sucursales' : p === '150+' ? 'Presupuesto mayor a $150 mil' : t === 'grande' ? 'Espacio grande' : 'Proyecto institucional') + ': te avisamos al instante para que lo atiendas tú.' };
    if (a === 'corporativo' || a === 'eventos' && t === 'mediano' || /auditorio|gimnasio/.test(app)) return { tipo: 'ingenieria', etiqueta: 'Requiere ingeniería', ruta: 'Proveedor (Dextra · Steven)', razon: 'Necesita diseño técnico: se pide la ingeniería al proveedor y el cliente recibe un estimado preliminar.' };
    return { tipo: 'estandar', etiqueta: 'Estándar', ruta: 'Automático', razon: 'Proyecto típico: se le responde solo con estimado preliminar; tú solo apruebas la cotización final.' };
  }

  function cotizar(l) {
    var base = CATALOGO[l.area] || CATALOGO.residencial, m = MULT[l.tamano] || 1, dias = DIAS[l.tamano] || 1;
    /* Escala por zonas: bocinas, micrófonos y cableado crecen con el tamaño; electrónica central solo en proyectos grandes */
    var porZona = /Bocinas|Micrófonos|Cableado|Pantalla/;
    var partidas = base.map(function (b) {
      var cant = porZona.test(b[0]) ? Math.max(1, Math.round(m)) : (l.tamano === 'grande' ? 2 : 1);
      return { desc: b[0], cant: cant, unit: Math.round(b[1] * (1 + MARGEN)) };
    });
    if (l.necesidad !== 'equipo') partidas.push({ desc: 'Instalación, configuración y pruebas (' + dias + ' día' + (dias > 1 ? 's' : '') + ')', cant: dias, unit: TARIFA_DIA });
    if (l.necesidad === 'instalacion') partidas = [{ desc: 'Instalación / acomodo técnico', cant: 1, unit: TARIFA_DIA }];
    var sub = partidas.reduce(function (s, p) { return s + p.cant * p.unit; }, 0);
    return { partidas: partidas, subtotal: sub, iva: sub * IVA, total: sub * (1 + IVA), min: sub * (1 + IVA) * 0.85, max: sub * (1 + IVA) * 1.2 };
  }

  function load() { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { return []; } }
  function save(arr) { try { localStorage.setItem(KEY, JSON.stringify(arr)); } catch (e) {} }
  function add(l) { var a = load(); a.unshift(l); save(a); return l; }
  function folio() { return 'DG-2026-' + String(Math.floor(Math.random() * 900) + 100); }

  w.DG = { AREAS: AREAS, clasificar: clasificar, cotizar: cotizar, money: money, load: load, save: save, add: add, folio: folio, KEY: KEY };
})(window);
