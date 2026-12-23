export type Severity = 'alert' | 'warn' | 'info' | 'good';
export type FlagKind = 'decision' | 'outcome';

export interface Flag {
  code: string;
  kind: FlagKind;
  severity: Severity;
  title: string;
  detail: string;
}

export interface Review {
  operationId: number;
  flags: Flag[];
  decisionAlerts: number;
}

export interface Operation {
  id: number;
  symbol: string;
  opened_at: number;
  closed_at: number;
  direction: 'LONG' | 'SHORT';
  entry_price: number;
  exit_price: number;
  max_quantity: number;
  fills_count: number;
  gross_pnl: number;
  duration_sec: number;
  session: string;
  market_hour: number;
  review: Review;

  /** Ticks por contrato. null si el contrato no esta en la tabla de instrumentos. */
  ticks: number | null;
  points: number | null;
  tickValue: number | null;
  commission: number;
  netPnl: number;
  /** El bruto original, aunque gross_pnl lleve ya la base elegida. */
  rawGrossPnl: number;
  /** Recorrido mientras estuvo abierta. Solo viene en el listado paginado. */
  excursion?: Excursion;

  /** Etiquetas puestas a esta operacion. Solo vienen en el listado paginado. */
  tags?: string[];
  /** La nota, para el globo del listado. Solo viene en el listado paginado. */
  note?: string;
}

export interface CostSettings {
  commissionPerContract: number;
  /** Perdida maxima de una jornada, en dolares y en positivo. 0 = apagado. */
  dailyLossLimit: number;
}

export type TodayState = 'sin-limite' | 'ok' | 'cerca' | 'pasado';

export interface TodayReport {
  date: string;
  operations: number;
  contracts: number;
  grossPnl: number;
  commission: number;
  netPnl: number;
  limit: number;
  remaining: number | null;
  used: number | null;
  state: TodayState;
}

export interface CostSummary {
  operations: number;
  contracts: number;
  grossPnl: number;
  commission: number;
  netPnl: number;
  commissionShare: number | null;
  ticksWon: number;
  ticksLost: number;
  avgTicksPerTrade: number | null;
  breakevenTicks: number;
}

export interface ExcursionSummary {
  analyzed: number;
  skipped: number;
  wins: { count: number; avgMae: number | null; avgMfe: number | null };
  losses: { count: number; avgMae: number | null; avgMfe: number | null };
  givenBack: number | null;
}

export interface EconomicEvent {
  id: string;
  ts: number;
  title: string;
  impact: string | null;
  currency: string | null;
  source: string | null;
  detail: string | null;
  forecast: number | null;
  previous: number | null;
  actual: number | null;
  unit: string | null;
  precision_digits: number | null;
  preliminary: number | null;
  reference_period: string | null;
  previous_revised_from: number | null;
  revision: string | null;
  event_key: string | null;
}

export interface MarketHoliday {
  id: string;
  exchange: string;
  name: string;
  day: string;
  from_ts: number;
  to_ts: number;
  full_day: number;
  source: string | null;
}

export interface CalendarStatus {
  total: number;
  coverTo: number | null;
  upcoming: EconomicEvent[];
  activeNow: Array<{ event: EconomicEvent; minutesTo: number }>;
  blackout: { beforeMin: number; afterMin: number };
}

export interface NewsImpact {
  inside: { count: number; pnl: number; median: number | null };
  outside: { count: number; pnl: number; median: number | null };
}

export interface ScratchCase {
  id: number;
  openedAt: number;
  direction: string;
  quantity: number;
  ticks: number;
  session: string;
  afterFavourable: number;
  afterAdverse: number;
  resolved: 1 | -1 | 0;
}

export interface ScratchReport {
  config: { maxTicks: number; horizonMinutes: number; targetTicks: number };
  total: number;
  analyzed: number;
  wouldHaveWorked: number;
  wouldHaveFailed: number;
  unresolved: number;
  avgAfterFavourable: number | null;
  avgAfterAdverse: number | null;
  symmetricTicks: number | null;
  cases: ScratchCase[];
}

export interface Excursion {
  mae: number | null;
  mfe: number | null;
  capture: number | null;
  /** Ticks que llegaste a tener y devolviste: MFE menos el resultado. */
  givenBack: number | null;
  bars: number;
}

export interface Summary {
  operations: number;
  wins: number;
  losses: number;
  longs: number;
  shorts: number;
  longWins: number;
  shortWins: number;
  winRate: number;
  grossPnl: number;
  avgWin: number;
  avgLoss: number;
  payoff: number;
  breakevenPayoff: number;
  /** Ganancias brutas / perdidas brutas. null si no hubo ninguna perdida. */
  profitFactor: number | null;

  /** Caida maxima desde un pico de la curva, en positivo. */
  maxDrawdown: number;
  drawdownPeak: number;
  drawdownFrom: string | null;
  drawdownTo: string | null;

  tradedDays: number;
  greenDays: number;
  redDays: number;
  dayWinRate: number;
  bestDayPnl: number;
  worstDayPnl: number;
  expectancy: number;
  best: number;
  worst: number;
  avgWinMinutes: number;
  avgLossMinutes: number;
  maxWinStreak: number;
  maxLossStreak: number;
}

export interface Group {
  key: string | number;
  summary: Summary;
}

export interface FlagImpact {
  code: string;
  title: string;
  severity: Severity;
  count: number;
  pnl: number;
}

/**
 * El drawdown dentro de cada killzone, y si existe un nivel al que parar.
 *
 * La forma la dicta `src/domain/sessionDrawdown.ts`; ahi esta explicado por
 * que la segunda pregunta necesita una prueba de permutacion y la primera no.
 */
export interface SessionDrawdownRow {
  session: string;
  days: number;
  trades: number;
  total: number;
  perTrade: number;
  drawdownMedian: number;
  drawdownP75: number;
  drawdownWorst: number;
  drawdownWorstDay: string | null;
  chainedDrawdown: number;
  greenDays: number;
  worstStreak: number;
  overLimit: number | null;
}

/** Un hueco entre killzones: lo que el cajon de "Fuera" esconde dentro. */
export interface GapRow {
  from: number;
  to: number;
  label: string;
  days: number;
  trades: number;
  total: number;
  perTrade: number;
  drawdownWorst: number;
  greenDays: number;
}

export interface RecoveryCell {
  session: string;
  threshold: number;
  days: number;
  daysWithRest: number;
  tradesAfter: number;
  perTradeAfter: number | null;
  baseline: number;
  diff: number | null;
  medianAfter: number | null;
  p: number | null;
  survives: boolean;
  enough: boolean;
}

export interface SessionDrawdownReport {
  rows: SessionDrawdownRow[];
  gaps: GapRow[];
  thresholds: number[];
  cells: RecoveryCell[];
  permutations: number;
  minTradesAfter: number;
  tested: number;
  survivors: number;
  fdr: number;
  dailyLossLimit: number;
}

export interface Dashboard {
  marketOffsetHours: number;
  basis: 'net' | 'gross';
  costSettings: CostSettings;
  costs: CostSummary;
  excursion: ExcursionSummary;
  scratch: ScratchReport;
  calendar: CalendarStatus;
  news: NewsImpact;
  summary: Summary;
  bySession: Group[];
  sessionDrawdown: SessionDrawdownReport;
  byDay: Group[];
  byWeekday: Group[];
  byHour: Group[];
  byDirection: Group[];
  equity: Array<{ ts: number; pnl: number; equity: number }>;
  behaviour: { maxGapMinutes: number; revenge: Summary; rest: Summary };
  flagImpact: FlagImpact[];
  patterns: PatternReport;
  accounts: Array<{ id: string; operations: number; from: number; to: number }>;
  chartPrefs: ChartPrefs;
  count: number;
}

export interface Bar {
  ts: number;
  o: number;
  h: number;
  l: number;
  c: number;
  delta: number | null;
  buy: number | null;
  sell: number | null;
  avgSize: number | null;
  maxOneTrade: number | null;
  typicalAbsDelta: number | null;
  avgRange: number | null;
  avgTradeSize: number | null;
  bookSkew: number | null;
  pulled: number | null;
}

export interface Narrative {
  lines: string[];
  takeaway: string | null;
}

export interface EventPage {
  items: EconomicEvent[];
  total: number;
  page: number;
  pages: number;
  grandTotal: number;
}

export interface EventQuery {
  q?: string;
  impact?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
  /** Incluir lo que ya ocurrio. Por defecto el servidor lo oculta. */
  includePast?: boolean;
}

export interface EmaSetting {
  period: number;
  color: string;
  on: boolean;
}

export interface ChartPrefs {
  timeframe: number;
  candles: number;
  beforeShare: number;
  marginTop: number;
  deltaShare: number;
  rightOffset: number;
  entryShare: number;
  noteTags: string[];
  /**
   * Si cada etiqueta describe una conducta buena o mala, SEGUN EL. Lo que no
   * esta aqui es neutro. Es una hipotesis suya, no una medida: lo que de
   * verdad sumo o resto cada etiqueta sale de /api/tags.
   */
  tagPolarity: Record<string, 'buena' | 'mala'>;
  /**
   * De que eje habla cada etiqueta. Ausente = conducta.
   * estrategia = que clase de operacion era · contexto = que habia en el
   * mercado · conducta = que hiciste tu. Solo conducta lleva verde/rojo.
   */
  tagKind: Record<string, 'estrategia' | 'contexto'>;
  emas: EmaSetting[];
  showSessions: boolean;
  /** Con que reloj se pintan las horas. Solo presentacion. */
  clock: 'local' | 'mercado';
  /** Con que base arranca el selector de arriba. Solo el arranque: el selector sigue. */
  basePorDefecto: 'net' | 'gross';
  /** Cuentas que cuentan para las metricas. Vacia = todas. */
  metricAccounts: string[];
}

export const TIMEFRAMES = [1, 5, 15, 60, 240] as const;

export function timeframeLabel(minutes: number): string {
  return minutes >= 60 ? `${minutes / 60}h` : `${minutes}m`;
}

export interface TrendRead {
  label: 'ALCISTA' | 'BAJISTA' | 'RANGO';
  strength: 'clara' | 'debil' | null;
  /** Avance neto / rango recorrido, de -1 a 1. */
  ratio: number;
  /** Donde cerro dentro del rango: 0 en el minimo, 1 en el maximo. */
  position: number;
  high: number;
  low: number;
  candles: number;
  from: number;
  to: number;
}

export interface TrendSnapshot {
  weekly: TrendRead | null;
  daily: TrendRead | null;
  h4: TrendRead | null;
}

export interface PatternRead {
  code: string;
  label: string;
  help: string;
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Minutos que la componen: 15 es completa, menos significa huecos de captura. */
  minutes: number;
  bodyShare: number;
  bullish: boolean;
}

export interface PatternRow {
  code: string;
  label: string;
  help: string;
  operations: number;
  wins: number;
  pnl: number;
  medianMfe: number | null;
  medianGivenBack: number | null;
  /** Mediana del resultado en ticks. Comparable con medianMfe: mismo grupo. */
  medianResult: number | null;
}

export interface PatternReport {
  rows: PatternRow[];
  skipped: number;
  incomplete: number;
}

export interface SessionStat {
  session: string;
  samples: number;
  days: number;
  barRange: number;
  favP50: number;
  favP75: number;
  advP50: number;
  advP75: number;
  advP90: number;
  suggestedStop: number;
  suggestedTarget: number;
  ratio: number;
  trades: number;
  wins: number;
  losses: number;
  timeouts: number;
  ambiguous: number;
  hitRate: number;
  timeoutRate: number;
  breakEven: number;
  expectancy: number;
  longExpectancy: number;
  shortExpectancy: number;
  expectancyError: number;
}

export type ChartZoneId = 'ventana' | 'jornada' | 'jornada_anterior' | 'sesion' | 'operacion';

export interface ChartZone {
  id: ChartZoneId;
  label: string;
  from: number;
  to: number;
  high: number;
  low: number;
  mid: number;
  poc: number | null;
  vah: number | null;
  val: number | null;
  bars: number;
  volumeBars: number;
}

export type ChartZones = Record<ChartZoneId, ChartZone | null>;

export interface Replay {
  /** Sin `review`: ese calculo solo lo hace el listado, no el replay. */
  operation: Omit<Operation, 'review'>;
  excursion: Excursion;
  narrative: Narrative;
  symbol: string;
  bars: Bar[];
  fills: Array<{ ts: number; price: number; quantity: number; side: number }>;
  sessions: Array<{ name: string; from: number; to: number; fullFrom: number; fullTo: number }>;
  trend: TrendSnapshot;
  pattern: PatternRead | null;
  timeframe: number;
  sessionStat: SessionStat | null;
  minutesIntoSession: number | null;
  zones: ChartZones;
  coverage: {
    before: number;
    after: number;
    found: number;
    expected: number;
    /** Velas de 1m que hay DONDE esta la operacion. 0 = el grafico no es suyo. */
    aroundEntry: number;
    entryWindowMin: number;
  };
}

export interface OperationNote {
  operationId: number;
  note: string;
  /** Todas las de la operacion, manuales y derivadas. */
  tags: string[];
  /**
   * Las que puso una regla. Subconjunto de `tags`.
   *
   * La pantalla las pinta SIN la ✕: una derivada no se quita a mano, se quita
   * cambiando la regla. Una ✕ que no hace nada es peor que no tener ✕.
   */
  derivadas: string[];
  /** Por que lleva cada derivada. Se calcula al leer, con las reglas de AHORA. */
  porQue?: Array<{ tag: string; porque: string; cuando: Cuando; vigente: boolean }>;
  updatedAt: number | null;
}

// --- Yahoo Finance: la segunda fuente ---------------------------------------

export interface FilaYahoo {
  symbol: string;
  que: string;
  /** Mismo vocabulario que News, para que las dos pantallas se lean igual. */
  grupo: 'materia' | 'bono' | 'indice' | 'accion';
  /** Un ETF contra un futuro del mismo subyacente NO son comparables. */
  proxy: boolean;
  /** Peso en el QQQ, en %. Foto a mano, no dato del proveedor. Null si no hay. */
  peso: number | null;
  yahoo: {
    price: number | null;
    prevClose: number | null;
    cambioPct: number | null;
    currency: string;
    exchange: string;
    edadMin: number | null;
    pedidoHaceMin: number | null;
  } | null;
  propio: { symbol: string; price: number | null; cambioPct: number | null; edadMin: number | null } | null;
  difPct: number | null;
}

export interface VistaYahoo {
  filas: FilaYahoo[];
  ultimo: number | null;
  refrescoMin: number;
  discrepan: number;
  /** De cuando es la foto de pesos. Null = no se sabe. */
  pesosFecha: string | null;
}

export interface ParteYahoo {
  pedidos: number;
  guardados: number;
  fallos: Array<{ symbol: string; error: string }>;
  ms: number;
  vista: VistaYahoo;
}

// --- Aperturas: cuanto recorre cada killzone --------------------------------

/** Los nombres son los de `domain/sessions.ts`. OUTSIDE es todo lo demas. */
export type NombreSesion = 'ASIA' | 'LONDON' | 'NY_AM' | 'NY_LUNCH' | 'NY_PM' | 'OUTSIDE';

export interface SesionDelDia {
  /** Null si no hay ni una vela. No es lo mismo que cero ticks. */
  ticks: number | null;
  /** Huecos de cinco minutos con datos. No son velas: la base mezcla temporalidades. */
  cubierto: number;
  /** Huecos de una sesion completa. Null en OUTSIDE, que no es ventana fija. */
  esperados: number | null;
  /** Parte del recorrido total de la jornada hecha aqui. */
  pct: number | null;
}

export interface DiaApertura {
  dia: string;
  simbolo: string;
  /** Rango de la jornada entera. */
  ticks: number;
  /** Huecos de cinco minutos con datos en la jornada. 276 es un dia entero. */
  cubierto: number;
  /** Suma de los recorridos. NO es el rango del dia: sale mayor. */
  suma: number;
  sesiones: Record<string, SesionDelDia>;
}

export interface ResumenSesion {
  nombre: NombreSesion;
  dias: number;
  mediana: number | null;
  p85: number | null;
  pctMediano: number | null;
  incompletos: number;
}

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
  nombre: NombreSesion;
  desde: number;
  hasta: number;
}

/** Las temporalidades que ofrece el grafico de contexto. */
export const VELAS_APERTURAS = [15, 30, 60, 240] as const;

export interface AjustesAperturas {
  /** Que sesiones se pintan. Las ocultas siguen contando para los porcentajes. */
  sesiones: NombreSesion[];
  velaMin: number;
}

export interface GraficoAperturas {
  dia: string;
  /** La anterior con datos, la elegida y la siguiente. */
  dias: string[];
  simbolo: string;
  /** Minutos por vela con los que se construyo. */
  velaMin: number;
  velas: VelaGrafico[];
  franjas: FranjaSesion[];
  parciales: number;
}

export interface VistaAperturas {
  dias: DiaApertura[];
  resumen: ResumenSesion[];
  tickSize: number;
  desde: string | null;
  hasta: string | null;
  descartadasPorRolo: number;
}

// --- Etiquetas que se ponen solas -------------------------------------------

/** Si el campo se conocia ANTES de entrar o solo DESPUES de cerrar. */
export type Cuando = 'decision' | 'resultado';

export interface CampoSpec {
  campo: string;
  etiqueta: string;
  cuando: Cuando;
  unidad: string;
}

export interface Condicion {
  campo: string;
  operador: string;
  valor: number;
  valor2?: number;
}

export interface ReglaEtiqueta {
  id: number;
  tag: string;
  condiciones: Condicion[];
  activa: boolean;
  cuando: Cuando;
}

export interface ResultadoUna {
  operationId: number;
  reglas: number;
  puestas: string[];
  quitadas: string[];
  nota: OperationNote;
}

export interface ResultadoCalculo {
  reglas: number;
  operaciones: number;
  puestas: number;
  quitadas: number;
  porEtiqueta: Array<{ tag: string; n: number; cuando: Cuando }>;
}

export interface TagImpact {
  tag: string;
  count: number;
  pnl: number;
  wins: number;
}

export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  /** Totales del conjunto filtrado entero, no solo de la pagina visible. */
  totals?: CostSummary;
  /** Dias con operaciones, para el filtro rapido. Sin aplicar el filtro de dias. */
  days?: Array<{ date: string; count: number; pnl: number }>;
  /** Etiquetas presentes, para el filtro rapido. Sin aplicar el filtro de etiquetas. */
  tags?: Array<{ tag: string; count: number }>;
}

export interface Filters {
  from?: string;
  to?: string;
  session?: string;
  excludeTests?: boolean;
  onlyFlagged?: boolean;
  /** Sobre que cifra se calculan las metricas. Neto por defecto. */
  basis?: 'net' | 'gross';
  direction?: 'LONG' | 'SHORT';
  /** Cuenta del broker. Vacio = todas. */
  /** Cuentas que entran. `undefined` = lo que diga Ajustes; vacia = todas. */
  accounts?: string[];
  /** Solo ganadoras o solo perdedoras, sobre el neto. */
  result?: 'win' | 'loss';
  /** Varias sesiones a la vez. Vacio o ausente = todas. */
  sessions?: string[];
  /** Varias etiquetas a la vez. Cruza por CUALQUIERA de ellas, no por todas. */
  tags?: string[];
  /** Dias de mercado concretos (YYYY-MM-DD). Vacio o ausente = todos. */
  days?: string[];
}

export function qs(filters: Filters, extra: Record<string, string | number> = {}): string {
  const p = new URLSearchParams();
  if (filters.from) p.set('from', filters.from);
  if (filters.to) p.set('to', filters.to);
  if (filters.session) p.set('session', filters.session);
  if (filters.excludeTests) p.set('excludeTests', 'true');
  if (filters.onlyFlagged) p.set('onlyFlagged', 'true');
  if (filters.basis) p.set('basis', filters.basis);
  if (filters.direction) p.set('direction', filters.direction);
  // `undefined` es "todavia no he elegido", y entonces NO se manda: el
  // servidor aplica las cuentas marcadas en Ajustes. La lista vacia si se
  // manda, porque es haber elegido "todas" y tiene que ganarle al ajuste.
  if (filters.accounts !== undefined) p.set('accounts', filters.accounts.join(','));
  if (filters.result) p.set('result', filters.result);
  if (filters.sessions?.length) p.set('sessions', filters.sessions.join(','));
  if (filters.days?.length) p.set('days', filters.days.join(','));
  if (filters.tags?.length) p.set('tags', filters.tags.join(','));
  for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
  return p.toString();
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return (await res.json()) as T;
}

export const api = {
  dashboard: (f: Filters) => get<Dashboard>(`/api/dashboard?${qs(f)}`),
  operations: (f: Filters, page: number, pageSize: number) =>
    get<Page<Operation>>(`/api/operations?${qs(f, { page, pageSize })}`),
  status: () =>
    get<{ autoIngest: boolean; intervalMs: number; lastIngest: { at: number; operationsNew: number; contextNew: number } | null }>(
      '/api/status',
    ),

  replay: (id: number, timeframe?: number, candles?: number) => {
    const p = new URLSearchParams();
    if (timeframe) p.set('timeframe', String(timeframe));
    if (candles) p.set('candles', String(candles));
    return get<Replay>(`/api/operations/${id}/replay?${p.toString()}`);
  },

  /** Solo la lectura en prosa, sin arrastrar las velas del grafico. */
  reading: (id: number) => get<Narrative>(`/api/operations/${id}/reading`),

  chartPrefs: () => get<ChartPrefs>('/api/prefs/chart'),

  calendarEvents: (query: EventQuery) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') p.set(k, String(v));
    }
    return get<EventPage>(`/api/calendar/events?${p.toString()}`);
  },

  holidays: () => get<MarketHoliday[]>('/api/calendar/holidays'),

  clearCalendar: async () => {
    const res = await fetch('/api/calendar/events', { method: 'DELETE' });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as { deleted: number };
  },

  saveChartPrefs: async (patch: Partial<ChartPrefs>) => {
    const res = await fetch('/api/prefs/chart', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as ChartPrefs;
  },

  notes: (id: number) => get<OperationNote>(`/api/operations/${id}/notes`),

  saveNotes: async (id: number, note: string, tags: string[]) => {
    const res = await fetch(`/api/operations/${id}/notes`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ note, tags }),
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as OperationNote;
  },

  tags: () => get<{ impact: TagImpact[]; all: string[] }>('/api/tags'),

  yahoo: () => get<VistaYahoo>('/api/yahoo'),

  aperturas: (desde?: string) =>
    get<VistaAperturas>('/api/aperturas' + (desde ? `?desde=${encodeURIComponent(desde)}` : '')),

  graficoAperturas: (dia: string, velaMin?: number) =>
    get<GraficoAperturas>(
      `/api/aperturas/grafico?dia=${encodeURIComponent(dia)}` +
        (velaMin ? `&velaMin=${velaMin}` : ''),
    ),

  ajustesAperturas: () => get<AjustesAperturas>('/api/aperturas/ajustes'),

  guardarAjustesAperturas: async (next: Partial<AjustesAperturas>) => {
    const res = await fetch('/api/aperturas/ajustes', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(next),
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as AjustesAperturas;
  },

  /** Pide a Yahoo y devuelve la vista YA recalculada, para no pintar lo de antes. */
  refrescarYahoo: async () => {
    const res = await fetch('/api/yahoo/refrescar', { method: 'POST' });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as ParteYahoo;
  },

  autotags: () =>
    get<{ reglas: ReglaEtiqueta[]; campos: CampoSpec[]; operadores: string[] }>('/api/autotags'),

  saveAutotag: async (regla: { id?: number; tag: string; condiciones: Condicion[]; activa?: boolean }) => {
    const res = await fetch('/api/autotags', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(regla),
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as { regla: ReglaEtiqueta; reglas: ReglaEtiqueta[] };
  },

  deleteAutotag: async (id: number) => {
    const res = await fetch(`/api/autotags/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as { tag: string; etiquetasQuitadas: number; reglas: ReglaEtiqueta[] };
  },

  /**
   * "Calcular" de UNA operacion, para pulsarlo mientras se revisa.
   *
   * Devuelve la nota ya actualizada para que la pantalla no tenga que volver a
   * pedirla: entre las dos peticiones habria un instante pintando lo de antes.
   */
  calcularAutotagsDe: async (id: number) => {
    const res = await fetch(`/api/operations/${id}/autotags`, { method: 'POST' });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as ResultadoUna;
  },

  /** El boton "Calcular". Recalcula TODAS las derivadas; las manuales no se tocan. */
  calcularAutotags: async () => {
    const res = await fetch('/api/autotags/calcular', { method: 'POST' });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as ResultadoCalculo;
  },

  /**
   * Renombra una etiqueta. Toca las operaciones Y la lista de sugerencias.
   *
   * No pasa por el borrador de ajustes como el resto de los campos: no es un
   * valor que se este escribiendo, es una accion sobre datos ya guardados. Por
   * eso se aplica al confirmarla, y devuelve las prefs ya validadas para que
   * la pantalla no tenga que adivinar como quedo la lista.
   */
  renameTag: async (from: string, to: string) => {
    const res = await fetch(`/api/tags/${encodeURIComponent(from)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to }),
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as {
      from: string;
      to: string;
      operations: number;
      merged: boolean;
      prefs: ChartPrefs;
    };
  },

  importCalendar: async () => {
    const res = await fetch('/api/calendar/import', { method: 'POST' });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as {
      files: number; read: number; added: number; skipped: number; floating: number; dir: string;
      plantillas: string[]; finDeSemana: number; limpiadas: number; soloCatalogo: string[];
    };
  },

  saveSettings: async (next: Partial<CostSettings>) => {
    const res = await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(next),
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as CostSettings;
  },

  today: async () => {
    const res = await fetch('/api/today');
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as TodayReport;
  },

  earnings: (dias = 3) => get<EarningsReport>(`/api/earnings?days=${dias}`),

  agendaEconomica: (dias = 7) =>
    get<{ now: number; agenda: CitaEconomica[] }>(`/api/calendar/agenda?days=${dias}`),

  scalper: (f: Filters, target: number, stop: number, horizon: number) =>
    get<ScalperReport>(`/api/scalper?${qs(f, { target, stop, horizon })}`),

  backtest: (params: Record<string, string | number>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== '') p.set(k, String(v));
    }
    return get<BacktestReport>(`/api/backtest?${p.toString()}`);
  },

  backtestLeaderboard: (symbol?: string) => {
    const p = new URLSearchParams();
    if (symbol) p.set('symbol', symbol);
    const qs2 = p.toString();
    return get<BacktestRankingReport>(`/api/backtest/leaderboard${qs2 ? `?${qs2}` : ''}`);
  },

  backtestCandles: (params: {
    symbol: string;
    around: number;
    before?: number;
    after?: number;
    emaFast?: number;
    emaSlow?: number;
    exitTs?: number;
  }) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
    }
    return get<BacktestCandlesReport>(`/api/backtest/candles?${p.toString()}`);
  },

  reaccion: () => get<ReaccionReport>('/api/reaction'),

  saveEarningsSettings: async (next: EarningsSettings) => {
    const res = await fetch('/api/earnings/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(next),
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return (await res.json()) as EarningsSettings;
  },
};

export interface ScalperFila {
  session: string;
  n: number;
  aciertos: number;
  hitPct: number | null;
  ticksPorOp: number | null;
  usdPorOp: number | null;
  ambiguas: number;
  ambiguasPct: number | null;
  sinResolver: number;
  sinVelas: number;
  realTicksPorOp: number | null;
  realMediana: number | null;
}

/**
 * Como reacciono el precio a las noticias. MIDE, no interpreta: ver la
 * cabecera de `src/domain/reaction.ts` para por que no hay una columna que
 * diga "bueno" o "malo" para el Nasdaq.
 */
export interface ReaccionReport {
  symbol: string;
  desde: number;
  hasta: number;
  eventos: Array<{
    id: string;
    ts: number;
    title: string;
    impact: string | null;
    source: string | null;
    previo: number | null;
    movimientos: Array<{ min: number; puntos: number }>;
    rango60: number | null;
    velas: number;
    problema: string | null;
  }>;
  franjas: Array<{
    hhmm: string;
    medianaCon: number;
    medianaSin: number;
    nCon: number;
    nSin: number;
    ratio: number;
    p: number;
  }>;
  direccion: {
    momentos: number;
    aFavor: number;
    enContra: number;
    medianaNeta: number;
    medianaAbs: number;
    medianaAbsUsd: number;
    pMoneda: number;
  } | null;
  fueraDeRango: number;
  calendario: {
    total: number;
    conPrevision: number;
    conDatoReal: number;
    fuentes: Array<{ source: string; n: number }>;
  };
}

export interface ScalperReport {
  config: { target: number; stop: number; horizonMin: number };
  total: ScalperFila;
  porSesion: ScalperFila[];
  barrido: Array<{
    target: number;
    hitPct: number | null;
    ticksPorOp: number | null;
    ambiguasPct: number | null;
  }>;
}

export type BacktestDirection = 'LONG' | 'SHORT';
export type BacktestDirectionChoice = BacktestDirection | 'H1' | 'DIARIA';
export type BacktestSession = 'TODAS' | 'ASIA' | 'LONDON' | 'NY_AM' | 'NY_LUNCH' | 'NY_PM' | 'OUTSIDE';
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

export interface BacktestConfig {
  symbol: string;
  from?: string;
  to?: string;
  session: BacktestSession;
  fromTime?: string;
  toTime?: string;
  direction: BacktestDirectionChoice;
  pattern: string;
  patternTimeframe: 'm5' | 'm15';
  minFavor: number;
  h1NoContra: boolean;
  avoidLongAfterBearishSweep: boolean;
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
  manageStartTicks: number;
  manageTrailTicks: number;
  h1Filter: BacktestH1Filter;
  h1Basis: BacktestH1Basis;
  targetTicks: number;
  stopTicks: number;
  stopMode: 'fijo' | 'cola_m1' | 'cola_m1_tope';
  hold: number;
  maxSession: number;
  maxDay: number;
  lossSession: number;
  lossDay: number;
  maxOpsH1: number;
  maxLossH1: number;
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
  clipped: boolean;
  grossPnl: number;
  commission: number;
  netPnl: number;
  ticks: number;
  netTicks: number;
  barsHeld: number;
  marketDate: string;
  session: string;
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
  clipped: number;
}

export interface BacktestSessionRow {
  session: string;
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
  zones: ChartZones;
}

export interface BacktestRankingRow {
  rank: number;
  id: string;
  name: string;
  family: 'Asia' | 'NY AM' | 'Londres' | 'Todas';
  rule: string;
  bestConfig?: string;
  config: Record<string, string | number>;
  trades: number;
  winRate: number | null;
  profitFactor: number | null;
  netPnl: number;
  maxDrawdown: number;
  worstDay: number;
  avgDurationMin: number | null;
  days: number;
  netPerDay: number | null;
  expectancy: number | null;
  medianNet: number | null;
}

export interface BacktestRankingReport {
  symbol: string;
  generatedAt: number;
  data: {
    symbol: string;
    rawBars: number;
    fiveMinuteBars: number;
    completeFiveMinuteBars: number;
    from: number;
    to: number;
  };
  contracts: number;
  commission: number;
  slippage: number;
  tested: number;
  ranked: number;
  discarded: number;
  minTrades: number;
  top: number;
  sortBy: 'netPnl';
  rows: BacktestRankingRow[];
}

export interface EarningsSettings {
  amcHour: string;
  bmoHour: string;
}

export interface HoraMedida {
  hhmm: string;
  n: number;
  rango: string;
}

export interface Cita {
  symbol: string;
  name: string;
  date: string;
  when: string | null;
  at: number;
  hhmm: string;
  /** null = la hora es la convencion de Ajustes, no una medicion. */
  medido: HoraMedida | null;
  faltaMs: number;
  epsEstimate: number | null;
}

export interface Sorpresa {
  symbol: string;
  name: string;
  date: string;
  epsEstimate: number;
  epsActual: number;
  desvioPct: number;
  fallo: boolean;
}

export interface CitaEconomica {
  id: string;
  titulo: string;
  at: number;
  faltaMs: number;
  impact: string | null;
  currency: string | null;
  forecast: number | null;
  previous: number | null;
  source: string | null;
  silencioAntes: number;
  silencioDespues: number;
}

export interface EarningsReport {
  now: number;
  agenda: Cita[];
  sorpresas: Sorpresa[];
  settings: EarningsSettings;
}
