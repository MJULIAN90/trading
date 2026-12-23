import { db } from '../db/index.js';
import { barsVersion, barsBySymbol, normalizeSymbol } from './bars.js';
import { boundedCache } from './boundedCache.js';
import { marketOffsetAt } from './clock.js';
import { getCostSettings } from './costs.js';
import { instrumentOf, type Instrument } from './instruments.js';
import { marketDate, marketHour, sessionOf, type SessionName } from './sessions.js';
import { alignmentAt } from './alignment.js';
import { chartZones, type ChartZones } from './zones.js';
import {
  addBarToVolumeProfile,
  newVolumeProfile,
  volumeProfileStats,
  type VolumeProfileAcc,
  type VolumeProfileStats,
} from './volumeProfile.js';

/**
 * Backtest sobre velas de 5 minutos.
 *
 * La regla de oro es la misma que la del resto del diario: la senal se decide
 * con velas YA CERRADAS y se entra en la apertura de la siguiente. Nada de
 * mirar el maximo o el minimo de la vela en curso para decidir si habia senal.
 *
 * Las salidas pueden ser de dos formas. En `siguiente_vela` se entra en la
 * apertura de la vela siguiente a la senal y se cierra en el cierre de esa
 * misma vela de 5 m. En `barreras` se usan las velas nativas guardadas en
 * `bars` (30 s en el historico, 60 s en diciembre), no la vela de 5 m. Una
 * vela de 5 m que toca objetivo y stop a la vez no dice cual fue primero; la
 * nativa reduce ese problema. Si aun asi los dos niveles caen dentro de la
 * misma vela nativa, se cuenta como stop y se marca la operacion como ambigua.
 * Es la hipotesis conservadora, y el panel avisa cuando esas ambiguas pesan
 * demasiado.
 *
 * El resultado se normaliza a UN contrato. No usa las operaciones reales: es
 * una simulacion de reglas sobre el mercado.
 */

export type BacktestDirection = 'LONG' | 'SHORT';
export type BacktestDirectionChoice = BacktestDirection | 'H1' | 'DIARIA';
export type BacktestSession = 'TODAS' | SessionName;
export type BacktestExitReason = 'objetivo' | 'stop' | 'gestion' | 'tiempo' | 'fin_de_datos' | 'cierre_m5';
export type BacktestExitMode = 'barreras' | 'siguiente_vela' | 'gestion_m5';
export type BacktestManageMode = 'be' | 'intermedio' | 'maximo';
export type BacktestEmaFilter = 'ninguno' | 'precio' | 'alineadas';
export type BacktestH1Filter = 'ninguno' | 'a_favor';
export type BacktestH1Basis = 'en_curso' | 'cerrada';
export type BacktestDailyFilter = 'ninguno' | 'a_favor';
export type BacktestDailyBasis = 'en_curso' | 'cerrada';
export type BacktestVolumeProfile = 'ninguno' | 'poc' | 'valor';
export type BacktestVolumeProfileBasis = 'anterior' | 'en_curso';
/** Stop de la trampa 2: fijo, cola de la primera M1 o cola con tope. */
export type BacktestStopMode = 'fijo' | 'cola_m1' | 'cola_m1_tope';

export const BACKTEST_PATTERNS = [
  {
    id: 'ninguno',
    label: 'Sin filtro (cualquier vela)',
    help: 'Todas las velas de 5 m cerradas. Es la linea base contra la que comparar.',
  },
  {
    id: 'a_favor',
    label: 'Vela a favor de la entrada',
    help: 'Alcista si la entrada es larga; bajista si es corta.',
  },
  {
    id: 'en_contra',
    label: 'Vela en contra de la entrada',
    help: 'Bajista si la entrada es larga; alcista si es corta.',
  },
  {
    id: 'cuerpo_fuerte',
    label: 'Cuerpo fuerte (cuerpo >= 70% del rango)',
    help: 'La vela cierra lejos de su apertura, con poco recorrido devuelto.',
  },
  {
    id: 'doji',
    label: 'Doji (cuerpo <= 15% del rango)',
    help: 'Abre y cierra casi en el mismo sitio: indecision.',
  },
  {
    id: 'martillo',
    label: 'Martillo (mecha inferior)',
    help: 'Mecha inferior larga con cuerpo pequeno arriba: rechazo de precios bajos.',
  },
  {
    id: 'estrella',
    label: 'Estrella fugaz (mecha superior)',
    help: 'Mecha superior larga con cuerpo pequeno abajo: rechazo de precios altos.',
  },
  {
    id: 'envolvente_alcista',
    label: 'Envolvente alcista',
    help: 'Vela alcista cuyo cuerpo se come el cuerpo de la vela bajista anterior.',
  },
  {
    id: 'envolvente_bajista',
    label: 'Envolvente bajista',
    help: 'Vela bajista cuyo cuerpo se come el cuerpo de la vela alcista anterior.',
  },
  {
    id: 'envolvente_a_favor',
    label: 'Envolvente a favor de la direccion',
    help: 'Envolvente alcista si la operacion es larga; envolvente bajista si es corta.',
  },
  {
    id: 'exterior',
    label: 'Vela exterior (maximo y minimo mayores)',
    help: 'Su maximo supera el de la vela anterior y su minimo es menor.',
  },
  {
    id: 'interior',
    label: 'Vela interior',
    help: 'Toda ella dentro del rango de la vela anterior: el mercado se comprimio.',
  },
  {
    id: 'barrido_alcista',
    label: 'Barrido de minimos',
    help: 'Perforo el minimo anterior y cerro por encima de el.',
  },
  {
    id: 'barrido_bajista',
    label: 'Barrido de maximos',
    help: 'Perforo el maximo anterior y cerro por debajo de el.',
  },
  {
    id: 'barrido_a_favor',
    label: 'Barrido a favor de la direccion',
    help: 'Barrido de minimos si la operacion es larga; barrido de maximos si es corta. Con marco M15 usa la vela cerrada de 15 m.',
  },
  {
    id: 'trampa2',
    label: 'Trampa 2: H1 fuerte + 1.ª M1 en contra',
    help: 'La H1 cerrada tiene cuerpo >= 50% de su rango y cierra en el 25% extremo. La primera M1 de la hora siguiente va en la direccion de la H1, cierra en contra y devuelve al menos la mitad de su rango. Entra al cierre de esa M1, sale al cierre de la primera M5 y usa el stop configurado. No usa el marco del patron ni el filtro EMA/H1 normal.',
  },
  {
    id: 'cierre_alto',
    label: 'Cierre en la parte alta del rango',
    help: 'El cierre queda en el 20% superior de la vela.',
  },
  {
    id: 'cierre_bajo',
    label: 'Cierre en la parte baja del rango',
    help: 'El cierre queda en el 20% inferior de la vela.',
  },
  {
    id: 'tres_alcistas',
    label: '3 velas alcistas consecutivas',
    help: 'Las ultimas tres velas de 5 m cierran por encima de su apertura.',
  },
  {
    id: 'tres_bajistas',
    label: '3 velas bajistas consecutivas',
    help: 'Las ultimas tres velas de 5 m cierran por debajo de su apertura.',
  },
  {
    id: 'tres_a_favor',
    label: '3 velas seguidas a favor de la direccion',
    help: 'Tres alcistas consecutivas si la operacion es larga; tres bajistas si es corta.',
  },
  {
    id: 'ruptura_alcista',
    label: 'Ruptura alcista (maximo de 3 velas)',
    help: 'El cierre supera el maximo de las tres velas anteriores.',
  },
  {
    id: 'ruptura_bajista',
    label: 'Ruptura bajista (minimo de 3 velas)',
    help: 'El cierre pierde el minimo de las tres velas anteriores.',
  },
  {
    id: 'ruptura_a_favor',
    label: 'Ruptura a favor de la direccion',
    help: 'Ruptura del maximo de 3 velas si la operacion es larga; del minimo si es corta.',
  },
  {
    id: 'ema_alcista',
    label: 'Cierre sobre la EMA20',
    help: 'El precio cierra por encima de la media exponencial de 20 velas de 5 m.',
  },
  {
    id: 'ema_bajista',
    label: 'Cierre bajo la EMA20',
    help: 'El precio cierra por debajo de la media exponencial de 20 velas de 5 m.',
  },
  {
    id: 'delta_positivo',
    label: 'Delta positivo',
    help: 'El delta agregado de la vela de 5 m es mayor que cero.',
  },
  {
    id: 'delta_negativo',
    label: 'Delta negativo',
    help: 'El delta agregado de la vela de 5 m es menor que cero.',
  },
  {
    id: 'rango_amplio',
    label: 'Rango amplio (>= 1,5x la media previa)',
    help: 'El rango de la vela es al menos 1,5 veces la media de las 14 velas completas anteriores.',
  },
  {
    id: 'rango_estrecho',
    label: 'Rango estrecho (<= 0,7x la media previa)',
    help: 'El rango de la vela es como mucho 0,7 veces la media de las 14 velas completas anteriores.',
  },
] as const;

export type BacktestPattern = (typeof BACKTEST_PATTERNS)[number]['id'];
export type BacktestPatternTimeframe = 'm5' | 'm15';

export const BACKTEST_SESSIONS: BacktestSession[] = [
  'TODAS',
  'ASIA',
  'LONDON',
  'NY_AM',
  'NY_LUNCH',
  'NY_PM',
  'OUTSIDE',
];

const PATTERN_IDS = new Set<string>(BACKTEST_PATTERNS.map((p) => p.id));
const SESSION_IDS = new Set<string>(BACKTEST_SESSIONS);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const FIVE_MS = 5 * 60_000;
const M15_MS = 15 * 60_000;
const HOUR_MS = 60 * 60_000;
const MIN_MS = 60_000;

export interface BacktestConfig {
  symbol: string;
  from?: string;
  to?: string;
  session: BacktestSession;
  fromTime?: string;
  toTime?: string;
  direction: BacktestDirectionChoice;
  pattern: BacktestPattern;
  /** Marco del patron: M5 (por defecto) o M15 (vela de 15 m ya cerrada). */
  patternTimeframe: BacktestPatternTimeframe;
  /**
   * Filtros de alineacion multi-marco (M1/M15/H1/H4 con EMA 8/21/55/200).
   * `minFavor` exige al menos esos marcos a favor; `h1NoContra` descarta si
   * el marco H1 esta explicitamente en contra.
   */
  minFavor: number;
  h1NoContra: boolean;
  /** No comprar largos si la ultima vela M15 cerrada fue barrido_bajista. */
  avoidLongAfterBearishSweep: boolean;
  /** Un solo intento por vela de 15 minutos (hueco de entrada). */
  onePerM15: boolean;
  dailyFilter: BacktestDailyFilter;
  dailyBasis: BacktestDailyBasis;
  emaFilter: BacktestEmaFilter;
  emaFast: number;
  emaSlow: number;
  volumeProfile: BacktestVolumeProfile;
  volumeProfileBasis: BacktestVolumeProfileBasis;
  exitMode: BacktestExitMode;
  manageMode: BacktestManageMode;
  /** Ticks a favor necesarios para mover el stop por primera vez. */
  manageStartTicks: number;
  /** En modo `maximo`, distancia desde el extremo favorable; 0 = justo en el extremo. */
  manageTrailTicks: number;
  h1Filter: BacktestH1Filter;
  h1Basis: BacktestH1Basis;
  targetTicks: number;
  stopTicks: number;
  /** Solo se usa con el patron `trampa2`. */
  stopMode: BacktestStopMode;
  hold: number;
  maxSession: number;
  maxDay: number;
  lossSession: number;
  /** Tope duro diario en neto: la operacion que cruza -lossDay se corta en -lossDay. */
  lossDay: number;
  /** Maximo de operaciones por hora de reloj (0 = sin tope). */
  maxOpsH1: number;
  /** Maximo de operaciones perdedoras por hora de reloj (0 = sin tope). */
  maxLossH1: number;
  /** Parar la jornada tras N perdidas consecutivas (0 = sin tope). */
  maxConsecLoss: number;
  commission: number;
  slippage: number;
}

export interface BacktestTrade {
  id: number;
  signalTs: number;
  entryTs: number;
  exitTs: number;
  direction: BacktestDirection;
  entryPrice: number;
  exitPrice: number;
  stopPrice: number;
  targetPrice: number;
  exitReason: BacktestExitReason;
  ambiguous: boolean;
  /** True si la operacion se corto en el tope duro diario. */
  clipped: boolean;
  grossPnl: number;
  commission: number;
  netPnl: number;
  ticks: number;
  netTicks: number;
  barsHeld: number;
  marketDate: string;
  session: SessionName;
}

export interface BacktestSummary {
  signals: number;
  trades: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number | null;
  grossPnl: number;
  commission: number;
  netPnl: number;
  profitFactor: number | null;
  expectancy: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  medianNet: number | null;
  medianTicks: number | null;
  avgTicks: number | null;
  maxDrawdown: number;
  days: number;
  avgDurationMin: number | null;
  ambiguous: number;
  ambiguousPct: number | null;
  unresolved: number;
  /** Operaciones cortadas en el tope duro diario. */
  clipped: number;
}

export interface BacktestSessionRow {
  session: SessionName;
  trades: number;
  wins: number;
  winRate: number | null;
  netPnl: number;
  profitFactor: number | null;
  medianNet: number | null;
}

export interface BacktestReport {
  config: BacktestConfig;
  data: {
    symbol: string;
    rawBars: number;
    fiveMinuteBars: number;
    completeFiveMinuteBars: number;
    from: number;
    to: number;
    tickSize: number;
    tickValue: number;
    pointValue: number;
  };
  symbols: Array<{ symbol: string; bars: number; from: number; to: number }>;
  summary: BacktestSummary;
  equity: Array<{ ts: number; pnl: number; cumulative: number }>;
  bySession: BacktestSessionRow[];
  trades: BacktestTrade[];
  skipped: { busy: number; limits: number; noData: number };
}

/** Vela M5 con las EMAs del backtest ya calculadas sobre la serie completa. */
export interface BacktestCandle {
  ts: number;
  o: number;
  h: number;
  l: number;
  c: number;
  delta: number | null;
  complete: boolean;
  emaFast: number | null;
  emaSlow: number | null;
}

export interface BacktestCandlesReport {
  symbol: string;
  bars: BacktestCandle[];
  /** Zonas de referencia de la jornada/sesion/operacion elegida. */
  zones: ChartZones;
}

interface RawBar {
  ts: number;
  o: number;
  h: number;
  l: number;
  c: number;
  delta: number | null;
  buy: number | null;
  sell: number | null;
}

interface FiveBar {
  ts: number;
  end: number;
  o: number;
  h: number;
  l: number;
  c: number;
  delta: number | null;
  /** Volumen comprado + vendido agregado de las velas nativas; null si no habia dato. */
  volume: number | null;
  count: number;
  complete: boolean;
}

interface PreviousProfiles {
  tickSize: number;
  byDay: Map<string, VolumeProfileStats | null>;
  order: string[];
}

interface Series {
  stamp: string;
  raw: RawBar[];
  fives: FiveBar[];
  m15Ends: number[];
  m15Codes: M15Code[];
  ema20: Array<number | null>;
  avgRange14: Array<number | null>;
  h1Current: Array<1 | -1 | 0>;
  h1Closed: Array<1 | -1 | 0>;
  dailyCurrent: Array<1 | -1 | 0>;
  dailyClosed: Array<1 | -1 | 0>;
  previousProfiles?: PreviousProfiles;
}

type M15Code = 'barrido_alcista' | 'barrido_bajista' | 'otro';

interface M15Candle {
  ts: number;
  end: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

const cache = boundedCache<Series>(4);

const round1 = (v: number) => Number(v.toFixed(1));
const round2 = (v: number) => Number(v.toFixed(2));
const round4 = (v: number) => Number(v.toFixed(4));

function isDateKey(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function numberIn(value: unknown, fallback: number, min: number, max: number, integer = false): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const clipped = Math.min(max, Math.max(min, integer ? Math.round(n) : n));
  return integer ? clipped : round2(clipped);
}

function boolIn(value: unknown, fallback = false): boolean {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const s = String(value).trim().toLowerCase();
  if (s === '1' || s === 'true' || s === 'si' || s === 'sí' || s === 'on') return true;
  if (s === '0' || s === 'false' || s === 'no' || s === 'off') return false;
  return fallback;
}

function parseConfig(symbol: string, input: Record<string, unknown>): BacktestConfig {
  const sym = normalizeSymbol(symbol);
  const fromRaw = typeof input.from === 'string' ? input.from.trim() : '';
  const toRaw = typeof input.to === 'string' ? input.to.trim() : '';
  const fromTimeRaw = typeof input.fromTime === 'string' ? input.fromTime.trim() : '';
  const toTimeRaw = typeof input.toTime === 'string' ? input.toTime.trim() : '';
  const sessionRaw = typeof input.session === 'string' ? input.session : 'TODAS';
  const patternRaw = typeof input.pattern === 'string' ? input.pattern : 'ninguno';
  const patternTimeframe: BacktestPatternTimeframe = input.patternTimeframe === 'm15' ? 'm15' : 'm5';
  const emaFilterRaw = typeof input.emaFilter === 'string' ? input.emaFilter : 'ninguno';
  const exitModeRaw = typeof input.exitMode === 'string' ? input.exitMode : 'barreras';
  const manageModeRaw = typeof input.manageMode === 'string' ? input.manageMode : 'intermedio';
  const h1FilterRaw = typeof input.h1Filter === 'string' ? input.h1Filter : 'ninguno';
  const h1BasisRaw = typeof input.h1Basis === 'string' ? input.h1Basis : 'en_curso';
  const stopModeRaw = typeof input.stopMode === 'string' ? input.stopMode : 'fijo';
  const dailyFilterRaw = typeof input.dailyFilter === 'string' ? input.dailyFilter : 'ninguno';
  const volumeProfileRaw = typeof input.volumeProfile === 'string' ? input.volumeProfile : 'ninguno';

  const from = isDateKey(fromRaw) ? fromRaw : undefined;
  const to = isDateKey(toRaw) ? toRaw : undefined;
  const fromTime = TIME_RE.test(fromTimeRaw) ? fromTimeRaw : undefined;
  const toTime = TIME_RE.test(toTimeRaw) ? toTimeRaw : undefined;
  const session: BacktestSession = SESSION_IDS.has(sessionRaw) ? (sessionRaw as BacktestSession) : 'TODAS';
  const pattern: BacktestPattern = PATTERN_IDS.has(patternRaw) ? (patternRaw as BacktestPattern) : 'ninguno';
  const emaFilter: BacktestEmaFilter =
    emaFilterRaw === 'precio' || emaFilterRaw === 'alineadas' ? emaFilterRaw : 'ninguno';
  const direction: BacktestDirectionChoice =
    input.direction === 'LONG'
      ? 'LONG'
      : input.direction === 'H1'
        ? 'H1'
        : input.direction === 'DIARIA'
          ? 'DIARIA'
          : 'SHORT';

  return {
    symbol: sym,
    from,
    to,
    session,
    fromTime,
    toTime,
    direction,
    pattern,
    patternTimeframe,
    minFavor: numberIn(input.minFavor, 0, 0, 4, true),
    h1NoContra: boolIn(input.h1NoContra, false),
    avoidLongAfterBearishSweep: boolIn(input.avoidLongAfterBearishSweep, false),
    onePerM15: boolIn(input.onePerM15, false),
    dailyFilter: dailyFilterRaw === 'a_favor' ? 'a_favor' : 'ninguno',
    dailyBasis: input.dailyBasis === 'en_curso' ? 'en_curso' : 'cerrada',
    emaFilter,
    emaFast: numberIn(input.emaFast, 20, 2, 400, true),
    emaSlow: numberIn(input.emaSlow, 50, 2, 400, true),
    volumeProfile: volumeProfileRaw === 'poc' || volumeProfileRaw === 'valor' ? volumeProfileRaw : 'ninguno',
    volumeProfileBasis: input.volumeProfileBasis === 'en_curso' ? 'en_curso' : 'anterior',
    exitMode:
      exitModeRaw === 'siguiente_vela'
        ? 'siguiente_vela'
        : exitModeRaw === 'gestion_m5'
          ? 'gestion_m5'
          : 'barreras',
    manageMode:
      manageModeRaw === 'be' || manageModeRaw === 'maximo' ? manageModeRaw : 'intermedio',
    manageStartTicks: numberIn(input.manageStart ?? input.manageStartTicks, 10, 0, 1000, true),
    manageTrailTicks: numberIn(input.manageTrail ?? input.manageTrailTicks, 10, 0, 1000, true),
    h1Filter: h1FilterRaw === 'a_favor' ? 'a_favor' : 'ninguno',
    h1Basis: h1BasisRaw === 'cerrada' ? 'cerrada' : 'en_curso',
    targetTicks: numberIn(input.target ?? input.targetTicks, 40, 1, 1000, true),
    stopTicks: numberIn(input.stop ?? input.stopTicks, 60, 1, 1000, true),
    stopMode:
      stopModeRaw === 'cola_m1'
        ? 'cola_m1'
        : stopModeRaw === 'cola_m1_tope'
          ? 'cola_m1_tope'
          : 'fijo',
    hold: numberIn(input.hold ?? input.holdMin, 120, 1, 1440, true),
    maxSession: numberIn(input.maxSession, 0, 0, 500, true),
    maxDay: numberIn(input.maxDay, 0, 0, 500, true),
    lossSession: numberIn(input.lossSession, 0, 0, 100_000),
    lossDay: numberIn(input.lossDay, 0, 0, 100_000),
    maxOpsH1: numberIn(input.maxOpsH1, 0, 0, 500, true),
    maxLossH1: numberIn(input.maxLossH1, 0, 0, 500, true),
    maxConsecLoss: numberIn(input.maxConsecLoss, 0, 0, 500, true),
    commission: numberIn(input.commission, getCostSettings().commissionPerContract, 0, 100),
    slippage: numberIn(input.slippage, 0, 0, 50),
  };
}

/**
 * Velas de 15 minutos ancladas a la hora de mercado, con la misma clasificacion
 * de barridos que usa el diario sobre las operaciones reales.
 *
 * Solo interesa distinguir los dos barridos y su precedencia: si una vela
 * cumple los dos, gana barrido_alcista, igual que en `pattern.ts`.
 */
function buildM15(raw: RawBar[]): { ends: number[]; codes: M15Code[] } {
  const candles: M15Candle[] = [];
  let cur: M15Candle | null = null;
  let key = NaN;

  for (const r of raw) {
    const k = Math.floor((r.ts + marketOffsetAt(r.ts) * 3600_000) / M15_MS);
    if (k !== key) {
      if (cur) candles.push(cur);
      cur = { ts: r.ts, end: r.ts, o: r.o, h: r.h, l: r.l, c: r.c };
      key = k;
    } else if (cur) {
      cur.end = r.ts;
      cur.h = Math.max(cur.h, r.h);
      cur.l = Math.min(cur.l, r.l);
      cur.c = r.c;
    }
  }
  if (cur) candles.push(cur);

  const ends: number[] = [];
  const codes: M15Code[] = [];
  for (let i = 0; i < candles.length; i++) {
    const k = candles[i]!;
    ends.push(k.end);
    const prev = i > 0 ? candles[i - 1] : undefined;
    if (prev && k.l < prev.l && k.c > prev.l) codes.push('barrido_alcista');
    else if (prev && k.h > prev.h && k.c < prev.h) codes.push('barrido_bajista');
    else codes.push('otro');
  }
  return { ends, codes };
}

/** Ultima vela M15 cerrada antes o justo en `ts`, con la misma regla del diario. */
function m15CodeAt(series: Series, ts: number): M15Code {
  const ends = series.m15Ends;
  let lo = 0;
  let hi = ends.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ends[mid]! + 60_000 <= ts) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found < 0 ? 'otro' : (series.m15Codes[found] ?? 'otro');
}

function lowerBoundRaw(raw: RawBar[], ts: number): number {
  let lo = 0;
  let hi = raw.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (raw[mid]!.ts < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function buildFives(raw: RawBar[]): FiveBar[] {
  const out: FiveBar[] = [];
  let cur: FiveBar | null = null;
  let curKey = NaN;
  let curStart = 0;
  let curFirstTs = 0;
  const volumeOf = (r: RawBar): number | null =>
    r.buy === null && r.sell === null ? null : (r.buy ?? 0) + (r.sell ?? 0);

  for (const r of raw) {
    const off = marketOffsetAt(r.ts);
    const key = Math.floor((r.ts + off * 3600_000) / FIVE_MS);
    const volume = volumeOf(r);

    if (key !== curKey) {
      if (cur) {
        cur.complete = cur.end - curFirstTs >= 4 * 60_000 && cur.count >= 5;
        out.push(cur);
      }
      curKey = key;
      curStart = key * FIVE_MS - off * 3600_000;
      curFirstTs = r.ts;
      cur = {
        ts: curStart,
        end: r.ts,
        o: r.o,
        h: r.h,
        l: r.l,
        c: r.c,
        delta: r.delta,
        volume,
        count: 1,
        complete: false,
      };
      continue;
    }

    if (cur) {
      cur.end = r.ts;
      cur.count++;
      cur.h = Math.max(cur.h, r.h);
      cur.l = Math.min(cur.l, r.l);
      cur.c = r.c;
      if (r.delta !== null) cur.delta = (cur.delta ?? 0) + r.delta;
      if (volume !== null) cur.volume = (cur.volume ?? 0) + volume;
    }
  }

  if (cur) {
    cur.complete = cur.end - curFirstTs >= 4 * 60_000 && cur.count >= 5;
    out.push(cur);
  }

  return out;
}

function emaSeries(values: number[], period: number): Array<number | null> {
  const k = 2 / (period + 1);
  const out: Array<number | null> = new Array(values.length).fill(null);
  let acc: number | null = null;

  for (let i = 0; i < values.length; i++) {
    const px = values[i]!;
    acc = acc === null ? px : px * k + acc * (1 - k);
    if (i >= period - 1) out[i] = acc;
  }

  return out;
}

/**
 * Media del rango de las velas COMPLETAS anteriores, hasta 14, sin incluir la
 * actual. Se exige un minimo de diez para no comparar una vela contra dos
 * numeros sueltos.
 */
function averageRangeBefore(fives: FiveBar[]): Array<number | null> {
  const out: Array<number | null> = new Array(fives.length).fill(null);
  const window: number[] = [];

  for (let i = 0; i < fives.length; i++) {
    if (window.length >= 10) {
      out[i] = window.reduce((a, b) => a + b, 0) / window.length;
    }
    const b = fives[i]!;
    if (b.complete) {
      window.push(b.h - b.l);
      if (window.length > 14) window.shift();
    }
  }

  return out;
}

/**
 * Direccion de la vela H1 en cada vela de 5 m.
 *
 * `current` mira la vela H1 que contiene la vela de 5 m: apertura de la primera
 * vela de esa hora contra el cierre de la vela de 5 m actual. `closed` mira la
 * ultima vela H1 que ya habia cerrado antes de esa hora. En los dos casos solo
 * se usa informacion conocida en el cierre de la vela de 5 m; no se lee el
 * futuro de la hora en curso.
 */
function h1Directions(fives: FiveBar[]): {
  current: Array<1 | -1 | 0>;
  closed: Array<1 | -1 | 0>;
} {
  const current = new Array<1 | -1 | 0>(fives.length).fill(0);
  const closed = new Array<1 | -1 | 0>(fives.length).fill(0);
  const sign = (open: number, close: number): 1 | -1 | 0 => (close > open ? 1 : close < open ? -1 : 0);

  let curKey = NaN;
  let curOpen = 0;
  let curClose = 0;
  let lastClosed: 1 | -1 | 0 = 0;
  let hasBlock = false;

  for (let i = 0; i < fives.length; i++) {
    const b = fives[i]!;
    const key = Math.floor(b.ts / HOUR_MS);
    if (key !== curKey) {
      if (hasBlock) lastClosed = sign(curOpen, curClose);
      curKey = key;
      curOpen = b.o;
      curClose = b.c;
      hasBlock = true;
    } else {
      curClose = b.c;
    }
    current[i] = sign(curOpen, b.c);
    closed[i] = lastClosed;
  }

  return { current, closed };
}

/**
 * Direccion de la vela diaria de la jornada de mercado (18:00-17:00 NY) en
 * cada vela de 5 m.
 *
 * `current` compara la apertura del primer M5 completo de la jornada contra el
 * cierre de la vela actual: es la diaria que se esta formando. `closed` usa la
 * ultima jornada completa anterior. Las dos son causales: para la vela i solo
 * leen velas cerradas hasta i; nunca la jornada entera ya terminada.
 */
function dailyDirections(fives: FiveBar[]): {
  current: Array<1 | -1 | 0>;
  closed: Array<1 | -1 | 0>;
} {
  const current = new Array<1 | -1 | 0>(fives.length).fill(0);
  const closed = new Array<1 | -1 | 0>(fives.length).fill(0);
  const sign = (open: number, close: number): 1 | -1 | 0 => (close > open ? 1 : close < open ? -1 : 0);

  let curDay: string | null = null;
  let dayOpen = 0;
  let dayClose = 0;
  let hasDay = false;
  let lastClosed: 1 | -1 | 0 = 0;

  for (let i = 0; i < fives.length; i++) {
    const b = fives[i]!;
    closed[i] = lastClosed;
    if (!b.complete) continue;

    const day = marketDate(b.ts);
    if (day !== curDay) {
      if (hasDay) lastClosed = sign(dayOpen, dayClose);
      curDay = day;
      dayOpen = b.o;
      dayClose = b.c;
      hasDay = true;
    } else {
      dayClose = b.c;
    }
    current[i] = sign(dayOpen, b.c);
    closed[i] = lastClosed;
  }

  return { current, closed };
}

function dailyDirectionAt(series: Series, i: number, basis: BacktestDailyBasis): 1 | -1 | 0 {
  return basis === 'cerrada' ? series.dailyClosed[i]! : series.dailyCurrent[i]!;
}

function buildPreviousDayProfiles(series: Series, tickSize: number): PreviousProfiles {
  const groups = new Map<string, VolumeProfileAcc>();
  for (const bar of series.fives) {
    if (!bar.complete) continue;
    const day = marketDate(bar.ts);
    let acc = groups.get(day);
    if (!acc) {
      acc = newVolumeProfile(tickSize);
      groups.set(day, acc);
    }
    addBarToVolumeProfile(acc, bar);
  }

  const order = [...groups.keys()].sort();
  const byDay = new Map<string, VolumeProfileStats | null>();
  for (const day of order) byDay.set(day, volumeProfileStats(groups.get(day)!));

  const built: PreviousProfiles = { tickSize, byDay, order };
  series.previousProfiles = built;
  return built;
}

function previousDayProfile(series: Series, day: string, tickSize: number): VolumeProfileStats | null {
  const profiles =
    series.previousProfiles?.tickSize === tickSize
      ? series.previousProfiles
      : buildPreviousDayProfiles(series, tickSize);

  // Ultima jornada observada estrictamente anterior a la jornada de la senal.
  let lo = 0;
  let hi = profiles.order.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (profiles.order[mid]! < day) lo = mid + 1;
    else hi = mid;
  }
  const prev = profiles.order[lo - 1];
  return prev === undefined ? null : (profiles.byDay.get(prev) ?? null);
}

function seriesFor(symbol: string): Series {
  const sym = normalizeSymbol(symbol);
  const stamp = barsVersion(sym);
  const hit = cache.get(sym);
  if (hit && hit.stamp === stamp) return hit;

  const raw = db()
    .prepare('SELECT ts, o, h, l, c, delta, buy, sell FROM bars WHERE symbol = ? ORDER BY ts')
    .all(sym) as RawBar[];

  const fives = buildFives(raw);
  const m15 = buildM15(raw);
  const h1 = h1Directions(fives);
  const daily = dailyDirections(fives);
  const built: Series = {
    stamp,
    raw,
    fives,
    m15Ends: m15.ends,
    m15Codes: m15.codes,
    ema20: emaSeries(fives.map((b) => b.c), 20),
    avgRange14: averageRangeBefore(fives),
    h1Current: h1.current,
    h1Closed: h1.closed,
    dailyCurrent: daily.current,
    dailyClosed: daily.closed,
  };

  cache.set(sym, built);
  return built;
}

function inTimeWindow(ts: number, cfg: BacktestConfig): boolean {
  if (!cfg.fromTime && !cfg.toTime) return true;

  const minutes = Math.round(marketHour(ts) * 60);
  const parse = (v: string) => {
    const [h, m] = v.split(':');
    return Number(h) * 60 + Number(m);
  };
  const from = cfg.fromTime ? parse(cfg.fromTime) : 0;
  const to = cfg.toTime ? parse(cfg.toTime) : 24 * 60 - 1;

  if (from <= to) return minutes >= from && minutes <= to;
  return minutes >= from || minutes <= to;
}

function matchesPattern(
  series: Series,
  i: number,
  cfg: BacktestConfig,
  direction: BacktestDirection,
): boolean {
  if (cfg.pattern === 'ninguno') return true;

  const bar = series.fives[i];
  const prev = i > 0 ? series.fives[i - 1] : undefined;
  if (!bar) return false;
  const long = direction === 'LONG';

  if (cfg.patternTimeframe === 'm15') {
    const code = m15CodeAt(series, bar.ts + FIVE_MS);
    if (cfg.pattern === 'barrido_alcista') return code === 'barrido_alcista';
    if (cfg.pattern === 'barrido_bajista') return code === 'barrido_bajista';
    if (cfg.pattern === 'barrido_a_favor') {
      return long ? code === 'barrido_alcista' : code === 'barrido_bajista';
    }
    return false;
  }

  // Las velas anteriores solo valen si son inmediatamente anteriores. Entre
  // dias, fines de semana o huecos de datos la serie salta, y usar la ultima
  // vela del viernes como "anterior" de la del lunes inventaria patrones que
  // nunca existieron. Las medias y el rango previo si pueden cruzar huecos:
  // son indicadores continuos, no geometria de dos velas seguidas.
  const prevAdjacent = !!prev && prev.complete && prev.ts + FIVE_MS === bar.ts;
  const contiguous = (desde: number, hasta: number): boolean => {
    for (let j = desde + 1; j <= hasta; j++) {
      const a = series.fives[j - 1];
      const b = series.fives[j];
      if (!a || !b || a.ts + FIVE_MS !== b.ts) return false;
    }
    return true;
  };

  const range = bar.h - bar.l;
  if (!(range > 0)) return false;

  const body = Math.abs(bar.c - bar.o);
  const top = Math.max(bar.o, bar.c);
  const bottom = Math.min(bar.o, bar.c);
  const upper = bar.h - top;
  const lower = bottom - bar.l;
  const bodyShare = body / range;
  const closePos = (bar.c - bar.l) / range;
  const bullish = bar.c > bar.o;
  const bearish = bar.c < bar.o;

  switch (cfg.pattern) {
    case 'a_favor':
      return long ? bullish : bearish;
    case 'en_contra':
      return long ? bearish : bullish;
    case 'cuerpo_fuerte':
      return bodyShare >= 0.7;
    case 'doji':
      return bodyShare <= 0.15;
    case 'martillo':
      return lower >= 0.5 * range && body <= 0.35 * range && upper <= 0.2 * range;
    case 'estrella':
      return upper >= 0.5 * range && body <= 0.35 * range && lower <= 0.2 * range;
    case 'envolvente_alcista': {
      if (!prev || !prevAdjacent || !bullish || !(prev.c < prev.o)) return false;
      const prevBody = Math.abs(prev.c - prev.o);
      return body > prevBody && bar.c >= prev.o && bar.o <= prev.c;
    }
    case 'envolvente_bajista': {
      if (!prev || !prevAdjacent || !bearish || !(prev.c > prev.o)) return false;
      const prevBody = Math.abs(prev.c - prev.o);
      return body > prevBody && bar.c <= prev.o && bar.o >= prev.c;
    }
    case 'envolvente_a_favor': {
      if (!prev || !prevAdjacent) return false;
      const prevBody = Math.abs(prev.c - prev.o);
      if (long) {
        if (!bullish || !(prev.c < prev.o)) return false;
        return body > prevBody && bar.c >= prev.o && bar.o <= prev.c;
      }
      if (!bearish || !(prev.c > prev.o)) return false;
      return body > prevBody && bar.c <= prev.o && bar.o >= prev.c;
    }
    case 'exterior':
      return prevAdjacent && bar.h > prev!.h && bar.l < prev!.l;
    case 'interior':
      return prevAdjacent && bar.h <= prev!.h && bar.l >= prev!.l;
    case 'barrido_alcista':
      return prevAdjacent && bar.l < prev!.l && bar.c > prev!.l;
    case 'barrido_bajista':
      return prevAdjacent && bar.h > prev!.h && bar.c < prev!.h;
    case 'barrido_a_favor':
      if (!prevAdjacent) return false;
      return long
        ? bar.l < prev!.l && bar.c > prev!.l
        : bar.h > prev!.h && bar.c < prev!.h;
    case 'cierre_alto':
      return closePos >= 0.8;
    case 'cierre_bajo':
      return closePos <= 0.2;
    case 'tres_alcistas': {
      if (i < 2 || !contiguous(i - 2, i)) return false;
      for (let j = i - 2; j <= i; j++) {
        const b = series.fives[j];
        if (!b || !b.complete || !(b.c > b.o)) return false;
      }
      return true;
    }
    case 'tres_bajistas': {
      if (i < 2 || !contiguous(i - 2, i)) return false;
      for (let j = i - 2; j <= i; j++) {
        const b = series.fives[j];
        if (!b || !b.complete || !(b.c < b.o)) return false;
      }
      return true;
    }
    case 'tres_a_favor': {
      if (i < 2 || !contiguous(i - 2, i)) return false;
      for (let j = i - 2; j <= i; j++) {
        const b = series.fives[j];
        if (!b || !b.complete || (long ? !(b.c > b.o) : !(b.c < b.o))) return false;
      }
      return true;
    }
    case 'ruptura_alcista': {
      if (i < 3 || !contiguous(i - 3, i)) return false;
      let high = -Infinity;
      for (let j = i - 3; j < i; j++) {
        const b = series.fives[j];
        if (!b || !b.complete) return false;
        if (b.h > high) high = b.h;
      }
      return bar.c > high;
    }
    case 'ruptura_bajista': {
      if (i < 3 || !contiguous(i - 3, i)) return false;
      let low = Infinity;
      for (let j = i - 3; j < i; j++) {
        const b = series.fives[j];
        if (!b || !b.complete) return false;
        if (b.l < low) low = b.l;
      }
      return bar.c < low;
    }
    case 'ruptura_a_favor': {
      if (i < 3 || !contiguous(i - 3, i)) return false;
      let level = long ? -Infinity : Infinity;
      for (let j = i - 3; j < i; j++) {
        const b = series.fives[j];
        if (!b || !b.complete) return false;
        if (long ? b.h > level : b.l < level) level = long ? b.h : b.l;
      }
      return long ? bar.c > level : bar.c < level;
    }
    case 'ema_alcista': {
      const e = series.ema20[i];
      return e != null && bar.c > e;
    }
    case 'ema_bajista': {
      const e = series.ema20[i];
      return e != null && bar.c < e;
    }
    case 'delta_positivo':
      return bar.delta !== null && bar.delta > 0;
    case 'delta_negativo':
      return bar.delta !== null && bar.delta < 0;
    case 'rango_amplio': {
      const avg = series.avgRange14[i];
      return avg != null && avg > 0 && range >= avg * 1.5;
    }
    case 'rango_estrecho': {
      const avg = series.avgRange14[i];
      return avg != null && avg > 0 && range <= avg * 0.7;
    }
    default:
      return false;
  }
}

function trendPasses(
  bar: FiveBar,
  i: number,
  cfg: BacktestConfig,
  direction: BacktestDirection,
  emaFast: Array<number | null> | null,
  emaSlow: Array<number | null> | null,
): boolean {
  if (cfg.emaFilter === 'ninguno') return true;
  if (!emaFast || !emaSlow) return false;

  const fast = emaFast[i];
  const slow = emaSlow[i];
  if (fast == null || slow == null) return false;

  if (direction === 'LONG') {
    if (!(bar.c > fast && bar.c > slow)) return false;
    if (cfg.emaFilter === 'alineadas' && !(fast > slow)) return false;
  } else {
    if (!(bar.c < fast && bar.c < slow)) return false;
    if (cfg.emaFilter === 'alineadas' && !(fast < slow)) return false;
  }

  return true;
}

function h1DirectionAt(series: Series, i: number, basis: BacktestH1Basis): 1 | -1 | 0 {
  return basis === 'cerrada' ? series.h1Closed[i]! : series.h1Current[i]!;
}

function h1Passes(series: Series, i: number, cfg: BacktestConfig, direction: BacktestDirection): boolean {
  if (cfg.h1Filter === 'ninguno') return true;
  const dir = h1DirectionAt(series, i, cfg.h1Basis);
  if (dir === 0) return false;
  return direction === 'LONG' ? dir > 0 : dir < 0;
}

function dailyPasses(series: Series, i: number, cfg: BacktestConfig, direction: BacktestDirection): boolean {
  if (cfg.dailyFilter === 'ninguno') return true;
  const dir = dailyDirectionAt(series, i, cfg.dailyBasis);
  if (dir === 0) return false;
  return direction === 'LONG' ? dir > 0 : dir < 0;
}

function volumeProfilePasses(
  profile: VolumeProfileStats | null,
  close: number,
  direction: BacktestDirection,
  mode: BacktestVolumeProfile,
): boolean {
  if (mode === 'ninguno') return true;
  if (!profile) return false;
  if (mode === 'poc') return direction === 'LONG' ? close > profile.poc : close < profile.poc;
  return direction === 'LONG' ? close > profile.vah : close < profile.val;
}

interface SimResult {
  exitTs: number;
  exitPrice: number;
  exitReason: BacktestExitReason;
  ambiguous: boolean;
  barsHeld: number;
}

function simulateExit(
  raw: RawBar[],
  entryTs: number,
  entryPrice: number,
  direction: BacktestDirection,
  cfg: BacktestConfig,
  tickSize: number,
): SimResult | null {
  const dir = direction === 'LONG' ? 1 : -1;
  const slip = cfg.slippage * tickSize;
  const fill = entryPrice + dir * slip;
  const stop = fill - dir * cfg.stopTicks * tickSize;
  const target = fill + dir * cfg.targetTicks * tickSize;
  const deadline = entryTs + cfg.hold * 60_000;

  let j = lowerBoundRaw(raw, entryTs);
  if (j >= raw.length) return null;

  let last: RawBar | null = null;
  let bars = 0;

  for (; j < raw.length; j++) {
    const b = raw[j]!;
    if (b.ts >= deadline) break;
    last = b;
    bars++;

    let exitPrice: number | null = null;
    let exitReason: BacktestExitReason | null = null;
    let ambiguous = false;

    if (dir === 1) {
      if (b.o <= stop) {
        exitPrice = b.o;
        exitReason = 'stop';
      } else if (b.o >= target) {
        exitPrice = b.o;
        exitReason = 'objetivo';
      } else {
        const hitStop = b.l <= stop;
        const hitTarget = b.h >= target;
        if (hitStop && hitTarget) {
          exitPrice = stop;
          exitReason = 'stop';
          ambiguous = true;
        } else if (hitStop) {
          exitPrice = stop;
          exitReason = 'stop';
        } else if (hitTarget) {
          exitPrice = target;
          exitReason = 'objetivo';
        }
      }
    } else {
      if (b.o >= stop) {
        exitPrice = b.o;
        exitReason = 'stop';
      } else if (b.o <= target) {
        exitPrice = b.o;
        exitReason = 'objetivo';
      } else {
        const hitStop = b.h >= stop;
        const hitTarget = b.l <= target;
        if (hitStop && hitTarget) {
          exitPrice = stop;
          exitReason = 'stop';
          ambiguous = true;
        } else if (hitStop) {
          exitPrice = stop;
          exitReason = 'stop';
        } else if (hitTarget) {
          exitPrice = target;
          exitReason = 'objetivo';
        }
      }
    }

    if (exitPrice !== null && exitReason !== null) {
      const exitFill = exitPrice - dir * slip;
      return { exitTs: b.ts, exitPrice: exitFill, exitReason, ambiguous, barsHeld: bars };
    }
  }

  if (!last) return null;

  const next = raw[j];
  if (next && next.ts >= deadline) {
    const exitFill = last.c - dir * slip;
    return { exitTs: deadline, exitPrice: exitFill, exitReason: 'tiempo', ambiguous: false, barsHeld: bars };
  }

  const exitFill = last.c - dir * slip;
  return { exitTs: last.ts, exitPrice: exitFill, exitReason: 'fin_de_datos', ambiguous: false, barsHeld: bars };
}

/**
 * Salida al cierre de la vela de 5 m de entrada: se entra en su apertura y se
 * cierra con su ultimo precio. No se mira objetivo ni stop; el deslizamiento se
 * aplica igual en los dos lados.
 */
function simulateNextCandle(
  next: FiveBar,
  direction: BacktestDirection,
  cfg: BacktestConfig,
  tickSize: number,
): SimResult {
  const dir = direction === 'LONG' ? 1 : -1;
  const slip = cfg.slippage * tickSize;
  return {
    exitTs: next.ts + FIVE_MS,
    exitPrice: next.c - dir * slip,
    exitReason: 'cierre_m5',
    ambiguous: false,
    barsHeld: 1,
  };
}

/**
 * Gestion sobre velas M5 despues de entrar en la apertura.
 *
 * El stop inicial y el objetivo siguen activos, pero despues de cada M5 cerrada
 * el stop puede subir (largo) o bajar (corto) de forma irrevocable:
 *
 *   - `be`: se pone en el precio de entrada al ir `manageStartTicks` a favor.
 *   - `intermedio`: se pone en el punto medio entre entrada y el mejor extremo
 *     favorable (bloquea la mitad de lo recorrido a favor).
 *   - `maximo`: sigue al mejor extremo favorable a `manageTrailTicks` de
 *     distancia; con 0 queda justo en el extremo.
 *
 * El stop movido se calcula al CERRAR la vela: no se usa el maximo de una vela
 * para salir dentro de esa misma vela. Son las M5 posteriores las que lo
 * gatillan, y cada nueva M5 puede volver a moverlo si el extremo favorable
 * mejora. Si en una misma vela toca stop movido y objetivo, se cuenta el stop
 * (orden conservador) y la operacion queda marcada como ambigua, igual que en
 * `barreras`. En una apertura con hueco peor que el stop se sale a la apertura.
 */
function simulateManagedFive(
  fives: FiveBar[],
  entryIndex: number,
  direction: BacktestDirection,
  cfg: BacktestConfig,
  tickSize: number,
): SimResult | null {
  const entryBar = fives[entryIndex];
  if (!entryBar || !entryBar.complete) return null;

  const dir = direction === 'LONG' ? 1 : -1;
  const slip = cfg.slippage * tickSize;
  const entryTs = entryBar.ts;
  const fill = entryBar.o + dir * slip;
  const initialStop = fill - dir * cfg.stopTicks * tickSize;
  const target = fill + dir * cfg.targetTicks * tickSize;
  const deadline = entryTs + cfg.hold * 60_000;

  let activeStop = initialStop;
  let managedStop = false;
  let best = fill;
  let last: FiveBar | null = null;
  let bars = 0;

  const exit = (
    price: number,
    exitTs: number,
    exitReason: BacktestExitReason,
    ambiguous = false,
  ): SimResult => ({
    exitTs,
    exitPrice: price - dir * slip,
    exitReason,
    ambiguous,
    barsHeld: bars,
  });

  for (let j = entryIndex; j < fives.length; j++) {
    const b = fives[j]!;
    if (b.ts >= deadline) {
      if (!last) return null;
      return exit(last.c, deadline, 'tiempo');
    }
    // Una vela a medias no sirve ni para entrar ni para gatillar: su maximo y
    // minimo todavia no son los de la vela M5 final.
    if (!b.complete) {
      if (j === entryIndex) return null;
      break;
    }

    bars++;
    last = b;
    const stopReason: BacktestExitReason = managedStop ? 'gestion' : 'stop';

    // Hueco de apertura peor que el stop/objetivo: se ejecuta a la apertura.
    if (dir === 1) {
      if (b.o <= activeStop) return exit(b.o, b.ts, stopReason);
      if (b.o >= target) return exit(b.o, b.ts, 'objetivo');
    } else {
      if (b.o >= activeStop) return exit(b.o, b.ts, stopReason);
      if (b.o <= target) return exit(b.o, b.ts, 'objetivo');
    }

    const hitStop = dir === 1 ? b.l <= activeStop : b.h >= activeStop;
    const hitTarget = dir === 1 ? b.h >= target : b.l <= target;
    if (hitStop && hitTarget) {
      // Sin datos intravela no se sabe cual toco primero: se cobra el stop.
      return exit(activeStop, b.ts, stopReason, true);
    }
    if (hitStop) return exit(activeStop, b.ts, stopReason);
    if (hitTarget) return exit(target, b.ts, 'objetivo');

    // La vela no saco al precio. Se actualiza el mejor extremo favorable y,
    // solo despues de cerrarla, se permite mover el stop para las siguientes.
    if (dir === 1) best = Math.max(best, b.h);
    else best = Math.min(best, b.l);

    const favorableTicks = (dir * (best - fill)) / tickSize;
    if (favorableTicks + 1e-9 >= cfg.manageStartTicks) {
      let candidate: number;
      if (cfg.manageMode === 'be') candidate = fill;
      else if (cfg.manageMode === 'intermedio') candidate = (fill + best) / 2;
      else candidate = best - dir * cfg.manageTrailTicks * tickSize;

      // Solo se mueve a favor de la posicion; nunca se afloja el stop.
      if (dir === 1 ? candidate > activeStop + 1e-9 : candidate < activeStop - 1e-9) {
        activeStop = candidate;
        managedStop = true;
      }
    }
  }

  if (!last) return null;
  return exit(last.c, last.ts + FIVE_MS, 'fin_de_datos');
}

function median(values: number[], digits: 1 | 2 = 2): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  const v = s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
  return digits === 1 ? round1(v) : round2(v);
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function emptySummary(): BacktestSummary {
  return {
    signals: 0,
    trades: 0,
    wins: 0,
    losses: 0,
    breakeven: 0,
    winRate: null,
    grossPnl: 0,
    commission: 0,
    netPnl: 0,
    profitFactor: null,
    expectancy: null,
    avgWin: null,
    avgLoss: null,
    medianNet: null,
    medianTicks: null,
    avgTicks: null,
    maxDrawdown: 0,
    days: 0,
    avgDurationMin: null,
    ambiguous: 0,
    ambiguousPct: null,
    unresolved: 0,
    clipped: 0,
  };
}

function summarize(trades: BacktestTrade[], signals: number): BacktestSummary {
  if (trades.length === 0) return { ...emptySummary(), signals };

  const wins = trades.filter((t) => t.netPnl > 0);
  const losses = trades.filter((t) => t.netPnl < 0);
  const breakeven = trades.filter((t) => t.netPnl === 0);

  const grossWin = wins.reduce((a, t) => a + t.netPnl, 0);
  const grossLoss = losses.reduce((a, t) => a - t.netPnl, 0);
  const netPnl = round2(trades.reduce((a, t) => a + t.netPnl, 0));
  const grossPnl = round2(trades.reduce((a, t) => a + t.grossPnl, 0));
  const commission = round2(trades.reduce((a, t) => a + t.commission, 0));

  let cumulative = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const t of trades) {
    cumulative += t.netPnl;
    if (cumulative > peak) peak = cumulative;
    const dd = peak - cumulative;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }

  const durations = trades.map((t) => Math.max(0, (t.exitTs - t.entryTs) / 60_000));
  const ambiguous = trades.filter((t) => t.ambiguous).length;
  const days = new Set(trades.map((t) => t.marketDate)).size;

  return {
    signals,
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    breakeven: breakeven.length,
    winRate: round4(wins.length / trades.length),
    grossPnl,
    commission,
    netPnl,
    profitFactor: grossLoss > 0 ? round2(grossWin / grossLoss) : null,
    expectancy: round2(netPnl / trades.length),
    avgWin: wins.length ? round2(grossWin / wins.length) : null,
    avgLoss: losses.length ? round2(-grossLoss / losses.length) : null,
    medianNet: median(trades.map((t) => t.netPnl), 2),
    medianTicks: median(trades.map((t) => t.netTicks), 1),
    avgTicks: round1(mean(trades.map((t) => t.netTicks))!),
    maxDrawdown: round2(maxDrawdown),
    days,
    avgDurationMin: round1(mean(durations)!),
    ambiguous,
    ambiguousPct: round4(ambiguous / trades.length),
    unresolved: trades.filter((t) => t.exitReason === 'fin_de_datos').length,
    clipped: trades.filter((t) => t.clipped).length,
  };
}

function sessionRows(trades: BacktestTrade[], order: SessionName[]): BacktestSessionRow[] {
  const buckets = new Map<SessionName, BacktestTrade[]>();
  for (const t of trades) {
    const list = buckets.get(t.session);
    if (list) list.push(t);
    else buckets.set(t.session, [t]);
  }

  const rows: BacktestSessionRow[] = [];
  for (const session of order) {
    const list = buckets.get(session);
    if (!list || list.length === 0) continue;
    const wins = list.filter((t) => t.netPnl > 0).length;
    const grossWin = list.filter((t) => t.netPnl > 0).reduce((a, t) => a + t.netPnl, 0);
    const grossLoss = list.filter((t) => t.netPnl < 0).reduce((a, t) => a - t.netPnl, 0);
    rows.push({
      session,
      trades: list.length,
      wins,
      winRate: round4(wins / list.length),
      netPnl: round2(list.reduce((a, t) => a + t.netPnl, 0)),
      profitFactor: grossLoss > 0 ? round2(grossWin / grossLoss) : null,
      medianNet: median(list.map((t) => t.netPnl), 2),
    });
  }
  return rows;
}

const SESSION_ORDER: SessionName[] = ['ASIA', 'LONDON', 'NY_AM', 'NY_LUNCH', 'NY_PM', 'OUTSIDE'];

interface Trap2H1 {
  ts: number;
  o: number;
  h: number;
  l: number;
  c: number;
  lastFiveIndex: number;
  dir: 1 | -1;
}

/**
 * Velas H1 cerradas y fuertes construidas a partir de las M5 completas de la
 * hora: exactamente 12 velas contiguas, cuerpo >= 50% del rango y cierre en el
 * 25% extremo. Devuelven la direccion de la operacion (a favor de esa H1).
 */
function trap2H1s(series: Series): Trap2H1[] {
  const groups = new Map<number, Array<{ b: FiveBar; i: number }>>();

  for (let i = 0; i < series.fives.length; i++) {
    const b = series.fives[i]!;
    if (!b.complete) continue;
    const hk = Math.floor(b.ts / HOUR_MS);
    let a = groups.get(hk);
    if (!a) {
      a = [];
      groups.set(hk, a);
    }
    a.push({ b, i });
  }

  const out: Trap2H1[] = [];
  for (const [hk, a] of [...groups.entries()].sort((x, y) => x[0] - y[0])) {
    if (a.length !== 12) continue;
    const start = hk * HOUR_MS;
    let ok = true;
    for (let k = 0; k < 12; k++) {
      const item = a[k]!;
      if (item.b.ts !== start + k * FIVE_MS) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;

    let h = -Infinity;
    let l = Infinity;
    for (const item of a) {
      h = Math.max(h, item.b.h);
      l = Math.min(l, item.b.l);
    }
    const o = a[0]!.b.o;
    const c = a[11]!.b.c;
    const range = h - l;
    if (!(range > 0)) continue;
    const body = Math.abs(c - o);
    if (!(body / range >= 0.5)) continue;

    const closePos = (c - l) / range;
    let dir: 1 | -1;
    if (c > o) {
      if (!(closePos >= 0.75)) continue;
      dir = 1;
    } else if (c < o) {
      if (!(closePos <= 0.25)) continue;
      dir = -1;
    } else {
      continue;
    }

    out.push({ ts: start, o, h, l, c, lastFiveIndex: a[11]!.i, dir });
  }

  return out;
}

/**
 * Trampa 2: entra al cierre de la primera M1 de la hora tras una H1 fuerte,
 * sale al cierre de la primera M5 y aplica stop fijo / cola de M1 / cola con
 * tope. Reutiliza filtros, limites y tope diario del motor normal.
 */
export function runTrap2(
  cfg: BacktestConfig,
  spec: Instrument,
  series: Series,
  emaFast: Array<number | null> | null,
  emaSlow: Array<number | null> | null,
): BacktestReport {
  const trades: BacktestTrade[] = [];
  const sessionCount = new Map<string, number>();
  const dayCount = new Map<string, number>();
  const sessionPnl = new Map<string, number>();
  const dayPnl = new Map<string, number>();
  const hourCount = new Map<number, number>();
  const hourLosses = new Map<number, number>();
  const consecLossDay = new Map<string, number>();
  const skipped = { busy: 0, limits: 0, noData: 0 };

  let signals = 0;
  let busyUntil = -Infinity;
  let lastEntryM15: number | null = null;

  const rawByTs = new Map(series.raw.map((r) => [r.ts, r]));
  const fiveByTs = new Map(series.fives.map((b) => [b.ts, b]));

  // Perfil de volumen en curso hasta el cierre de la M5 anterior a la H1.
  let devProfileDay: string | null = null;
  let devProfileAcc: VolumeProfileAcc | null = null;
  let devCursor = 0;
  const ensureDevProfile = (ts: number): void => {
    while (devCursor < series.fives.length && series.fives[devCursor]!.ts < ts) {
      const b = series.fives[devCursor]!;
      if (b.complete) {
        const d = marketDate(b.ts);
        if (d !== devProfileDay) {
          devProfileDay = d;
          devProfileAcc = newVolumeProfile(spec.tickSize);
        }
        addBarToVolumeProfile(devProfileAcc!, b);
      }
      devCursor++;
    }
  };

  const h1s = trap2H1s(series);

  for (const h of h1s) {
    const t = h.ts + HOUR_MS;
    const entryTs = t + MIN_MS;
    const day = marketDate(entryTs);

    if (cfg.from && day < cfg.from) continue;
    if (cfg.to && day > cfg.to) continue;

    const session = sessionOf(entryTs);
    if (cfg.session !== 'TODAS' && session !== cfg.session) continue;
    if (!inTimeWindow(entryTs, cfg)) continue;

    let signalDir = h.dir;
    if (cfg.direction === 'LONG' && signalDir < 0) continue;
    if (cfg.direction === 'SHORT' && signalDir > 0) continue;
    if (cfg.direction === 'DIARIA') {
      const dailyDir = dailyDirectionAt(series, h.lastFiveIndex, cfg.dailyBasis);
      if (dailyDir === 0 || dailyDir !== signalDir) continue;
    }

    const mins: RawBar[] = [];
    let ok = true;
    for (let k = 0; k < 5; k++) {
      const m = rawByTs.get(t + k * MIN_MS);
      if (!m) {
        ok = false;
        break;
      }
      mins.push(m);
    }
    if (!ok) continue;

    const m1 = mins[0]!;
    const r1 = m1.h - m1.l;
    if (!(r1 > 0)) continue;

    if (signalDir === 1) {
      if (!(m1.h > m1.o && m1.c < m1.o && (m1.h - m1.c) >= 0.5 * r1)) continue;
    } else {
      if (!(m1.l < m1.o && m1.c > m1.o && (m1.c - m1.l) >= 0.5 * r1)) continue;
    }

    const firstFive = fiveByTs.get(t);
    if (!firstFive || !firstFive.complete) continue;

    const lastFive = series.fives[h.lastFiveIndex];
    if (!lastFive) continue;
    const tradeDirection: BacktestDirection = signalDir === 1 ? 'LONG' : 'SHORT';
    if (!trendPasses(lastFive, h.lastFiveIndex, cfg, tradeDirection, emaFast, emaSlow)) continue;
    if (!dailyPasses(series, h.lastFiveIndex, cfg, tradeDirection)) continue;

    if (
      cfg.avoidLongAfterBearishSweep &&
      signalDir === 1 &&
      m15CodeAt(series, entryTs) === 'barrido_bajista'
    ) {
      continue;
    }
    if (cfg.minFavor > 0 || cfg.h1NoContra) {
      const alignment = alignmentAt(cfg.symbol, entryTs, tradeDirection);
      if (cfg.minFavor > 0 && alignment.favor < cfg.minFavor) continue;
      if (cfg.h1NoContra && alignment.h1 === 'contra') continue;
    }

    if (cfg.volumeProfile !== 'ninguno') {
      ensureDevProfile(t);
      const profile =
        cfg.volumeProfileBasis === 'en_curso'
          ? devProfileAcc
            ? volumeProfileStats(devProfileAcc)
            : null
          : previousDayProfile(series, day, spec.tickSize);
      if (!volumeProfilePasses(profile, firstFive.c, tradeDirection, cfg.volumeProfile)) continue;
    }

    signals++;

    const sessionKey = `${day}|${session}`;
    const nSession = sessionCount.get(sessionKey) ?? 0;
    const nDay = dayCount.get(day) ?? 0;
    const pnlSession = sessionPnl.get(sessionKey) ?? 0;
    const pnlDay = dayPnl.get(day) ?? 0;
    const m15Key = Math.floor(entryTs / M15_MS);
    const hourKey = Math.floor(entryTs / HOUR_MS);
    const nHour = hourCount.get(hourKey) ?? 0;
    const lHour = hourLosses.get(hourKey) ?? 0;
    const nConsec = consecLossDay.get(day) ?? 0;

    if (
      (cfg.onePerM15 && lastEntryM15 === m15Key) ||
      (cfg.maxSession > 0 && nSession >= cfg.maxSession) ||
      (cfg.maxDay > 0 && nDay >= cfg.maxDay) ||
      (cfg.lossSession > 0 && pnlSession <= -cfg.lossSession) ||
      (cfg.lossDay > 0 && pnlDay <= -cfg.lossDay) ||
      (cfg.maxOpsH1 > 0 && nHour >= cfg.maxOpsH1) ||
      (cfg.maxLossH1 > 0 && lHour >= cfg.maxLossH1) ||
      (cfg.maxConsecLoss > 0 && nConsec >= cfg.maxConsecLoss)
    ) {
      skipped.limits++;
      continue;
    }

    // Una operacion a la vez. La salida es a lo mas a los cinco minutos, por lo
    // que una hora distinta nunca se superpone; esto solo protege datos raros.
    if (entryTs < busyUntil) {
      skipped.busy++;
      continue;
    }

    const dir = signalDir === 1 ? 1 : -1;
    const slip = cfg.slippage * spec.tickSize;
    const fillEntry = m1.c + dir * slip;

    const tailStop = signalDir === 1 ? m1.l : m1.h;
    const tailTicks = Math.max(1, Math.round(Math.abs(m1.c - tailStop) / spec.tickSize));
    let stop: number;
    if (cfg.stopMode === 'cola_m1') {
      stop = tailStop;
    } else if (cfg.stopMode === 'cola_m1_tope') {
      stop = fillEntry - dir * Math.min(tailTicks, cfg.stopTicks) * spec.tickSize;
    } else {
      stop = fillEntry - dir * cfg.stopTicks * spec.tickSize;
    }

    let exitPrice = firstFive.c - dir * slip;
    let exitTs = t + FIVE_MS;
    let exitReason: BacktestExitReason = 'cierre_m5';

    // Stop solo se prueba con las M1 nativas siguientes a la de senal. Si el
    // minimo/maximo toca el nivel, se sale a ese nivel (sin hueco de apertura).
    for (const m of mins.slice(1)) {
      if (dir === 1) {
        if (m.l <= stop) {
          exitPrice = stop - dir * slip;
          exitTs = m.ts + MIN_MS;
          exitReason = 'stop';
          break;
        }
      } else {
        if (m.h >= stop) {
          exitPrice = stop - dir * slip;
          exitTs = m.ts + MIN_MS;
          exitReason = 'stop';
          break;
        }
      }
    }

    let grossPnl = round2(dir * (exitPrice - fillEntry) * spec.pointValue);
    let netPnl = round2(grossPnl - cfg.commission);
    let clipped = false;

    if (cfg.lossDay > 0 && netPnl < 0) {
      const remaining = round2(Math.max(0, cfg.lossDay + pnlDay));
      if (netPnl < -remaining) {
        netPnl = round2(-remaining);
        grossPnl = round2(netPnl + cfg.commission);
        clipped = true;
      }
    }

    const trade: BacktestTrade = {
      id: trades.length + 1,
      signalTs: t,
      entryTs,
      exitTs,
      direction: tradeDirection,
      entryPrice: round2(fillEntry),
      exitPrice: round2(exitPrice),
      stopPrice: round2(stop),
      targetPrice: round2(fillEntry + dir * cfg.targetTicks * spec.tickSize),
      exitReason,
      ambiguous: false,
      clipped,
      grossPnl,
      commission: round2(cfg.commission),
      netPnl,
      ticks: round1(clipped ? grossPnl / (spec.tickSize * spec.pointValue) : dir * (exitPrice - fillEntry) / spec.tickSize),
      netTicks: round1(netPnl / (spec.tickSize * spec.pointValue)),
      barsHeld: 1,
      marketDate: day,
      session,
    };

    trades.push(trade);
    busyUntil = exitTs;
    lastEntryM15 = m15Key;
    sessionCount.set(sessionKey, nSession + 1);
    dayCount.set(day, nDay + 1);
    hourCount.set(hourKey, nHour + 1);
    if (netPnl < 0) hourLosses.set(hourKey, lHour + 1);
    consecLossDay.set(day, netPnl < 0 ? nConsec + 1 : 0);
    sessionPnl.set(sessionKey, round2(pnlSession + netPnl));
    dayPnl.set(day, round2(pnlDay + netPnl));
  }

  return buildReport(cfg, spec, series, trades, signals, skipped);
}

/**
 * Ejecuta el backtest. `query` puede traer strings tal cual llegan de la URL;
 * aqui se validan y se convierten a numeros con topes razonables.
 */
export function runBacktest(symbol: string, query: Record<string, unknown> = {}): BacktestReport {
  const cfg = parseConfig(symbol, query);
  const spec = instrumentOf(cfg.symbol);
  if (!spec) {
    throw new Error(`No hay especificacion de tick y valor para ${cfg.symbol}`);
  }

  const tickValue = spec.tickSize * spec.pointValue;
  const series = seriesFor(cfg.symbol);
  const closes = cfg.emaFilter === 'ninguno' ? null : series.fives.map((b) => b.c);
  const emaFast = closes ? emaSeries(closes, cfg.emaFast) : null;
  const emaSlow = closes ? emaSeries(closes, cfg.emaSlow) : null;

  if (cfg.pattern === 'trampa2') {
    return runTrap2(cfg, spec, series, emaFast, emaSlow);
  }

  const trades: BacktestTrade[] = [];

  const sessionCount = new Map<string, number>();
  const dayCount = new Map<string, number>();
  const sessionPnl = new Map<string, number>();
  const dayPnl = new Map<string, number>();
  const hourCount = new Map<number, number>();
  const hourLosses = new Map<number, number>();
  const consecLossDay = new Map<string, number>();
  const skipped = { busy: 0, limits: 0, noData: 0 };

  let signals = 0;
  let busyUntil = -Infinity;
  let lastEntryM15: number | null = null;

  // Perfil de volumen en curso de la jornada. Se actualiza con cada M5
  // completa, antes de evaluar filtros, para que al llegar a la senal contenga
  // exactamente el volumen ya conocido hasta el cierre de esa vela.
  const trackDevProfile = cfg.volumeProfile !== 'ninguno' && cfg.volumeProfileBasis === 'en_curso';
  let devProfileDay: string | null = null;
  let devProfileAcc: VolumeProfileAcc | null = null;

  for (let i = 0; i < series.fives.length - 1; i++) {
    const bar = series.fives[i]!;
    if (!bar.complete) continue;

    if (trackDevProfile) {
      const barDay = marketDate(bar.ts);
      if (barDay !== devProfileDay) {
        devProfileDay = barDay;
        devProfileAcc = newVolumeProfile(spec.tickSize);
      }
      addBarToVolumeProfile(devProfileAcc!, bar);
    }

    const next = series.fives[i + 1]!;
    const entryTs = bar.ts + FIVE_MS;
    if (next.ts !== entryTs) continue;

    const day = marketDate(entryTs);
    if (cfg.from && day < cfg.from) continue;
    if (cfg.to && day > cfg.to) continue;

    const session = sessionOf(entryTs);
    if (cfg.session !== 'TODAS' && session !== cfg.session) continue;
    if (!inTimeWindow(entryTs, cfg)) continue;

    let tradeDirection: BacktestDirection;
    if (cfg.direction === 'H1') {
      const h1Dir = h1DirectionAt(series, i, cfg.h1Basis);
      if (h1Dir === 0) continue;
      tradeDirection = h1Dir > 0 ? 'LONG' : 'SHORT';
    } else if (cfg.direction === 'DIARIA') {
      const dailyDir = dailyDirectionAt(series, i, cfg.dailyBasis);
      if (dailyDir === 0) continue;
      tradeDirection = dailyDir > 0 ? 'LONG' : 'SHORT';
    } else {
      tradeDirection = cfg.direction;
    }

    if (!matchesPattern(series, i, cfg, tradeDirection)) continue;
    if (!trendPasses(bar, i, cfg, tradeDirection, emaFast, emaSlow)) continue;
    if (!h1Passes(series, i, cfg, tradeDirection)) continue;
    if (!dailyPasses(series, i, cfg, tradeDirection)) continue;

    // Filtros que replica la variante D/F sobre operaciones reales: alineacion
    // multi-marco con velas cerradas, H1 de la pila no en contra y, en D, no
    // comprar despues de un barrido bajista de maximos en M15.
    if (
      cfg.avoidLongAfterBearishSweep &&
      tradeDirection === 'LONG' &&
      m15CodeAt(series, entryTs) === 'barrido_bajista'
    ) {
      continue;
    }
    if (cfg.minFavor > 0 || cfg.h1NoContra) {
      const alignment = alignmentAt(cfg.symbol, entryTs, tradeDirection);
      if (cfg.minFavor > 0 && alignment.favor < cfg.minFavor) continue;
      if (cfg.h1NoContra && alignment.h1 === 'contra') continue;
    }

    if (cfg.volumeProfile !== 'ninguno') {
      const profile =
        cfg.volumeProfileBasis === 'en_curso'
          ? devProfileAcc
            ? volumeProfileStats(devProfileAcc)
            : null
          : previousDayProfile(series, day, spec.tickSize);
      if (!volumeProfilePasses(profile, bar.c, tradeDirection, cfg.volumeProfile)) continue;
    }

    signals++;

    // Con salida a la proxima M5 hace falta que esa vela exista completa:
    // entrar en una vela a medias no seria entrar en una M5.
    if ((cfg.exitMode === 'siguiente_vela' || cfg.exitMode === 'gestion_m5') && !next.complete) {
      skipped.noData++;
      continue;
    }

    // Una posicion a la vez. Si la anterior sigue abierta en el momento de
    // entrar, la senal se descarta: no se apilan operaciones ni se promedian
    // entradas. Con salida por barreras se guarda el margen de la vela nativa
    // (el toque puede ocurrir despues de la apertura). Con cierre a la proxima
    // M5 se permite entrar justo al cerrar la anterior y abrir la siguiente.
    const overlaps = cfg.exitMode === 'siguiente_vela' ? entryTs < busyUntil : entryTs <= busyUntil;
    if (overlaps) {
      skipped.busy++;
      continue;
    }

    const sessionKey = `${day}|${session}`;
    const nSession = sessionCount.get(sessionKey) ?? 0;
    const nDay = dayCount.get(day) ?? 0;
    const pnlSession = sessionPnl.get(sessionKey) ?? 0;
    const pnlDay = dayPnl.get(day) ?? 0;
    const m15Key = Math.floor(entryTs / M15_MS);
    const hourKey = Math.floor(entryTs / HOUR_MS);
    const nHour = hourCount.get(hourKey) ?? 0;
    const lHour = hourLosses.get(hourKey) ?? 0;
    const nConsec = consecLossDay.get(day) ?? 0;

    if (
      (cfg.onePerM15 && lastEntryM15 === m15Key) ||
      (cfg.maxSession > 0 && nSession >= cfg.maxSession) ||
      (cfg.maxDay > 0 && nDay >= cfg.maxDay) ||
      (cfg.lossSession > 0 && pnlSession <= -cfg.lossSession) ||
      (cfg.lossDay > 0 && pnlDay <= -cfg.lossDay) ||
      (cfg.maxOpsH1 > 0 && nHour >= cfg.maxOpsH1) ||
      (cfg.maxLossH1 > 0 && lHour >= cfg.maxLossH1) ||
      (cfg.maxConsecLoss > 0 && nConsec >= cfg.maxConsecLoss)
    ) {
      skipped.limits++;
      continue;
    }

    const entryPrice = next.o;
    const sim =
      cfg.exitMode === 'siguiente_vela'
        ? simulateNextCandle(next, tradeDirection, cfg, spec.tickSize)
        : cfg.exitMode === 'gestion_m5'
          ? simulateManagedFive(series.fives, i + 1, tradeDirection, cfg, spec.tickSize)
          : simulateExit(series.raw, entryTs, entryPrice, tradeDirection, cfg, spec.tickSize);
    if (!sim) {
      skipped.noData++;
      continue;
    }

    const dir = tradeDirection === 'LONG' ? 1 : -1;
    const slip = cfg.slippage * spec.tickSize;
    const fillEntry = entryPrice + dir * slip;
    let grossPnl = round2(dir * (sim.exitPrice - fillEntry) * spec.pointValue);
    let netPnl = round2(grossPnl - cfg.commission);
    let clipped = false;

    // Tope diario duro: si la operacion cruza -lossDay, se cierra exactamente
    // en -lossDay (en neto) y la jornada queda bloqueada para nuevas entradas.
    if (cfg.lossDay > 0 && netPnl < 0) {
      const remaining = round2(Math.max(0, cfg.lossDay + pnlDay));
      if (netPnl < -remaining) {
        netPnl = round2(-remaining);
        grossPnl = round2(netPnl + cfg.commission);
        clipped = true;
      }
    }
    const exitPrice = clipped
      ? round2(fillEntry + dir * (grossPnl / spec.pointValue))
      : round2(sim.exitPrice);
    const trade: BacktestTrade = {
      id: trades.length + 1,
      signalTs: bar.ts,
      entryTs,
      exitTs: sim.exitTs,
      direction: tradeDirection,
      entryPrice: round2(fillEntry),
      exitPrice,
      stopPrice: round2(fillEntry - dir * cfg.stopTicks * spec.tickSize),
      targetPrice: round2(fillEntry + dir * cfg.targetTicks * spec.tickSize),
      exitReason: sim.exitReason,
      ambiguous: sim.ambiguous,
      clipped,
      grossPnl,
      commission: round2(cfg.commission),
      netPnl,
      ticks: round1(clipped ? grossPnl / tickValue : dir * (sim.exitPrice - fillEntry) / spec.tickSize),
      netTicks: round1(netPnl / tickValue),
      barsHeld: sim.barsHeld,
      marketDate: day,
      session,
    };

    trades.push(trade);
    busyUntil = sim.exitTs;
    lastEntryM15 = m15Key;
    sessionCount.set(sessionKey, nSession + 1);
    dayCount.set(day, nDay + 1);
    hourCount.set(hourKey, nHour + 1);
    if (netPnl < 0) hourLosses.set(hourKey, lHour + 1);
    consecLossDay.set(day, netPnl < 0 ? nConsec + 1 : 0);
    sessionPnl.set(sessionKey, round2(pnlSession + netPnl));
    dayPnl.set(day, round2(pnlDay + netPnl));
  }

  return buildReport(cfg, spec, series, trades, signals, skipped);
}

function buildReport(
  cfg: BacktestConfig,
  spec: Instrument,
  series: Series,
  trades: BacktestTrade[],
  signals: number,
  skipped: { busy: number; limits: number; noData: number },
): BacktestReport {
  const summary = summarize(trades, signals);

  let cumulative = 0;
  const equity = trades.map((t) => {
    cumulative = round2(cumulative + t.netPnl);
    return { ts: t.exitTs, pnl: t.netPnl, cumulative };
  });

  const raw = series.raw;
  const first = raw[0];
  const last = raw[raw.length - 1];

  return {
    config: cfg,
    data: {
      symbol: cfg.symbol,
      rawBars: raw.length,
      fiveMinuteBars: series.fives.length,
      completeFiveMinuteBars: series.fives.filter((b) => b.complete).length,
      from: first?.ts ?? 0,
      to: last?.ts ?? 0,
      tickSize: spec.tickSize,
      tickValue: spec.tickSize * spec.pointValue,
      pointValue: spec.pointValue,
    },
    symbols: barsBySymbol(),
    summary,
    equity,
    bySession: sessionRows(trades, SESSION_ORDER),
    trades,
    skipped,
  };
}

function intIn(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * Velas M5 alrededor de una operación simulada para pintar su recorrido.
 *
 * No decide nada ni vuelve a simular: recorta la misma serie de 5 m que usa
 * el backtest y devuelve las EMAs calculadas sobre el histórico completo. El
 * centro es la vela de entrada (o la que contiene `around` si cae a mitad).
 */
export function backtestCandles(
  symbol: string,
  query: Record<string, unknown> = {},
): BacktestCandlesReport {
  const sym = normalizeSymbol(symbol);
  const series = seriesFor(sym);
  const fives = series.fives;
  const spec = instrumentOf(sym);
  const tickSize = spec?.tickSize ?? 0;
  if (fives.length === 0) {
    return {
      symbol: sym,
      bars: [],
      zones: { ventana: null, jornada: null, jornada_anterior: null, sesion: null, operacion: null },
    };
  }

  const before = intIn(query.before, 72, 0, 300);
  const after = intIn(query.after, 48, 0, 300);
  const fastPeriod = intIn(query.emaFast, 20, 2, 400);
  const slowPeriod = intIn(query.emaSlow, 50, 2, 400);
  const aroundRaw = query.around === undefined || query.around === null || query.around === ''
    ? NaN
    : Number(query.around);

  let center = fives.length - 1;
  if (Number.isFinite(aroundRaw)) {
    let lo = 0;
    let hi = fives.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (fives[mid]!.ts < aroundRaw) lo = mid + 1;
      else hi = mid;
    }
    center = Math.min(fives.length - 1, lo);
    // Si `around` cae dentro de una vela (no justo en su apertura), esa vela
    // es la anterior: el primer inicio >= around ya sería la siguiente.
    if (center > 0 && fives[center]!.ts > aroundRaw) center--;
  }

  // La ventana no cruza un hueco de mercado: si la operación cae al final de
  // una sesión, el gráfico se queda con las velas de esa sesión y no salta a
  // la del día siguiente pegando dos precios que en el mercado no fueron
  // consecutivos. El corte de 20 min separa el mantenimiento y el overnight.
  const GAP_MS = 20 * 60_000;
  let start = center;
  while (start > 0 && center - start < before && fives[start]!.ts - fives[start - 1]!.ts <= GAP_MS) {
    start--;
  }
  let end = center + 1;
  while (end < fives.length && end - (center + 1) < after && fives[end]!.ts - fives[end - 1]!.ts <= GAP_MS) {
    end++;
  }
  const closes = fives.map((b) => b.c);
  const emaFast = emaSeries(closes, fastPeriod);
  const emaSlow = emaSeries(closes, slowPeriod);

  const bars: BacktestCandle[] = [];
  for (let i = start; i < end; i++) {
    const b = fives[i]!;
    bars.push({
      ts: b.ts,
      o: b.o,
      h: b.h,
      l: b.l,
      c: b.c,
      delta: b.delta,
      complete: b.complete,
      emaFast: emaFast[i] ?? null,
      emaSlow: emaSlow[i] ?? null,
    });
  }

  const zoneAnchor = Number.isFinite(aroundRaw) ? aroundRaw : fives[center]!.ts;
  const exitRaw =
    query.exitTs === undefined || query.exitTs === null || query.exitTs === ''
      ? NaN
      : Number(query.exitTs);
  const zoneOperation =
    Number.isFinite(aroundRaw) && Number.isFinite(exitRaw) && exitRaw >= aroundRaw
      ? { from: aroundRaw, to: exitRaw }
      : undefined;
  const zones = chartZones(sym, tickSize, zoneAnchor, zoneOperation, bars[0]?.ts);

  return { symbol: sym, bars, zones };
}
