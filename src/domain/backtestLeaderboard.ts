import {
  runBacktest,
  type BacktestReport,
} from './backtest.js';
import { barsVersion, normalizeSymbol } from './bars.js';
import { getCostSettings } from './costs.js';

/**
 * Ranking exploratorio de variantes del backtest.
 *
 * No es una validacion: todas las variantes se corren sobre el mismo historico
 * completo, con un contrato y la misma comision. Sirve para comparar reglas
 * completas de un vistazo, ver el coste de cada filtro y detectar que parte del
 * resultado depende de una ventana o de una direccion concreta. Lo que salga
 * primero aqui sigue siendo in-sample y hay que pasarlo por fuera de muestra.
 */

export type BacktestStrategyFamily = 'Asia' | 'NY AM' | 'Londres' | 'Todas';

export interface BacktestRankingRow {
  rank: number;
  id: string;
  name: string;
  family: BacktestStrategyFamily;
  rule: string;
  /** Configuracion idonea: parametros exactos, sin metricas cocidas. */
  bestConfig?: string;
  /** Configuracion fusionada usada (M5_BASE + variante) para re-ejecutarla en el panel. */
  config: Record<string, string | number>;
  trades: number;
  winRate: number | null;
  profitFactor: number | null;
  netPnl: number;
  maxDrawdown: number;
  /** Peor jornada: suma neta minima por dia de mercado. */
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

interface StrategyDef {
  id: string;
  name: string;
  family: BacktestStrategyFamily;
  rule: string;
  /** Configuracion idonea: parametros exactos, sin metricas cocidas. */
  bestConfig?: string;
  config: Record<string, string | number>;
}

const round2 = (v: number) => Number(v.toFixed(2));

const M5_BASE: Record<string, string | number> = {
  exitMode: 'siguiente_vela',
  target: 40,
  stop: 60,
  hold: 120,
  maxSession: 10,
  maxDay: 14,
  lossSession: 75,
  lossDay: 60,
  direction: 'H1',
  h1Filter: 'ninguno',
  h1Basis: 'en_curso',
  emaFilter: 'alineadas',
  emaFast: 20,
  emaSlow: 50,
  slippage: 0,
};

const ASIA = { session: 'ASIA', fromTime: '20:00', toTime: '21:00' };
const NY_AM = { session: 'NY_AM', fromTime: '09:45', toTime: '10:30' };
const LONDON = { session: 'LONDON', fromTime: '02:00', toTime: '05:00' };
const TODAS = { session: 'TODAS', fromTime: '', toTime: '' };

function reglaM5(cap = 60): string {
  return `salida al cierre de la M5 siguiente; topes 10/sesión, 14/día, -$75 sesión, tope duro -$${cap} día; 1 contrato`;
}

function regla(entrada: string, extra = '', ema = 'EMA20/50 alineadas', cap = 60): string {
  return `${entrada}${extra ? `; ${extra}` : ''}; ${ema}; ${reglaM5(cap)}.`;
}

export const BACKTEST_RANKING_STRATEGIES: readonly StrategyDef[] = [
  {
    id: 'a1',
    name: 'Asia 20–21 · 3 bajistas + EMA + H1 en curso',
    family: 'Asia',
    rule: regla('Asia 20:00–21:00; 3 velas M5 bajistas consecutivas; dirección automática por vela H1 en curso'),
    config: { ...ASIA, pattern: 'tres_bajistas' },
  },
  {
    id: 'a2',
    name: 'Asia 20–21 · 3 bajistas + EMA + H1 cerrada',
    family: 'Asia',
    rule: regla('Asia 20:00–21:00; 3 velas M5 bajistas consecutivas; dirección automática por última vela H1 cerrada'),
    config: { ...ASIA, pattern: 'tres_bajistas', h1Basis: 'cerrada' },
  },
  {
    id: 'a3',
    name: 'Asia 20–21 · ruptura bajista + EMA + H1 en curso',
    family: 'Asia',
    rule: regla('Asia 20:00–21:00; cierre por debajo del mínimo de las 3 velas M5 anteriores; dirección automática por H1 en curso'),
    config: { ...ASIA, pattern: 'ruptura_bajista' },
  },
  {
    id: 'a4',
    name: 'Asia 20–21 · ruptura bajista + EMA + H1 cerrada',
    family: 'Asia',
    rule: regla('Asia 20:00–21:00; cierre bajo el mínimo de 3 velas M5 anteriores; dirección automática por última H1 cerrada'),
    config: { ...ASIA, pattern: 'ruptura_bajista', h1Basis: 'cerrada' },
  },
  {
    id: 'a5',
    name: 'Asia 20–21 · envolvente bajista + EMA + H1 en curso',
    family: 'Asia',
    rule: regla('Asia 20:00–21:00; vela M5 bajista que envuelve el cuerpo de la alcista anterior; dirección automática por H1 en curso'),
    config: { ...ASIA, pattern: 'envolvente_bajista' },
  },
  {
    id: 'a6',
    name: 'Asia 20–21 · envolvente bajista + EMA + H1 cerrada',
    family: 'Asia',
    rule: regla('Asia 20:00–21:00; vela M5 bajista que envuelve el cuerpo de la alcista anterior; dirección automática por última H1 cerrada'),
    config: { ...ASIA, pattern: 'envolvente_bajista', h1Basis: 'cerrada' },
  },
  {
    id: 'a7',
    name: 'Asia 20–21 · 3 bajistas + EMA · short fijo',
    family: 'Asia',
    rule: regla('Asia 20:00–21:00; 3 velas M5 bajistas consecutivas; dirección fija corta sin filtro H1', 'short fijo'),
    config: { ...ASIA, pattern: 'tres_bajistas', direction: 'SHORT' },
  },
  {
    id: 'a8',
    name: 'Asia 20–21 · 3 bajistas + EMA solo precio + H1',
    family: 'Asia',
    rule: regla('Asia 20:00–21:00; 3 velas M5 bajistas consecutivas; dirección H1 en curso', '', 'filtro EMA solo por precio (sin exigir cruce de medias)'),
    config: { ...ASIA, pattern: 'tres_bajistas', emaFilter: 'precio' },
  },
  {
    id: 'a9',
    name: 'Asia 20–21 · 3 bajistas sin EMA + H1',
    family: 'Asia',
    rule: regla('Asia 20:00–21:00; 3 velas M5 bajistas consecutivas; dirección H1 en curso', '', 'sin filtro EMA'),
    config: { ...ASIA, pattern: 'tres_bajistas', emaFilter: 'ninguno' },
  },
  {
    id: 'a10',
    name: 'Asia 20–21 · barrido de máximos + EMA + H1',
    family: 'Asia',
    rule: regla('Asia 20:00–21:00; vela M5 que supera el máximo anterior y cierra por debajo; dirección H1 en curso'),
    config: { ...ASIA, pattern: 'barrido_bajista' },
  },
  {
    id: 'a11',
    name: 'Asia 20–21 · estrella fugaz + EMA + H1',
    family: 'Asia',
    rule: regla('Asia 20:00–21:00; vela M5 con mecha superior larga y cuerpo pequeño abajo; dirección H1 en curso'),
    config: { ...ASIA, pattern: 'estrella' },
  },
  {
    id: 'a12',
    name: 'Asia 20–21 · cierre bajo + EMA + H1',
    family: 'Asia',
    rule: regla('Asia 20:00–21:00; la vela M5 cierra en el 20% inferior de su rango; dirección H1 en curso'),
    config: { ...ASIA, pattern: 'cierre_bajo' },
  },
  {
    id: 'a13',
    name: 'Asia 20–21 · 3 alcistas + EMA + H1',
    family: 'Asia',
    rule: regla('Asia 20:00–21:00; 3 velas M5 alcistas consecutivas; dirección automática por H1 en curso', 'patrón alcista'),
    config: { ...ASIA, pattern: 'tres_alcistas' },
  },
  {
    id: 'a14',
    name: 'Asia 20–23 · 3 bajistas + EMA + H1',
    family: 'Asia',
    rule: regla('Asia 20:00–23:00; 3 velas M5 bajistas consecutivas; dirección H1 en curso', 'ventana ampliada a 23:00'),
    config: { session: 'ASIA', fromTime: '20:00', toTime: '23:00', pattern: 'tres_bajistas' },
  },
  {
    id: 'n1',
    name: 'NY AM 09:45–10:30 · 3 bajistas + alineación + H1',
    family: 'NY AM',
    rule: regla('NY AM 09:45–10:30; 3 velas M5 bajistas consecutivas; dirección H1 en curso', 'alineación multi-marco con al menos 1 marco a favor y H1 no en contra', 'sin filtro EMA', 60),
    config: { ...NY_AM, pattern: 'tres_bajistas', emaFilter: 'ninguno', minFavor: 1, h1NoContra: 1, lossDay: 60 },
  },
  {
    id: 'n2',
    name: 'NY AM 09:45–10:30 · 3 bajistas + EMA + H1 cerrada',
    family: 'NY AM',
    rule: regla('NY AM 09:45–10:30; 3 velas M5 bajistas consecutivas; dirección por última H1 cerrada'),
    config: { ...NY_AM, pattern: 'tres_bajistas', h1Basis: 'cerrada' },
  },
  {
    id: 'n3',
    name: 'NY AM 09:45–10:30 · ruptura bajista + EMA precio + alineación',
    family: 'NY AM',
    rule: regla('NY AM 09:45–10:30; cierre bajo el mínimo de 3 velas M5 anteriores; dirección H1 en curso', 'alineación multi-marco con al menos 1 marco a favor y H1 no en contra', 'EMA20/50 solo precio', 60),
    config: { ...NY_AM, pattern: 'ruptura_bajista', emaFilter: 'precio', minFavor: 1, h1NoContra: 1, lossDay: 60 },
  },
  {
    id: 'n4',
    name: 'NY AM 09:45–10:30 · envolvente bajista + EMA + H1',
    family: 'NY AM',
    rule: regla('NY AM 09:45–10:30; vela M5 bajista que envuelve la alcista anterior; dirección H1 en curso'),
    config: { ...NY_AM, pattern: 'envolvente_bajista' },
  },
  {
    id: 'n5',
    name: 'NY AM 09:45–10:30 · 3 alcistas + EMA + H1',
    family: 'NY AM',
    rule: regla('NY AM 09:45–10:30; 3 velas M5 alcistas consecutivas; dirección H1 en curso', 'patrón alcista'),
    config: { ...NY_AM, pattern: 'tres_alcistas' },
  },
  {
    id: 'n6',
    name: 'NY AM 09:30–11:00 · 3 bajistas + alineación + H1',
    family: 'NY AM',
    rule: regla('NY AM 09:30–11:00; 3 velas M5 bajistas consecutivas; dirección H1 en curso', 'ventana NY AM completa; ampliada tras ver 09:45–10:30; alineación multi-marco con al menos 1 marco a favor y H1 no en contra', 'sin filtro EMA', 60),
    config: { session: 'NY_AM', fromTime: '09:30', toTime: '11:00', pattern: 'tres_bajistas', emaFilter: 'ninguno', minFavor: 1, h1NoContra: 1, lossDay: 60 },
  },
  {
    id: 'l1',
    name: 'Londres 02–05 · 3 bajistas + EMA + H1',
    family: 'Londres',
    rule: regla('Londres 02:00–05:00; 3 velas M5 bajistas consecutivas; dirección H1 en curso'),
    config: { ...LONDON, pattern: 'tres_bajistas' },
  },
  {
    id: 'l2',
    name: 'Londres 02–05 · ruptura bajista + EMA + H1',
    family: 'Londres',
    rule: regla('Londres 02:00–05:00; cierre bajo el mínimo de 3 velas M5 anteriores; dirección H1 en curso'),
    config: { ...LONDON, pattern: 'ruptura_bajista' },
  },
  {
    id: 'l3',
    name: 'Londres 02–05 · envolvente bajista + EMA + H1',
    family: 'Londres',
    rule: regla('Londres 02:00–05:00; vela M5 bajista que envuelve la alcista anterior; dirección H1 en curso'),
    config: { ...LONDON, pattern: 'envolvente_bajista' },
  },
  {
    id: 'l4',
    name: 'Londres 02–05 · 3 alcistas + EMA + H1',
    family: 'Londres',
    rule: regla('Londres 02:00–05:00; 3 velas M5 alcistas consecutivas; dirección H1 en curso', 'patrón alcista'),
    config: { ...LONDON, pattern: 'tres_alcistas' },
  },
  {
    id: 't1',
    name: 'Todas las sesiones · 3 bajistas + EMA + H1',
    family: 'Todas',
    rule: regla('Sin restricción de sesión u horario; 3 velas M5 bajistas consecutivas; dirección H1 en curso', '', 'EMA20/50 alineadas', 60),
    config: { ...TODAS, pattern: 'tres_bajistas', lossDay: 60 },
  },
  {
    id: 't2',
    name: 'Todas las sesiones · 3 alcistas + EMA + H1',
    family: 'Todas',
    rule: regla('Sin restricción de sesión u horario; 3 velas M5 alcistas consecutivas; dirección H1 en curso', 'patrón alcista'),
    config: { ...TODAS, pattern: 'tres_alcistas' },
  },
  {
    id: 't3',
    name: 'Todas las sesiones · ruptura bajista + EMA + H1',
    family: 'Todas',
    rule: regla('Sin restricción de sesión u horario; cierre bajo el mínimo de 3 velas M5 anteriores; dirección H1 en curso'),
    config: { ...TODAS, pattern: 'ruptura_bajista' },
  },
  {
    id: 't4',
    name: 'Todas las sesiones · envolvente bajista + EMA + H1',
    family: 'Todas',
    rule: regla('Sin restricción de sesión u horario; vela M5 bajista que envuelve la alcista anterior; dirección H1 en curso'),
    config: { ...TODAS, pattern: 'envolvente_bajista' },
  },
  {
    id: 't5',
    name: 'Asia 20–21 · todas las velas + EMA + H1',
    family: 'Asia',
    rule: regla('Asia 20:00–21:00; cualquier vela M5 cerrada; dirección H1 en curso', 'sin patrón de vela'),
    config: { ...ASIA, pattern: 'ninguno' },
  },
  {
    id: 't6',
    name: 'Asia 20–21 · línea base sin filtros de entrada',
    family: 'Asia',
    rule: 'Asia 20:00–21:00; cualquier vela M5; sin filtro EMA; sin topes de conteo; tope duro diario -$60; dirección H1 en curso; salida al cierre de la M5 siguiente; 1 contrato.',
    config: {
      ...ASIA,
      pattern: 'ninguno',
      emaFilter: 'ninguno',
      maxSession: 0,
      maxDay: 0,
      lossSession: 0,
    },
  },
  {
    id: 'b1',
    name: 'Todas las sesiones · línea base sin filtros de entrada',
    family: 'Todas',
    rule: 'Sin restricción de sesión u horario; cualquier vela M5; sin filtro EMA; sin topes de conteo; tope duro diario -$60; dirección H1 en curso; salida al cierre de la M5 siguiente; 1 contrato.',
    config: {
      ...TODAS,
      pattern: 'ninguno',
      emaFilter: 'ninguno',
      maxSession: 0,
      maxDay: 0,
      lossSession: 0,
    },
  },
  {
    id: 'd1',
    name: 'Todas · D: 3 bajistas M5 + alineación + máx. 2/día + tope -$60',
    family: 'Todas',
    rule: 'Sin restricción de sesión; 3 velas M5 bajistas consecutivas como señal base; 1 intento por M15; alineación multi-marco (M1/M15/H1/H4, EMA 8/21/55/200) con al menos 1 marco a favor y H1 no en contra; no comprar tras barrido bajista de máximos en M15; máx. 2 operaciones/día; parar tras 2 pérdidas seguidas; máx. 8 operaciones/h y 5 pérdidas/h; salida al cierre de la M5 siguiente; tope duro diario -$60; 1 contrato.',
    config: {
      ...TODAS,
      pattern: 'tres_bajistas',
      patternTimeframe: 'm5',
      direction: 'H1',
      emaFilter: 'ninguno',
      minFavor: 1,
      h1NoContra: 1,
      avoidLongAfterBearishSweep: 1,
      onePerM15: 1,
      maxSession: 0,
      maxDay: 2,
      lossSession: 0,
      lossDay: 60,
      maxOpsH1: 8,
      maxLossH1: 5,
      maxConsecLoss: 2,
    },
  },
  {
    id: 'f1',
    name: 'Todas · F: barrido M15 a favor + máx. 3/día + tope -$60',
    family: 'Todas',
    rule: 'Sin restricción de sesión; solo barrido/reclaim en M15 a favor (barrido de mínimos en largos, de máximos en cortos); 1 intento por M15; alineación multi-marco con al menos 1 marco a favor y H1 no en contra; máx. 3 operaciones/día; parar tras 2 pérdidas seguidas; máx. 8 operaciones/h y 5 pérdidas/h; salida al cierre de la M5 siguiente; tope duro diario -$60; 1 contrato.',
    config: {
      ...TODAS,
      pattern: 'barrido_a_favor',
      patternTimeframe: 'm15',
      direction: 'H1',
      emaFilter: 'ninguno',
      minFavor: 1,
      h1NoContra: 1,
      avoidLongAfterBearishSweep: 0,
      onePerM15: 1,
      maxSession: 0,
      maxDay: 3,
      lossSession: 0,
      lossDay: 60,
      maxOpsH1: 8,
      maxLossH1: 5,
      maxConsecLoss: 2,
    },
  },
  {
    id: 'u1',
    name: 'Todas · Trampa 2: H1 fuerte + 1.ª M1 en contra, SL fijo 15 (mejor neto)',
    family: 'Todas',
    rule: 'Sin restricción de sesión u horario; H1 fuerte cerrada (cuerpo >= 50% del rango y cierre en el 25% extremo); primera M1 en la dirección de la H1 que cierra inversa devolviendo al menos el 50% de su rango; entrada al cierre de esa M1; SL fijo 15 ticks; salida al cierre de la primera M5; sin filtros EMA/H1/diarios ni topes de cuenta; tope duro diario -$60; 1 contrato.',
    bestConfig: 'Trampa 2 (mejor neto): H1 fuerte (cuerpo >= 50% del rango, cierre en el 25% extremo) + primera M1 en dirección de la H1 que cierra inversa devolviendo >= 50% de su rango; entrada al cierre de esa M1; stop fijo 15 ticks; salida al cierre de la primera M5; sin filtros de EMA, H1, perfil ni diario; maxSession/maxDay/lossSession/maxOpsH1/maxLossH1/maxConsecLoss desactivados; tope duro diario -$60; un contrato.',
    config: {
      ...TODAS,
      pattern: 'trampa2',
      patternTimeframe: 'm5',
      direction: 'H1',
      emaFilter: 'ninguno',
      minFavor: 0,
      h1NoContra: 0,
      avoidLongAfterBearishSweep: 0,
      onePerM15: 0,
      maxSession: 0,
      maxDay: 0,
      lossSession: 0,
      lossDay: 60,
      maxOpsH1: 0,
      maxLossH1: 0,
      maxConsecLoss: 0,
      stopMode: 'fijo',
      stop: 15,
      target: 40,
      hold: 120,
      exitMode: 'siguiente_vela',
      slippage: 0,
    },
  },
];

let cache: { key: string; report: BacktestRankingReport } | null = null;

/**
 * Corre todas las variantes y devuelve las mejores por neto simulado.
 * Solo entran al ranking las que tienen al menos `minTrades` operaciones,
 * para que una muestra de cuatro trades no desplace a una regla medida.
 */
export function runBacktestLeaderboard(
  symbol: string,
  options: { minTrades?: number; top?: number } = {},
): BacktestRankingReport {
  const sym = normalizeSymbol(symbol);
  const minTrades = Math.max(1, Math.round(options.minTrades ?? 30));
  const top = Math.max(1, Math.round(options.top ?? 10));
  const commission = getCostSettings().commissionPerContract;
  const key = `${sym}|${barsVersion(sym)}|${commission}|${minTrades}|${top}`;
  if (cache && cache.key === key) return cache.report;

  const runs: Array<{ def: StrategyDef; report: BacktestReport }> = BACKTEST_RANKING_STRATEGIES.map((def) => ({
    def,
    report: runBacktest(sym, { ...M5_BASE, ...def.config }),
  }));

  const data = runs[0]!.report.data;
  const candidates: BacktestRankingRow[] = [];
  for (const { def, report } of runs) {
    const s = report.summary;
    if (s.trades < minTrades) continue;
    const dayPnl = new Map<string, number>();
    for (const t of report.trades) dayPnl.set(t.marketDate, (dayPnl.get(t.marketDate) ?? 0) + t.netPnl);
    const worstDay = dayPnl.size > 0 ? round2(Math.min(...dayPnl.values())) : 0;
    candidates.push({
      rank: 0,
      id: def.id,
      name: def.name,
      family: def.family,
      rule: def.rule,
      bestConfig: def.bestConfig,
      config: { ...M5_BASE, ...def.config },
      trades: s.trades,
      winRate: s.winRate,
      profitFactor: s.profitFactor,
      netPnl: s.netPnl,
      maxDrawdown: s.maxDrawdown,
      worstDay,
      avgDurationMin: s.avgDurationMin,
      days: s.days,
      netPerDay: s.days > 0 ? round2(s.netPnl / s.days) : null,
      expectancy: s.expectancy,
      medianNet: s.medianNet,
    });
  }

  candidates.sort(
    (a, b) =>
      b.netPnl - a.netPnl ||
      (b.profitFactor ?? 0) - (a.profitFactor ?? 0) ||
      b.trades - a.trades,
  );
  const rows = candidates.slice(0, top).map((r, i) => ({ ...r, rank: i + 1 }));

  const report: BacktestRankingReport = {
    symbol: data.symbol,
    generatedAt: Date.now(),
    data: {
      symbol: data.symbol,
      rawBars: data.rawBars,
      fiveMinuteBars: data.fiveMinuteBars,
      completeFiveMinuteBars: data.completeFiveMinuteBars,
      from: data.from,
      to: data.to,
    },
    contracts: 1,
    commission: round2(commission),
    slippage: 0,
    tested: runs.length,
    ranked: candidates.length,
    discarded: runs.length - candidates.length,
    minTrades,
    top,
    sortBy: 'netPnl',
    rows,
  };

  cache = { key, report };
  return report;
}
