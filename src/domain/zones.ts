import { db } from '../db/index.js';
import { marketOffsetAt } from './clock.js';
import { marketDate, sessionOf, SESSIONS } from './sessions.js';
import { addVolumeRange, newVolumeProfile, volumeProfileStats } from './volumeProfile.js';

/**
 * Zonas de precio para pintar sobre el grafico de una operacion.
 *
 * Cada zona resume un tramo de mercado (jornada, jornada anterior, killzone o
 * la propia operacion) con tres referencias que se leen de un vistazo:
 *
 *   - maximo y minimo del tramo, y su punto medio;
 *   - POC y area de valor (70% del volumen) con el MISMO perfil aproximado que
 *     usa el backtest: el volumen de cada vela se reparte por igual entre los
 *     ticks de su rango. No es un perfil nativo por precio.
 *
 * `volumeBars` dice en cuantas velas habia volumen. Si es 0, POC/VAH/VAL salen
 * null y el grafico lo avisa; no se inventan niveles.
 *
 * La jornada es la de mercado (18:00-17:00 Nueva York) y la sesion es la
 * killzone que contiene el instante de referencia. La jornada anterior es la
 * ultima jornada con velas antes de que empiece la actual, no simplemente el
 * dia natural anterior (los fines de semana no tienen velas).
 *
 * `ventana` es el tramo que se VE en el grafico: desde la primera vela cargada
 * en el hasta la entrada. Si el grafico no trae velas anteriores a la entrada,
 * usa como respaldo el inicio de la sesion. Es la zona por defecto porque mide
 * el POC con todo el recorrido visible que tenias delante al operar, aunque el
 * grafico no llegue a cubrir la jornada entera.
 *
 * Las zonas de ventana, jornada, jornada anterior y sesion son CAUSALES: solo
 * usan velas ya cerradas antes del instante de referencia (la entrada de la
 * operacion). Asi el POC, el area de valor y el rango son los que se podian
 * medir al entrar, sin velas posteriores. La zona `operacion` es la excepcion:
 * resume el tramo desde la entrada hasta la salida. La `ventana` con respaldo
 * de sesion tambien respeta ese corte causal.
 */

export type ChartZoneId = 'ventana' | 'jornada' | 'jornada_anterior' | 'sesion' | 'operacion';

export interface ChartZone {
  id: ChartZoneId;
  label: string;
  /** Ventana de mercado que representa, en epoch ms UTC. */
  from: number;
  to: number;
  high: number;
  low: number;
  mid: number;
  poc: number | null;
  vah: number | null;
  val: number | null;
  /** Velas del tramo con datos. */
  bars: number;
  /** Velas del tramo que traian volumen (comprado o vendido). */
  volumeBars: number;
}

export type ChartZones = Record<ChartZoneId, ChartZone | null>;

interface ZoneBarRow {
  ts: number;
  o: number;
  h: number;
  l: number;
  c: number;
  buy: number | null;
  sell: number | null;
}

interface Bounds {
  day?: string;
  name?: string;
  from: number;
  to: number;
}

function localParts(ts: number): { y: number; m: number; d: number } {
  const shifted = new Date(ts + marketOffsetAt(ts) * 3600_000);
  return {
    y: shifted.getUTCFullYear(),
    m: shifted.getUTCMonth(),
    d: shifted.getUTCDate(),
  };
}

/**
 * Hora local de Nueva York a UTC. Itera porque el desfase depende del propio
 * instante resultante: en el cambio de hora la primera estimacion puede caer
 * del otro lado.
 */
function localToUtc(
  y: number,
  m: number,
  d: number,
  hour: number,
  minute = 0,
): number {
  const wall = Date.UTC(y, m, d, hour, minute, 0);
  let guess = wall;
  for (let i = 0; i < 4; i++) {
    const next = wall - marketOffsetAt(guess) * 3600_000;
    if (next === guess) break;
    guess = next;
  }
  return guess;
}

function marketDayBounds(ts: number): Bounds {
  const day = marketDate(ts);
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return {
    day,
    // La jornada que termina el dia D abre el dia D-1 a las 18:00 y cierra D a las 17:00.
    from: localToUtc(y, m - 1, d - 1, 18),
    to: localToUtc(y, m - 1, d, 17),
  };
}

function sessionBounds(ts: number): Bounds | null {
  const name = sessionOf(ts);
  if (name === 'OUTSIDE') return null;
  const def = SESSIONS.find((s) => s.name === name);
  if (!def) return null;

  const p = localParts(ts);
  const fromH = Math.floor(def.from);
  const fromM = Math.round((def.from - fromH) * 60);
  const toH = Math.floor(def.to);
  const toM = Math.round((def.to - toH) * 60);

  return {
    name,
    from: localToUtc(p.y, p.m, p.d, fromH, fromM),
    to: localToUtc(p.y, p.m, p.d, toH, toM),
  };
}

function loadBars(symbol: string, from: number, to: number): ZoneBarRow[] {
  return db()
    .prepare(
      `SELECT ts, o, h, l, c, buy, sell
         FROM bars
        WHERE symbol = ? AND ts >= ? AND ts < ?
        ORDER BY ts`,
    )
    .all(symbol, from, to) as ZoneBarRow[];
}

/**
 * Duracion de las velas nativas de este simbolo, deducida de las ultimas
 * separaciones reales. El historico guarda velas de 30 s o 1 min segun la
 * epoca; usarlo evita colar en el POC una vela que aun no habia cerrado al
 * entrar. Ante duda se espesa a 60 s, que es la opcion conservadora.
 */
function barDurationMs(symbol: string, beforeTs: number): number {
  const rows = db()
    .prepare('SELECT ts FROM bars WHERE symbol = ? AND ts < ? ORDER BY ts DESC LIMIT 200')
    .all(symbol, beforeTs) as Array<{ ts: number }>;
  let step = Infinity;
  for (let i = 1; i < rows.length; i++) {
    const diff = rows[i - 1]!.ts - rows[i]!.ts;
    if (diff > 0 && diff < step) step = diff;
  }
  return Number.isFinite(step) && step > 0 && step <= 15 * 60_000 ? step : 60_000;
}

/** Velas ya cerradas antes de `anchor`, nunca la vela en curso. */
function loadClosedBefore(
  symbol: string,
  from: number,
  to: number,
  anchor: number,
  barMs: number,
): ZoneBarRow[] {
  const loaded = loadBars(symbol, from, Math.min(to, anchor));
  return loaded.filter((r) => r.ts + barMs <= anchor);
}

function zoneFromBars(
  id: ChartZoneId,
  label: string,
  from: number,
  to: number,
  rows: ZoneBarRow[],
  tickSize: number,
): ChartZone | null {
  if (rows.length === 0) return null;

  let high = -Infinity;
  let low = Infinity;
  let volumeBars = 0;
  const profile = tickSize > 0 ? newVolumeProfile(tickSize) : null;

  for (const r of rows) {
    if (r.h > high) high = r.h;
    if (r.l < low) low = r.l;

    const hasVolume = r.buy !== null || r.sell !== null;
    const volume = hasVolume ? (r.buy ?? 0) + (r.sell ?? 0) : null;
    if (volume !== null && volume > 0) {
      volumeBars++;
      if (profile) addVolumeRange(profile, r.l, r.h, volume);
    }
  }

  if (!Number.isFinite(high) || !Number.isFinite(low)) return null;
  const stats = profile ? volumeProfileStats(profile) : null;

  return {
    id,
    label,
    from,
    to,
    high,
    low,
    mid: Number(((high + low) / 2).toFixed(4)),
    poc: stats?.poc ?? null,
    vah: stats?.vah ?? null,
    val: stats?.val ?? null,
    bars: rows.length,
    volumeBars,
  };
}

/**
 * Construye las zonas alrededor de un instante de referencia.
 *
 * `operation` es opcional: el rango [from, to] de la propia operacion. Sin el,
 * la zona `operacion` queda a null. `visibleFrom` es la marca de la primera
 * vela cargada en el grafico: define el inicio de la zona `ventana`, que cae
 * al inicio de la sesion como respaldo si no hay velas visibles antes de la
 * entrada. Se piden las cinco aunque el grafico solo pinte una, porque el
 * selector permite cambiar sin volver a pedir al servidor.
 */
export function chartZones(
  symbol: string,
  tickSize: number,
  anchorTs: number,
  operation?: { from: number; to: number },
  visibleFrom?: number,
): ChartZones {
  const barMs = barDurationMs(symbol, anchorTs);
  const current = marketDayBounds(anchorTs);
  const currentRows = loadClosedBefore(symbol, current.from, current.to, anchorTs, barMs);
  const jornada = zoneFromBars(
    'jornada',
    `Jornada ${current.day} (al entrar)`,
    current.from,
    current.to,
    currentRows,
    tickSize,
  );

  // Jornada anterior: ultima jornada con un minimo de velas antes de que
  // empiece la actual. No vale quedarse con una vela suelta de un rato en que
  // el mercado estaba cerrado: daria un maximo/minimo y un POC falsos.
  const MIN_PREV_BARS = 30;
  let anterior: ChartZone | null = null;
  let cursor = current.from;
  for (let tries = 0; tries < 10; tries++) {
    const prevBar = db()
      .prepare('SELECT ts FROM bars WHERE symbol = ? AND ts < ? ORDER BY ts DESC LIMIT 1')
      .get(symbol, cursor) as { ts: number } | undefined;
    if (!prevBar) break;

    const prev = marketDayBounds(prevBar.ts);
    const prevRows = loadClosedBefore(symbol, prev.from, prev.to, anchorTs, barMs);
    if (prevRows.length >= MIN_PREV_BARS) {
      anterior = zoneFromBars(
        'jornada_anterior',
        `Jornada anterior ${prev.day ?? ''}`.trim(),
        prev.from,
        prev.to,
        prevRows,
        tickSize,
      );
      break;
    }
    cursor = prev.from;
  }

  const session = sessionBounds(anchorTs);
  let sesion: ChartZone | null = null;
  if (session) {
    const sessionRows = loadClosedBefore(symbol, session.from, session.to, anchorTs, barMs);
    sesion = zoneFromBars(
      'sesion',
      `Sesión ${session.name ?? ''} (al entrar)`.trim(),
      session.from,
      session.to,
      sessionRows,
      tickSize,
    );
  }

  let ventana: ChartZone | null = null;
  if (visibleFrom !== undefined && Number.isFinite(visibleFrom) && visibleFrom < anchorTs) {
    const visibleRows = loadClosedBefore(symbol, visibleFrom, anchorTs, anchorTs, barMs);
    ventana = zoneFromBars(
      'ventana',
      'Desde 1.ª vela visible (al entrar)',
      visibleFrom,
      anchorTs,
      visibleRows,
      tickSize,
    );
  }
  if (!ventana && sesion) {
    // Respaldo pedido para cuando el grafico no trae velas anteriores a la
    // entrada: se usa el inicio de la sesion, con el mismo corte causal.
    ventana = {
      ...sesion,
      id: 'ventana',
      label: `Sesión ${session?.name ?? ''} (al entrar; respaldo)`.trim(),
    };
  }

  let operacion: ChartZone | null = null;
  if (operation && operation.to > operation.from) {
    // Se redondea al minuto hacia abajo para incluir la vela de 1 m que
    // contiene una entrada real a mitad de minuto. El extremo final es
    // exclusivo: una M5 que empieza justo al salir ya no es de la operacion.
    const opFrom = Math.floor(operation.from / 60_000) * 60_000;
    const opRows = loadBars(symbol, opFrom, operation.to);
    operacion = zoneFromBars(
      'operacion',
      'Operación (entrada→salida)',
      operation.from,
      operation.to,
      opRows,
      tickSize,
    );
  }

  return {
    ventana,
    jornada,
    jornada_anterior: anterior,
    sesion,
    operacion,
  };
}
