import { db } from '../db/index.js';
import { SESSIONS, marketDate, sessionOf, type SessionName } from './sessions.js';
import { normalizeSymbol } from './bars.js';

/**
 * Cuanto recorre cada sesion, dia a dia. Solo mercado: aqui no entran tus
 * operaciones.
 *
 * Contesta la pregunta de antes de operar -- "¿cuanto suele dar esta apertura,
 * y lo de hoy es mucho o poco?" -- y no la de despues.
 *
 * ------------------------------------------------------------------------
 * POR QUE NO SE PUEDE FILTRAR POR TEMPORALIDAD, AUNQUE SERIA LO LIMPIO
 * ------------------------------------------------------------------------
 *
 * La idea evidente es quedarse solo con las velas de quince minutos. No se
 * puede, y el motivo esta medido sobre una jornada real:
 *
 * `context_snapshots` tiene UNIQUE sobre `(ts, symbol, event)` y la ingesta
 * escribe con `INSERT OR IGNORE`. La temporalidad NO esta en esa clave. El
 * indicador manda el cierre de M5, M15, M30 y H1 del mismo simbolo a la misma
 * hora, asi que de las cuatro se guarda UNA -- la primera que llegue -- y las
 * otras se tiran en silencio.
 *
 * En la jornada del 24 de noviembre de 2026: de 1.446 velas de M15 del fichero
 * sobreviven 30. Filtrando por 900 segundos esta pantalla veria el 2% del dia.
 *
 * Lo que SI aguanta es el conjunto. Las velas guardadas, sea cual sea su
 * temporalidad, cubren 277 huecos de cinco minutos de los 276 que tiene una
 * jornada de 23 horas: el dia entero. Asi que el rango se calcula con todas.
 *
 * ------------------------------------------------------------------------
 * LA TRAMPA DE MEZCLARLAS, Y COMO SE EVITA
 * ------------------------------------------------------------------------
 *
 * Una vela de una hora que empieza a las 13:00 abarca hasta las 14:00. Las
 * 13:00 caen fuera de sesion y las 13:30 son NY PM, asi que esa vela pertenece
 * a dos sitios y sus extremos se atribuirian al primero. Eso es movimiento de
 * una sesion contado en otra.
 *
 * Regla: una vela cuenta SOLO si cabe entera dentro de la misma sesion y de la
 * misma jornada. Las que se salen se descartan, y no se pierde casi nada,
 * porque los minutos que cubrian suelen tener ademas sus velas de cinco.
 *
 * Y por eso la cobertura se mide en HUECOS DE CINCO MINUTOS cubiertos y no en
 * numero de velas: con las temporalidades mezcladas, "12 velas" no dice si la
 * sesion esta entera, y "36 de 36 huecos" si.
 *
 * ------------------------------------------------------------------------
 * UN SOLO CONTRATO POR JORNADA
 * ------------------------------------------------------------------------
 *
 * En los dias de rolo conviven dos contratos (MNQZ26 y el siguiente) y sus
 * precios se separan por el diferencial del rolo. Juntar los dos en un mismo
 * rango daria un dia gigante que no ocurrio. Por eso cada jornada usa el
 * simbolo con mas velas ese dia y descarta el otro.
 */

/**
 * La rejilla con la que se mide la cobertura: cinco minutos.
 *
 * Es la vela mas corta que manda el indicador, asi que es la resolucion real
 * de lo guardado. Contar huecos de cinco minutos funciona con cualquier mezcla
 * de temporalidades; contar velas, no.
 */
export const HUECO_MS = 300_000;

/**
 * Tramos de cinco minutos de una jornada entera de futuros.
 *
 * 23 horas: de las 18:00 de Nueva York a las 17:00 del dia siguiente, con la
 * hora de pausa del CME fuera.
 */
export const HUECOS_JORNADA = 276;

/** Las cinco killzones mas lo que pasa fuera de ellas. */
export const FILAS: Array<SessionName> = [...SESSIONS.map((s) => s.name), 'OUTSIDE'];

export interface SesionDelDia {
  /** Recorrido en ticks. Null si no hay ni una vela: no es lo mismo que cero. */
  ticks: number | null;
  /** Huecos de cinco minutos con datos. Ver la cabecera: no se cuentan velas. */
  cubierto: number;
  /** Huecos que tendria la sesion completa. Null en FUERA, que no es ventana fija. */
  esperados: number | null;
  /** Que parte del recorrido total de la jornada se hizo aqui. */
  pct: number | null;
}

export interface DiaApertura {
  /** Jornada de MERCADO, con el corte a las 18:00 de Nueva York. */
  dia: string;
  simbolo: string;
  /** Rango de la jornada entera, en ticks. */
  ticks: number;
  /** Huecos de cinco minutos con datos en toda la jornada. 276 es un dia entero. */
  cubierto: number;
  /** Suma de los recorridos de las seis filas. NO es el rango del dia. */
  suma: number;
  sesiones: Record<string, SesionDelDia>;
}

export interface ResumenSesion {
  nombre: SessionName;
  /** Dias con al menos una vela en esta sesion. */
  dias: number;
  /** El recorrido de la sesion tipica. Mediana, no promedio. */
  mediana: number | null;
  /** Lo que solo supera una de cada seis sesiones. */
  p85: number | null;
  /** Reparto tipico: que parte de la jornada se lleva, en el dia mediano. */
  pctMediano: number | null;
  /**
   * Jornadas con datos de esta sesion que se DESCARTARON por estar a medio
   * grabar. No entran en la mediana: un recorrido medido sobre media sesion
   * la tiraria hacia abajo.
   */
  incompletos: number;
}

export interface VistaAperturas {
  dias: DiaApertura[];
  resumen: ResumenSesion[];
  tickSize: number;
  desde: string | null;
  hasta: string | null;
  /** Velas que se descartaron por ser de un contrato que no manda ese dia. */
  descartadasPorRolo: number;
}

/**
 * La vela del grafico de contexto: MEDIA HORA.
 *
 * No son quince minutos, y el motivo esta medido sobre una jornada real. Con
 * las temporalidades mezcladas en la base, reconstruir ventanas de 15 min deja
 * el 95% de las ventanas pero solo el 75% de ellas con los quince minutos
 * enteros: una de cada cuatro velas tendria el maximo y el minimo sacados de
 * parte del rato, y saldrian mas cortas de lo que fueron.
 *
 * A media hora: 94% de las ventanas y el 98% de ellas completas. Una de cada
 * cincuenta a medias en vez de una de cada cuatro.
 *
 * Para mirar de donde venia el movimiento en tres dias, media hora sobra. Y la
 * tabla de arriba sigue midiendo con TODAS las velas, asi que los ticks de
 * cada sesion no dependen de esta eleccion.
 */
export const VELA_GRAFICO_MS = 1_800_000;

export interface VelaGrafico {
  ts: number;
  o: number;
  h: number;
  l: number;
  c: number;
  /** False si la media hora no esta cubierta entera: su rango sale corto. */
  completa: boolean;
}

export interface FranjaSesion {
  nombre: SessionName;
  /** Primer y ultimo instante de la sesion dentro de lo que se dibuja. */
  desde: number;
  hasta: number;
}

export interface GraficoAperturas {
  /** La jornada del medio. Las otras dos son el contexto. */
  dia: string;
  dias: string[];
  simbolo: string;
  /** Minutos por vela con los que se construyo. */
  velaMin: number;
  velas: VelaGrafico[];
  franjas: FranjaSesion[];
  /** Velas cuyo rango sale corto por falta de datos. */
  parciales: number;
}

/** Mediana e interpolacion lineal, la misma que usa el indicador. */
function percentil(ordenados: number[], p: number): number | null {
  if (ordenados.length === 0) return null;
  if (ordenados.length === 1) return ordenados[0] as number;

  const pos = (ordenados.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = ordenados[lo] as number;
  if (lo === hi) return a;
  const b = ordenados[hi] as number;
  return a + (b - a) * (pos - lo);
}

/** Cuantos huecos de cinco minutos tiene la ventana de una sesion. */
function huecosEsperados(nombre: SessionName): number | null {
  const s = SESSIONS.find((x) => x.name === nombre);
  if (!s) return null; // FUERA no es una ventana fija.
  return Math.round(((s.to - s.from) * 3600_000) / HUECO_MS);
}

interface Vela {
  ts: number;
  /** Duracion en ms. Decide si la vela cabe entera dentro de una sesion. */
  dur: number;
  symbol: string;
  h: number;
  l: number;
  tick: number | null;
}

/**
 * Recorrido por sesion y por jornada.
 *
 * @param desde  Jornada minima (YYYY-MM-DD). Sin ella, toda la historia.
 */
interface Jornada {
  dia: DiaApertura;
  /** Velas tiradas por ser de un vencimiento que no manda ese dia. */
  descartadas: number;
  tickSize: number;
}

/** Las velas de una jornada, ya agrupadas, convertidas en su fila de la tabla. */
function construirJornada(dia: string, velas: Vela[]): Jornada {
  // Un solo contrato por jornada: el que mas velas trae.
  const cuenta = new Map<string, number>();
  for (const v of velas) cuenta.set(v.symbol, (cuenta.get(v.symbol) ?? 0) + 1);

  let simbolo = '';
  let mejor = -1;
  for (const [s, n] of cuenta) if (n > mejor) { mejor = n; simbolo = s; }

  const delDia = velas.filter((v) => v.symbol === simbolo);
  const descartadas = velas.length - delDia.length;

  const tick = delDia.find((v) => typeof v.tick === 'number' && v.tick > 0)?.tick;
  const tickSize = typeof tick === 'number' && tick > 0 ? tick : 0.25;
  const enTicks = (x: number) => Math.round(x / tickSize);

  // Extremos de cada sesion y de la jornada.
  //
  // Los huecos se guardan en un Set porque las velas se solapan: la de M5 de
  // las 10:00 y la de M30 de las 10:00 cubren los mismos cinco minutos, y
  // sumandolos la cobertura pasaria del 100% sin tener mas dia.
  const ext = new Map<SessionName, { h: number; l: number; huecos: Set<number> }>();
  const huecosDia = new Set<number>();
  let diaH = -Infinity;
  let diaL = Infinity;

  for (const v of delDia) {
    // El rango de la jornada se queda con TODAS las velas: el maximo del dia
    // es el maximo, caiga la vela donde caiga.
    if (v.h > diaH) diaH = v.h;
    if (v.l < diaL) diaL = v.l;

    const fin = v.ts + v.dur - 1;

    // Que quepa entera. Una vela a caballo entre dos sesiones llevaria el
    // movimiento de una a la otra, y una a caballo entre dos jornadas se
    // llevaria el de ayer al dia de hoy.
    const s = sessionOf(v.ts);
    if (sessionOf(fin) !== s || marketDate(fin) !== dia) continue;

    const e = ext.get(s);
    const destino = e ?? { h: v.h, l: v.l, huecos: new Set<number>() };
    if (!e) ext.set(s, destino);

    if (v.h > destino.h) destino.h = v.h;
    if (v.l < destino.l) destino.l = v.l;

    for (let t = v.ts; t <= fin; t += HUECO_MS) {
      const hueco = Math.floor(t / HUECO_MS);
      destino.huecos.add(hueco);
      huecosDia.add(hueco);
    }
  }

  // La suma de los recorridos, que es el reparto que se pinta. NO es el rango
  // del dia: una sesion puede recorrer mucho sin ensanchar la jornada, asi
  // que la suma sale bastante mayor. Las dos cifras van a pantalla.
  let suma = 0;
  for (const [, e] of ext) suma += enTicks(e.h - e.l);

  const sesiones: Record<string, SesionDelDia> = {};

  for (const nombre of FILAS) {
    const e = ext.get(nombre);
    const esperados = huecosEsperados(nombre);

    if (!e) {
      sesiones[nombre] = { ticks: null, cubierto: 0, esperados, pct: null };
      continue;
    }

    const ticks = enTicks(e.h - e.l);
    sesiones[nombre] = {
      ticks,
      cubierto: e.huecos.size,
      esperados,
      pct: suma > 0 ? Number(((ticks / suma) * 100).toFixed(1)) : null,
    };
  }

  return {
    dia: {
      dia,
      simbolo,
      ticks: enTicks(diaH - diaL),
      cubierto: huecosDia.size,
      suma,
      sesiones,
    },
    descartadas,
    tickSize,
  };
}

/** Una fila cruda de `context_snapshots`, ya con los campos extraidos. */
interface FilaCruda {
  ts: number;
  symbol: string;
  segs: number | null;
  h: number | null;
  l: number | null;
  tick: number | null;
}

const CAMPOS = `ts, symbol,
        json_extract(payload, '$.barSeconds')   AS segs,
        json_extract(payload, '$.bar.h')        AS h,
        json_extract(payload, '$.bar.l')        AS l,
        json_extract(payload, '$.bar.tickSize') AS tick`;

function agruparPorJornada(filas: FilaCruda[]): Map<string, Vela[]> {
  const porDia = new Map<string, Vela[]>();

  for (const f of filas) {
    if (typeof f.h !== 'number' || typeof f.l !== 'number') continue;

    // Sin temporalidad declarada se asume la mas corta: suponer una vela larga
    // la haria cruzar fronteras que a lo mejor no cruza, y se descartaria sola.
    const dur = typeof f.segs === 'number' && f.segs > 0 ? f.segs * 1000 : HUECO_MS;
    const dia = marketDate(f.ts);

    const v: Vela = { ts: f.ts, dur, symbol: normalizeSymbol(f.symbol), h: f.h, l: f.l, tick: f.tick };
    const lista = porDia.get(dia);
    if (lista) lista.push(v);
    else porDia.set(dia, [v]);
  }

  return porDia;
}

/**
 * CACHE INCREMENTAL. La razon esta medida.
 *
 * Recalcularlo todo en cada peticion cuesta 1,1 s con dos anios de historia:
 * 549 ms de `json_extract` sobre 138.000 filas, 274 ms de `marketDate` y
 * `sessionOf`, y el resto en agrupar y ordenar. Y la respuesta son 0,23 MB, o
 * sea que el peso NO esta en lo que viaja al navegador sino en el escaneo.
 *
 * Una cache normal tampoco bastaria: con `AUTO_INGEST` entrando cada quince
 * segundos mientras se opera, se invalidaria sola casi siempre y volveriamos
 * al segundo largo cada vez.
 *
 * Por eso la cache es POR JORNADA y se refresca solo lo que cambio. Una
 * jornada pasada no se mueve nunca: en cuanto esta calculada, lo esta para
 * siempre. Lo unico que se recalcula al llegar velas nuevas son el dia de hoy
 * y, en el cambio de jornada, el de ayer.
 */
let cache: { maxId: number; jornadas: Map<string, Jornada> } | null = null;

/** Para las pruebas: la siguiente llamada recalcula todo. */
export function olvidarCacheAperturas(): void {
  cache = null;
}

function jornadasAlDia(): Map<string, Jornada> {
  const target = db();

  const fila = target
    .prepare("SELECT MAX(id) AS maxId FROM context_snapshots WHERE event = 'bar_close'")
    .get() as { maxId: number | null };
  const maxId = fila?.maxId ?? 0;

  if (cache && cache.maxId === maxId) return cache.jornadas;

  // Primera vez, o la base encogio (un `force` que borro y reimporto): se
  // calcula entero. Comparar con `<` y no con `!==` para el caso de encoger:
  // si la base tiene MENOS ids que la cache, lo de la cache ya no vale.
  if (!cache || maxId < cache.maxId) {
    const filas = target
      .prepare(`SELECT ${CAMPOS} FROM context_snapshots WHERE event = 'bar_close' ORDER BY ts`)
      .all() as FilaCruda[];

    const jornadas = new Map<string, Jornada>();
    for (const [dia, velas] of agruparPorJornada(filas)) jornadas.set(dia, construirJornada(dia, velas));

    cache = { maxId, jornadas };
    return jornadas;
  }

  // Incremental: que jornadas toca lo nuevo. Se piden solo los `ts` de las
  // filas nuevas, sin extraer el JSON, que es lo caro.
  const nuevas = target
    .prepare("SELECT ts FROM context_snapshots WHERE event = 'bar_close' AND id > ?")
    .all(cache.maxId) as Array<{ ts: number }>;

  const tocadas = new Set<string>();
  for (const n of nuevas) tocadas.add(marketDate(n.ts));

  if (tocadas.size > 0) {
    // Se releen las velas de esas jornadas por rango de `ts`. El rango se
    // abre un dia a cada lado porque la jornada de mercado no coincide con el
    // dia natural: la del martes empieza el lunes a las 18:00 de Nueva York.
    const diasOrdenados = [...tocadas].sort();
    const primero = Date.parse((diasOrdenados[0] as string) + 'T00:00:00Z') - 2 * 86_400_000;
    const ultimo = Date.parse((diasOrdenados[diasOrdenados.length - 1] as string) + 'T00:00:00Z') + 2 * 86_400_000;

    const filas = target
      .prepare(`SELECT ${CAMPOS} FROM context_snapshots WHERE event = 'bar_close' AND ts >= ? AND ts <= ? ORDER BY ts`)
      .all(primero, ultimo) as FilaCruda[];

    const porDia = agruparPorJornada(filas);
    for (const dia of tocadas) {
      const velas = porDia.get(dia);
      if (velas) cache.jornadas.set(dia, construirJornada(dia, velas));
      else cache.jornadas.delete(dia);
    }
  }

  cache.maxId = maxId;
  return cache.jornadas;
}

export function vistaAperturas(desde?: string): VistaAperturas {
  const jornadas = jornadasAlDia();

  const porSesion = new Map<SessionName, number[]>();
  const pctPorSesion = new Map<SessionName, number[]>();
  const incompletos = new Map<SessionName, number>();
  let tickSize = 0.25;
  let descartadasPorRolo = 0;

  const dias: DiaApertura[] = [];

  for (const clave of [...jornadas.keys()].sort()) {
    if (desde && clave < desde) continue;

    const j = jornadas.get(clave) as Jornada;
    dias.push(j.dia);
    descartadasPorRolo += j.descartadas;
    tickSize = j.tickSize;

    for (const nombre of FILAS) {
      const s = j.dia.sesiones[nombre];
      if (!s || s.ticks === null) continue;

      // UNA SESION A MEDIO GRABAR NO ENTRA EN SU PROPIA MEDIANA.
      //
      // Esto estaba mal y se notaba al comparar con el indicador. El diario
      // solo tiene velas mientras Quantower esta abierto, asi que una jornada
      // en la que se cerro a media noche deja ASIA con veinte de sus cuarenta
      // y ocho tramos. El recorrido de esos veinte minutos es, por fuerza,
      // menor que el de la sesion entera: no es que el mercado se moviera
      // poco, es que no se miro.
      //
      // Metiendo esas medias sesiones en la mediana, el "normal" sale bajo y
      // el uso sale inflado. Con los datos de diciembre de 2026, el normal de
      // ASIA daba 660 ticks aqui y unos 1.160 en el indicador -- casi el
      // doble -- y toda la diferencia era esto.
      //
      // El 90% y no el 100%: pedir la sesion perfecta descartaria dias buenos
      // por un hueco de cinco minutos en la reconexion del proveedor.
      const completa = s.esperados === null
        // FUERA no tiene ventana fija, asi que se juzga por la jornada entera.
        ? j.dia.cubierto >= HUECOS_JORNADA * 0.9
        : s.cubierto >= s.esperados * 0.9;

      if (!completa) {
        incompletos.set(nombre, (incompletos.get(nombre) ?? 0) + 1);
        continue;
      }

      const acum = porSesion.get(nombre);
      if (acum) acum.push(s.ticks); else porSesion.set(nombre, [s.ticks]);

      if (s.pct !== null) {
        const ap = pctPorSesion.get(nombre);
        if (ap) ap.push(s.pct); else pctPorSesion.set(nombre, [s.pct]);
      }
    }
  }

  const resumen: ResumenSesion[] = FILAS.map((nombre) => {
    const xs = [...(porSesion.get(nombre) ?? [])].sort((a, b) => a - b);
    const ps = [...(pctPorSesion.get(nombre) ?? [])].sort((a, b) => a - b);
    const med = percentil(xs, 0.5);
    const p85 = percentil(xs, 0.85);
    const pm = percentil(ps, 0.5);

    return {
      nombre,
      dias: xs.length,
      mediana: med === null ? null : Math.round(med),
      p85: p85 === null ? null : Math.round(p85),
      pctMediano: pm === null ? null : Number(pm.toFixed(1)),
      incompletos: incompletos.get(nombre) ?? 0,
    };
  });

  return {
    dias,
    resumen,
    tickSize,
    desde: dias.length > 0 ? (dias[0] as DiaApertura).dia : null,
    hasta: dias.length > 0 ? (dias[dias.length - 1] as DiaApertura).dia : null,
    descartadasPorRolo,
  };
}

/**
 * Velas de media hora de la jornada pedida, con la anterior y la siguiente.
 *
 * Tres jornadas y no una porque la pregunta no es "cuanto se movio" -- eso ya
 * lo dice la tabla -- sino DE DONDE VENIA. Una sesion de 1.800 ticks significa
 * una cosa despues de dos dias planos y otra muy distinta despues de dos dias
 * igual de anchos.
 *
 * Las jornadas vecinas salen de lo que hay guardado, no del calendario: si el
 * dia anterior fue festivo y no hay velas, se coge el anterior con datos. Un
 * hueco en blanco a la izquierda no dice nada; el dia que de verdad precedio,
 * si.
 */
export function graficoAperturas(dia: string, velaMs = VELA_GRAFICO_MS): GraficoAperturas | null {
  const target = db();

  const filas = target
    .prepare(
      `SELECT ts, symbol,
              json_extract(payload, '$.barSeconds')   AS segs,
              json_extract(payload, '$.bar.o')        AS o,
              json_extract(payload, '$.bar.h')        AS h,
              json_extract(payload, '$.bar.l')        AS l,
              json_extract(payload, '$.bar.c')        AS c
         FROM context_snapshots
        WHERE event = 'bar_close'
        ORDER BY ts`,
    )
    .all() as Array<{
    ts: number;
    symbol: string;
    segs: number | null;
    o: number | null;
    h: number | null;
    l: number | null;
    c: number | null;
  }>;

  // Que jornadas hay, para elegir vecinas con datos en vez de fechas vacias.
  const porDia = new Map<string, typeof filas>();
  for (const f of filas) {
    if (typeof f.h !== 'number' || typeof f.l !== 'number') continue;
    const d = marketDate(f.ts);
    const lista = porDia.get(d);
    if (lista) lista.push(f);
    else porDia.set(d, [f]);
  }

  const conDatos = [...porDia.keys()].sort();
  const i = conDatos.indexOf(dia);
  if (i < 0) return null;

  const tres = conDatos.slice(Math.max(0, i - 1), i + 2);

  // Un solo contrato, el que mas velas trae en la jornada del medio: en un
  // grafico de tres dias, mezclar dos vencimientos pintaria un salto vertical
  // del tamanio del diferencial del rolo que nunca ocurrio.
  const cuenta = new Map<string, number>();
  for (const f of porDia.get(dia) ?? []) {
    const s = normalizeSymbol(f.symbol);
    cuenta.set(s, (cuenta.get(s) ?? 0) + 1);
  }
  let simbolo = '';
  let mejor = -1;
  for (const [s, n] of cuenta) if (n > mejor) { mejor = n; simbolo = s; }

  // Las velas que caben ENTERAS en su media hora. Misma regla que la tabla:
  // una vela a caballo llevaria movimiento de una ventana a la otra.
  const ventanas = new Map<number, { o: number; c: number; h: number; l: number; huecos: Set<number>; primera: number; ultima: number }>();

  for (const d of tres) {
    for (const f of porDia.get(d) ?? []) {
      if (normalizeSymbol(f.symbol) !== simbolo) continue;
      if (typeof f.o !== 'number' || typeof f.c !== 'number') continue;

      const dur = typeof f.segs === 'number' && f.segs > 0 ? f.segs * 1000 : HUECO_MS;
      const ini = Math.floor(f.ts / velaMs) * velaMs;
      if (f.ts + dur > ini + velaMs) continue;

      const v = ventanas.get(ini);
      if (!v) {
        ventanas.set(ini, {
          o: f.o, c: f.c, h: f.h as number, l: f.l as number,
          huecos: new Set(), primera: f.ts, ultima: f.ts,
        });
      } else {
        if ((f.h as number) > v.h) v.h = f.h as number;
        if ((f.l as number) < v.l) v.l = f.l as number;
        // La apertura es la de la vela mas temprana y el cierre el de la mas
        // tardia. Sin esto, el cuerpo de la vela saldria del orden de lectura
        // de la base en vez de del orden del reloj.
        if (f.ts < v.primera) { v.primera = f.ts; v.o = f.o; }
        if (f.ts > v.ultima) { v.ultima = f.ts; v.c = f.c; }
      }

      const w = ventanas.get(ini) as NonNullable<ReturnType<typeof ventanas.get>>;
      for (let t = f.ts; t < f.ts + dur; t += HUECO_MS) w.huecos.add(Math.floor(t / HUECO_MS));
    }
  }

  const necesarios = velaMs / HUECO_MS;
  let parciales = 0;

  const velas: VelaGrafico[] = [...ventanas.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ts, v]) => {
      const completa = v.huecos.size >= necesarios;
      if (!completa) parciales++;
      return { ts, o: v.o, h: v.h, l: v.l, c: v.c, completa };
    });

  // Las franjas de sesion que caen dentro de lo dibujado, para las cajas.
  const franjas: FranjaSesion[] = [];
  let actual: { nombre: SessionName; desde: number; hasta: number } | null = null;

  for (const v of velas) {
    const s = sessionOf(v.ts);
    if (s === 'OUTSIDE') { if (actual) { franjas.push(actual); actual = null; } continue; }
    if (actual && actual.nombre === s) actual.hasta = v.ts;
    else {
      if (actual) franjas.push(actual);
      actual = { nombre: s, desde: v.ts, hasta: v.ts };
    }
  }
  if (actual) franjas.push(actual);

  return { dia, dias: tres, simbolo, velaMin: Math.round(velaMs / 60_000), velas, franjas, parciales };
}

// --- Ajustes de la pestana --------------------------------------------------

/**
 * Lo que cada quien quiere ver en Aperturas.
 *
 * Vive en `meta`, como el resto de ajustes del diario, y NO en el navegador:
 * el proyecto se comparte entre ordenadores y un ajuste guardado en el
 * localStorage de uno no existe en el otro.
 */
export interface AjustesAperturas {
  /** Que sesiones se pintan. Las demas siguen contando, solo no se ensenian. */
  sesiones: SessionName[];
  /** Minutos por vela del grafico de contexto. */
  velaMin: number;
}

/** Las temporalidades que se ofrecen. Fuera de aqui, no. */
export const VELAS_OFRECIDAS = [15, 30, 60, 240] as const;

export const AJUSTES_APERTURAS_POR_DEFECTO: AjustesAperturas = {
  sesiones: [...FILAS],
  velaMin: 30,
};

const CLAVE_AJUSTES = 'aperturas_settings';

export function getAjustesAperturas(): AjustesAperturas {
  const row = db().prepare('SELECT value FROM meta WHERE key = ?').get(CLAVE_AJUSTES) as
    | { value: string }
    | undefined;

  if (!row) return { ...AJUSTES_APERTURAS_POR_DEFECTO, sesiones: [...FILAS] };

  try {
    const p = JSON.parse(row.value) as Partial<AjustesAperturas>;
    return {
      // Solo nombres que existen. Un ajuste viejo con una sesion que ya no
      // esta dejaria una casilla fantasma imposible de desmarcar.
      sesiones: Array.isArray(p.sesiones)
        ? FILAS.filter((f) => (p.sesiones as string[]).includes(f))
        : [...FILAS],
      velaMin: (VELAS_OFRECIDAS as readonly number[]).includes(Number(p.velaMin))
        ? Number(p.velaMin)
        : AJUSTES_APERTURAS_POR_DEFECTO.velaMin,
    };
  } catch {
    return { ...AJUSTES_APERTURAS_POR_DEFECTO, sesiones: [...FILAS] };
  }
}

export function setAjustesAperturas(next: Partial<AjustesAperturas>): AjustesAperturas {
  const actual = getAjustesAperturas();

  const sesiones = Array.isArray(next.sesiones)
    ? FILAS.filter((f) => (next.sesiones as string[]).includes(f))
    : actual.sesiones;

  const guardado: AjustesAperturas = {
    // Sin NINGUNA marcada no quedaria nada que mirar y la pantalla pareceria
    // rota. Se vuelve a todas, que es lo que alguien que desmarca la ultima
    // esta pidiendo sin saberlo.
    sesiones: sesiones.length > 0 ? sesiones : [...FILAS],
    velaMin: (VELAS_OFRECIDAS as readonly number[]).includes(Number(next.velaMin))
      ? Number(next.velaMin)
      : actual.velaMin,
  };

  db()
    .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
    .run(CLAVE_AJUSTES, JSON.stringify(guardado));

  return guardado;
}
