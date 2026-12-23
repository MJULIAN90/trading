import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  api,
  type BacktestConfig,
  type BacktestDailyBasis,
  type BacktestDailyFilter,
  type BacktestDirectionChoice,
  type BacktestEmaFilter,
  type BacktestExitMode,
  type BacktestH1Basis,
  type BacktestH1Filter,
  type BacktestManageMode,
  type BacktestRankingReport,
  type BacktestReport,
  type BacktestSummary,
  type BacktestTrade,
  type BacktestVolumeProfile,
  type BacktestVolumeProfileBasis,
} from '../api';
import { dateTime, ticks as formatTicks, num, sessionLabel, signClass, signedUsd, usd } from '../format';
import { BacktestChart } from './BacktestChart';
import { EquityChart } from './Charts';

/**
 * Backtest de reglas sobre velas de 5 minutos.
 *
 * El panel esta separado de la operativa real a proposito: aqui no se miran
 * las operaciones del diario, se simula una regla sobre el mercado. La senal
 * usa la ultima vela de 5 m CERRADA y entra en la apertura de la siguiente. La
 * salida puede ser al cierre de esa misma vela M5, resolverse con las velas
 * nativas de 30 s / 1 min o gestionar BE/trailing vela a vela en M5. Ver la
 * cabecera de `src/domain/backtest.ts`.
 */

interface PatternOption {
  id: string;
  label: string;
  help: string;
}

const PATTERNS: PatternOption[] = [
  { id: 'ninguno', label: 'Sin filtro (cualquier vela)', help: 'Todas las velas de 5 m cerradas. Es la línea base contra la que comparar.' },
  { id: 'a_favor', label: 'Vela a favor de la entrada', help: 'Alcista si la entrada es larga; bajista si es corta.' },
  { id: 'en_contra', label: 'Vela en contra de la entrada', help: 'Bajista si la entrada es larga; alcista si es corta.' },
  { id: 'cuerpo_fuerte', label: 'Cuerpo fuerte (cuerpo >= 70% del rango)', help: 'La vela cierra lejos de su apertura, con poco recorrido devuelto.' },
  { id: 'doji', label: 'Doji (cuerpo <= 15% del rango)', help: 'Abre y cierra casi en el mismo sitio: indecisión.' },
  { id: 'martillo', label: 'Martillo (mecha inferior)', help: 'Mecha inferior larga con cuerpo pequeño arriba: rechazo de precios bajos.' },
  { id: 'estrella', label: 'Estrella fugaz (mecha superior)', help: 'Mecha superior larga con cuerpo pequeño abajo: rechazo de precios altos.' },
  { id: 'envolvente_alcista', label: 'Envolvente alcista', help: 'Vela alcista cuyo cuerpo se come el cuerpo de la vela bajista anterior.' },
  { id: 'envolvente_bajista', label: 'Envolvente bajista', help: 'Vela bajista cuyo cuerpo se come el cuerpo de la vela alcista anterior.' },
  { id: 'envolvente_a_favor', label: 'Envolvente a favor de la dirección', help: 'Envolvente alcista si la entrada es larga; envolvente bajista si es corta.' },
  { id: 'exterior', label: 'Vela exterior (máximo y mínimo mayores)', help: 'Su máximo supera el de la vela anterior y su mínimo es menor.' },
  { id: 'interior', label: 'Vela interior', help: 'Toda ella dentro del rango de la vela anterior: el mercado se comprimió.' },
  { id: 'barrido_alcista', label: 'Barrido de mínimos', help: 'Perforó el mínimo anterior y cerró por encima de él.' },
  { id: 'barrido_bajista', label: 'Barrido de máximos', help: 'Perforó el máximo anterior y cerró por debajo de él.' },
  { id: 'barrido_a_favor', label: 'Barrido a favor de la dirección', help: 'Barrido de mínimos si la entrada es larga; barrido de máximos si es corta. Con marco M15 usa la vela de 15 m ya cerrada.' },
  { id: 'trampa2', label: 'Trampa 2: H1 fuerte + 1.ª M1 en contra', help: 'H1 fuerte cerrada, primera M1 en contra que devuelve al menos el 50% de su rango; entra al cierre de esa M1 y sale al cierre de la primera M5. Solo con marco M5 y dirección H1.' },
  { id: 'cierre_alto', label: 'Cierre en la parte alta del rango', help: 'El cierre queda en el 20% superior de la vela.' },
  { id: 'cierre_bajo', label: 'Cierre en la parte baja del rango', help: 'El cierre queda en el 20% inferior de la vela.' },
  { id: 'tres_alcistas', label: '3 velas alcistas consecutivas', help: 'Las últimas tres velas de 5 m cierran por encima de su apertura.' },
  { id: 'tres_bajistas', label: '3 velas bajistas consecutivas', help: 'Las últimas tres velas de 5 m cierran por debajo de su apertura.' },
  { id: 'tres_a_favor', label: '3 velas seguidas a favor de la dirección', help: 'Tres velas alcistas consecutivas si la entrada es larga; tres bajistas si es corta.' },
  { id: 'ruptura_alcista', label: 'Ruptura alcista (máximo de 3 velas)', help: 'El cierre supera el máximo de las tres velas anteriores.' },
  { id: 'ruptura_bajista', label: 'Ruptura bajista (mínimo de 3 velas)', help: 'El cierre pierde el mínimo de las tres velas anteriores.' },
  { id: 'ruptura_a_favor', label: 'Ruptura a favor de la dirección', help: 'El cierre supera el máximo de las 3 velas anteriores si la entrada es larga; pierde el mínimo si es corta.' },
  { id: 'ema_alcista', label: 'Cierre sobre la EMA20', help: 'El precio cierra por encima de la media exponencial de 20 velas de 5 m.' },
  { id: 'ema_bajista', label: 'Cierre bajo la EMA20', help: 'El precio cierra por debajo de la media exponencial de 20 velas de 5 m.' },
  { id: 'delta_positivo', label: 'Delta positivo', help: 'El delta agregado de la vela de 5 m es mayor que cero.' },
  { id: 'delta_negativo', label: 'Delta negativo', help: 'El delta agregado de la vela de 5 m es menor que cero.' },
  { id: 'rango_amplio', label: 'Rango amplio (>= 1,5x la media previa)', help: 'El rango de la vela es al menos 1,5 veces la media de las 14 velas completas anteriores.' },
  { id: 'rango_estrecho', label: 'Rango estrecho (<= 0,7x la media previa)', help: 'El rango de la vela es como mucho 0,7 veces la media de las 14 velas completas anteriores.' },
];

const SESSIONS: Array<{ id: string; label: string }> = [
  { id: 'TODAS', label: 'Todas' },
  { id: 'ASIA', label: 'Asia (20:00-24:00)' },
  { id: 'LONDON', label: 'Londres (02:00-05:00)' },
  { id: 'NY_AM', label: 'NY AM (09:30-11:00)' },
  { id: 'NY_LUNCH', label: 'NY Lunch (12:00-13:00)' },
  { id: 'NY_PM', label: 'NY PM (13:30-16:00)' },
  { id: 'OUTSIDE', label: 'Fuera de sesión' },
];

const EXIT_LABEL: Record<string, string> = {
  objetivo: 'Objetivo',
  stop: 'Stop',
  gestion: 'Gestión BE/trailing',
  tiempo: 'Tiempo',
  fin_de_datos: 'Fin de datos',
  cierre_m5: 'Cierre M5',
};

const PAGE_SIZE = 50;
const MINIMO = 30;
const AMBIGUAS_MAX = 0.15;

type ModoVista = 'rapido' | 'grafico';

interface Form {
  symbol: string;
  from: string;
  to: string;
  session: string;
  fromTime: string;
  toTime: string;
  direction: BacktestDirectionChoice;
  pattern: string;
  patternTimeframe: 'm5' | 'm15';
  minFavor: string;
  h1NoContra: string;
  avoidLongAfterBearishSweep: string;
  onePerM15: string;
  dailyFilter: BacktestDailyFilter;
  dailyBasis: BacktestDailyBasis;
  emaFilter: BacktestEmaFilter;
  emaFast: string;
  emaSlow: string;
  volumeProfile: BacktestVolumeProfile;
  volumeProfileBasis: BacktestVolumeProfileBasis;
  h1Filter: BacktestH1Filter;
  h1Basis: BacktestH1Basis;
  exitMode: BacktestExitMode;
  manageMode: BacktestManageMode;
  manageStart: string;
  manageTrail: string;
  target: string;
  stop: string;
  stopMode: 'fijo' | 'cola_m1' | 'cola_m1_tope';
  hold: string;
  maxSession: string;
  maxDay: string;
  lossSession: string;
  lossDay: string;
  maxOpsH1: string;
  maxLossH1: string;
  maxConsecLoss: string;
  commission: string;
  slippage: string;
}

const INICIAL: Form = {
  symbol: '',
  from: '',
  to: '',
  session: 'ASIA',
  fromTime: '20:00',
  toTime: '21:00',
  direction: 'H1',
  pattern: 'tres_bajistas',
  patternTimeframe: 'm5',
  minFavor: '0',
  h1NoContra: '0',
  avoidLongAfterBearishSweep: '0',
  onePerM15: '0',
  dailyFilter: 'ninguno',
  dailyBasis: 'cerrada',
  emaFilter: 'alineadas',
  emaFast: '20',
  emaSlow: '50',
  volumeProfile: 'ninguno',
  volumeProfileBasis: 'anterior',
  h1Filter: 'ninguno',
  h1Basis: 'en_curso',
  exitMode: 'siguiente_vela',
  manageMode: 'intermedio',
  manageStart: '10',
  manageTrail: '10',
  target: '40',
  stop: '60',
  stopMode: 'fijo',
  hold: '120',
  maxSession: '10',
  maxDay: '14',
  lossSession: '75',
  lossDay: '200',
  maxOpsH1: '0',
  maxLossH1: '0',
  maxConsecLoss: '0',
  commission: '',
  slippage: '0',
};

const CANDIDATO: Partial<Form> = {
  session: 'ASIA',
  fromTime: '20:00',
  toTime: '21:00',
  direction: 'H1',
  pattern: 'tres_bajistas',
  patternTimeframe: 'm5',
  minFavor: '0',
  h1NoContra: '0',
  avoidLongAfterBearishSweep: '0',
  onePerM15: '0',
  dailyFilter: 'ninguno',
  dailyBasis: 'cerrada',
  emaFilter: 'alineadas',
  emaFast: '20',
  emaSlow: '50',
  volumeProfile: 'ninguno',
  volumeProfileBasis: 'anterior',
  h1Filter: 'ninguno',
  h1Basis: 'en_curso',
  exitMode: 'siguiente_vela',
  manageMode: 'intermedio',
  manageStart: '10',
  manageTrail: '10',
  target: '40',
  stop: '60',
  stopMode: 'fijo',
  hold: '120',
  maxSession: '10',
  maxDay: '14',
  lossSession: '75',
  lossDay: '200',
  maxOpsH1: '0',
  maxLossH1: '0',
  maxConsecLoss: '0',
  slippage: '0',
};

const LINEA_BASE: Partial<Form> = {
  session: 'TODAS',
  fromTime: '',
  toTime: '',
  direction: 'H1',
  pattern: 'ninguno',
  patternTimeframe: 'm5',
  minFavor: '0',
  h1NoContra: '0',
  avoidLongAfterBearishSweep: '0',
  onePerM15: '0',
  dailyFilter: 'ninguno',
  dailyBasis: 'cerrada',
  emaFilter: 'ninguno',
  emaFast: '20',
  emaSlow: '50',
  volumeProfile: 'ninguno',
  volumeProfileBasis: 'anterior',
  h1Filter: 'ninguno',
  h1Basis: 'en_curso',
  exitMode: 'siguiente_vela',
  manageMode: 'intermedio',
  manageStart: '10',
  manageTrail: '10',
  target: '40',
  stop: '60',
  stopMode: 'fijo',
  hold: '120',
  maxSession: '0',
  maxDay: '0',
  lossSession: '0',
  lossDay: '200',
  maxOpsH1: '0',
  maxLossH1: '0',
  maxConsecLoss: '0',
  slippage: '0',
};

const ESTRATEGIA_D: Partial<Form> = {
  from: '',
  to: '',
  session: 'TODAS',
  fromTime: '',
  toTime: '',
  direction: 'H1',
  pattern: 'tres_bajistas',
  patternTimeframe: 'm5',
  minFavor: '1',
  h1NoContra: '1',
  avoidLongAfterBearishSweep: '1',
  onePerM15: '1',
  dailyFilter: 'ninguno',
  dailyBasis: 'cerrada',
  emaFilter: 'ninguno',
  emaFast: '20',
  emaSlow: '50',
  volumeProfile: 'ninguno',
  volumeProfileBasis: 'anterior',
  h1Filter: 'ninguno',
  h1Basis: 'en_curso',
  exitMode: 'siguiente_vela',
  manageMode: 'intermedio',
  manageStart: '10',
  manageTrail: '10',
  target: '40',
  stop: '60',
  stopMode: 'fijo',
  hold: '120',
  maxSession: '0',
  maxDay: '2',
  lossSession: '0',
  lossDay: '60',
  maxOpsH1: '8',
  maxLossH1: '5',
  maxConsecLoss: '2',
  commission: '',
  slippage: '0',
};

const ESTRATEGIA_F: Partial<Form> = {
  ...ESTRATEGIA_D,
  pattern: 'barrido_a_favor',
  avoidLongAfterBearishSweep: '0',
  maxDay: '3',
};

const TRAMPA2_NETO: Partial<Form> = {
  session: 'TODAS',
  fromTime: '',
  toTime: '',
  direction: 'H1',
  pattern: 'trampa2',
  patternTimeframe: 'm5',
  minFavor: '0',
  h1NoContra: '0',
  avoidLongAfterBearishSweep: '0',
  onePerM15: '0',
  dailyFilter: 'ninguno',
  dailyBasis: 'cerrada',
  emaFilter: 'ninguno',
  emaFast: '20',
  emaSlow: '50',
  volumeProfile: 'ninguno',
  volumeProfileBasis: 'anterior',
  h1Filter: 'ninguno',
  h1Basis: 'en_curso',
  exitMode: 'siguiente_vela',
  manageMode: 'intermedio',
  manageStart: '10',
  manageTrail: '10',
  target: '40',
  stop: '15',
  stopMode: 'fijo',
  hold: '120',
  maxSession: '0',
  maxDay: '0',
  lossSession: '0',
  lossDay: '60',
  maxOpsH1: '0',
  maxLossH1: '0',
  maxConsecLoss: '0',
  slippage: '0',
};

const pct1 = (v: number | null) => (v === null ? '—' : `${(v * 100).toFixed(1)}%`);

function Campo({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <label className="bt-campo" title={title}>
      <span>{label}</span>
      {children}
    </label>
  );
}

function numero(v: number | null, digits = 2): string {
  return v === null ? '—' : num(v, digits);
}

function pfTexto(v: number | null, wins: number, losses: number): string {
  if (v !== null) return num(v, 2);
  if (wins > 0 && losses === 0) return 'sin pérdidas';
  return '—';
}

function descargarCsv(data: BacktestReport) {
  const header = [
    'id',
    'senal_utc',
    'entrada_utc',
    'salida_utc',
    'direccion',
    'precio_entrada',
    'precio_salida',
    'stop',
    'objetivo',
    'motivo',
    'ambigua',
    'tope_diario',
    'ticks_brutos',
    'ticks_netos',
    'bruto_usd',
    'comision_usd',
    'neto_usd',
    'jornada',
    'sesion',
  ];

  const escape = (v: string | number | boolean) => {
    const s = String(v);
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const rows = data.trades.map((t) => [
    t.id,
    new Date(t.signalTs).toISOString(),
    new Date(t.entryTs).toISOString(),
    new Date(t.exitTs).toISOString(),
    t.direction,
    t.entryPrice,
    t.exitPrice,
    t.stopPrice,
    t.targetPrice,
    t.exitReason,
    t.ambiguous ? 'si' : 'no',
    t.clipped ? 'si' : 'no',
    t.ticks,
    t.netTicks,
    t.grossPnl,
    t.commission,
    t.netPnl,
    t.marketDate,
    t.session,
  ]);

  const csv = [header, ...rows].map((r) => r.map(escape).join(';')).join('\r\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `backtest-${data.data.symbol.replace(/[^A-Za-z0-9_-]/g, '')}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function Tiles({ s }: { s: BacktestSummary }) {
  return (
    <div className="tiles">
      <div className="tile">
        <div className="k">Neto simulado</div>
        <div className={`v ${signClass(s.netPnl)}`}>{signedUsd(s.netPnl)}</div>
        <div className="n">bruto {signedUsd(s.grossPnl)} · comisión {usd(s.commission)}</div>
      </div>
      <div className="tile">
        <div className="k">Acierto</div>
        <div className="v">{pct1(s.winRate)}</div>
        <div className="n">{s.wins} ganan · {s.losses} pierden · {s.breakeven} breakeven</div>
      </div>
      <div className="tile">
        <div className="k">Profit factor</div>
        <div className="v">{pfTexto(s.profitFactor, s.wins, s.losses)}</div>
        <div className="n">neto ganado / neto perdido</div>
      </div>
      <div className="tile">
        <div className="k">Expectativa</div>
        <div className={`v ${signClass(s.expectancy ?? 0)}`}>
          {s.expectancy === null ? '—' : signedUsd(s.expectancy)}
        </div>
        <div className="n">por operación · mediana {s.medianNet === null ? '—' : signedUsd(s.medianNet)}</div>
      </div>
      <div className="tile">
        <div className="k">Drawdown máximo</div>
        <div className={`v ${s.maxDrawdown > 0 ? 'neg' : ''}`}>{usd(-s.maxDrawdown)}</div>
        <div className="n">desde el máximo previo de la curva</div>
      </div>
      <div className="tile">
        <div className="k">Operaciones</div>
        <div className="v">{s.trades}</div>
        <div className="n">{s.signals} señales · {s.days} jornadas</div>
      </div>
    </div>
  );
}

function RankingEstrategias({
  report,
  loading,
  error,
  onReload,
}: {
  report: BacktestRankingReport | null;
  loading: boolean;
  error: string | null;
  onReload: () => void;
}) {
  return (
    <section className="bt-ranking">
      <div className="bt-tabla-cab">
        <div>
          <h3>Top 10 estrategias probadas</h3>
          <span className="note bt-ranking-sub">
            {report
              ? `${report.tested} variantes · ${report.ranked} con al menos ${report.minTrades} operaciones · ordenadas por neto simulado`
              : 'Ranking exploratorio sobre el histórico del símbolo.'}
          </span>
        </div>
        <button type="button" onClick={onReload} disabled={loading}>
          {loading ? 'Calculando...' : report ? 'Recalcular' : 'Calcular ranking'}
        </button>
      </div>

      {error && <div className="error">No se pudo calcular el ranking: {error}</div>}
      {loading && !report && <div className="empty">simulando las variantes sobre las velas...</div>}

      {report && report.rows.length > 0 && (
        <>
          <div className="bt-rank-scroll">
            <table className="bt-rank-tabla">
              <thead>
                <tr>
                  <th>#</th>
                  <th className="izq">Estrategia</th>
                  <th>Ops</th>
                  <th>Acierto</th>
                  <th>PF</th>
                  <th>Profit neto</th>
                  <th>DD máx.</th>
                  <th>Peor día</th>
                  <th>Tiempo medio</th>
                  <th>Días</th>
                  <th>Neto/día</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={r.id} title={r.rule} className={r.rank <= 3 ? 'bt-rank-top' : undefined}>
                    <td>{r.rank}</td>
                    <td className="izq">
                      <div className="bt-rank-nombre">
                        <b>{r.name}</b>
                        <span className="bt-rank-family">{r.family}</span>
                      </div>
                      <div className="bt-rank-regla">{r.rule}</div>
                      {r.bestConfig && (
                        <div className="bt-rank-regla bt-rank-idonea">
                          <b>Configuración idónea:</b> {r.bestConfig}
                        </div>
                      )}
                    </td>
                    <td>{r.trades}</td>
                    <td>{pct1(r.winRate)}</td>
                    <td>{r.profitFactor === null ? '—' : num(r.profitFactor, 2)}</td>
                    <td className={`bt-rank-fuerte ${signClass(r.netPnl)}`}>{signedUsd(r.netPnl)}</td>
                    <td className={r.maxDrawdown > 0 ? signClass(-r.maxDrawdown) : ''}>{usd(-r.maxDrawdown)}</td>
                    <td className={signClass(r.worstDay)}>{usd(r.worstDay)}</td>
                    <td>{r.avgDurationMin === null ? '—' : `${num(r.avgDurationMin, 1)} min`}</td>
                    <td>{r.days}</td>
                    <td className={signClass(r.netPerDay ?? 0)}>
                      {r.netPerDay === null ? '—' : signedUsd(r.netPerDay)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="note">
            <b>Cómo se lee.</b> {report.contracts} contrato, comisión {usd(report.commission)} por operación y sin
            deslizamiento; del {dateTime(report.data.from)} al {dateTime(report.data.to)}. Todas las variantes llevan
            tope duro diario de -$60 en todas las variantes (en la muestra, las 31 que superaban ese límite mejoraron
            neto, PF y drawdown al cortarlo en -60). «Peor día» es la peor jornada neta de la variante. «Tiempo medio» es la duración
            de cada operación; «Neto/día» reparte el resultado entre las jornadas con operaciones. Es una comparación
            in-sample y exploratoria: no es validación fuera de muestra ni garantía. La ventana NY AM 09:30–11:00 se
            amplió después de ver 09:45–10:30, así que su primer puesto es el más expuesto a sobreajuste. Las pruebas de
            2 ticks de deslizamiento y las salidas por objetivo/stop o gestión M5 no entran en este ranking.
          </div>
        </>
      )}
      {report && report.rows.length === 0 && (
        <div className="empty">Ninguna variante llegó al mínimo de operaciones.</div>
      )}
    </section>
  );
}

export function Resumen({
  data,
  modo,
  selectedId,
  onSelect,
}: {
  data: BacktestReport;
  modo: ModoVista;
  selectedId: number | null;
  onSelect: (id: number) => void;
}) {
  const s = data.summary;
  const [page, setPage] = useState(0);

  const selectedTrade =
    (selectedId == null ? null : data.trades.find((t) => t.id === selectedId)) ?? data.trades[0] ?? null;
  const selectedIndex = selectedTrade ? data.trades.findIndex((t) => t.id === selectedTrade.id) : -1;

  useEffect(() => {
    setPage(0);
  }, [data]);

  useEffect(() => {
    if (modo === 'grafico' && selectedIndex >= 0) {
      setPage(Math.floor(selectedIndex / PAGE_SIZE));
    }
  }, [selectedIndex, modo]);

  const irA = (delta: number) => {
    if (selectedIndex < 0) return;
    const next = data.trades[Math.max(0, Math.min(data.trades.length - 1, selectedIndex + delta))];
    if (next) onSelect(next.id);
  };

  const totalPages = Math.max(1, Math.ceil(data.trades.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages - 1);
  const pageRows = data.trades.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const equity = useMemo(
    () => data.equity.map((p) => ({ ts: p.ts, pnl: p.pnl, equity: p.cumulative })),
    [data],
  );

  const muestraCorta = s.trades > 0 && s.trades < MINIMO;
  const ambiguasAltas = (s.ambiguousPct ?? 0) > AMBIGUAS_MAX;
  const descartadas = data.skipped.busy + data.skipped.limits + data.skipped.noData;

  return (
    <>
      <div className="bt-meta">
        <span>
          <b>{data.data.symbol}</b> · {num(data.data.completeFiveMinuteBars, 0)} velas de 5 m completas de{' '}
          {num(data.data.fiveMinuteBars, 0)} · {dateTime(data.data.from)} a {dateTime(data.data.to)}
        </span>
        <span>
          Comisión {usd(data.config.commission)} por contrato · deslizamiento {data.config.slippage} tick(s) por lado ·
          1 contrato
          {data.config.exitMode === 'siguiente_vela'
            ? ' · salida al cierre de la M5 siguiente'
            : data.config.exitMode === 'gestion_m5'
              ? ` · salida con gestión M5 (${data.config.manageMode === 'be' ? 'BE fijo' : data.config.manageMode === 'intermedio' ? 'BE intermedio' : 'BE del máximo'})`
              : ' · salida por objetivo/stop'}
          {data.config.emaFilter !== 'ninguno' && (
            <> · tendencia {data.config.emaFilter === 'alineadas' ? 'alineada' : 'por precio'} EMA
              {data.config.emaFast}/EMA{data.config.emaSlow}</>
          )}
          {data.config.direction === 'H1' ? (
            <> · dirección automática por vela H1 {data.config.h1Basis === 'cerrada' ? 'última cerrada' : 'en curso'}</>
          ) : data.config.direction === 'DIARIA' ? (
            <> · dirección automática por vela diaria {data.config.dailyBasis === 'cerrada' ? 'última cerrada' : 'en curso'}</>
          ) : data.config.h1Filter !== 'ninguno' ? (
            <> · filtro H1 {data.config.h1Basis === 'cerrada' ? 'última cerrada' : 'en curso'} a favor</>
          ) : null}
          {data.config.direction !== 'DIARIA' && data.config.dailyFilter !== 'ninguno' && (
            <> · filtro diario a favor ({data.config.dailyBasis === 'cerrada' ? 'última cerrada' : 'en curso'})</>
          )}
          {data.config.patternTimeframe === 'm15' && (
            <> · patrón en vela M15 cerrada</>
          )}
          {data.config.minFavor > 0 && (
            <> · alineación ≥{data.config.minFavor} marco(s) a favor</>
          )}
          {data.config.h1NoContra && <> · H1 de la pila no en contra</>}
          {data.config.avoidLongAfterBearishSweep && <> · evita largos tras barrido bajista M15</>}
          {data.config.onePerM15 && <> · máx. 1 entrada por M15</>}
          {data.config.lossDay > 0 && <> · tope duro diario {usd(data.config.lossDay)}</>}
          {data.config.volumeProfile !== 'ninguno' && (
            <>
              {' '}· perfil volumen aprox.{' '}
              {data.config.volumeProfile === 'poc' ? 'POC' : 'área de valor 70%'} (
              {data.config.volumeProfileBasis === 'anterior' ? 'jornada anterior' : 'en curso'})
            </>
          )}
        </span>
      </div>

      {s.trades === 0 ? (
        <div className="news-alert">
          <b>Sin operaciones simuladas</b>
          <span>
            Ninguna vela cumplió a la vez el filtro de fecha, sesión, horario, dirección y patrón. Prueba a quitar
            algún filtro o a ampliar el rango de fechas.
          </span>
        </div>
      ) : (
        <>
          <Tiles s={s} />

          {muestraCorta && (
            <div className="news-alert">
              <b>Muestra corta</b>
              <span>
                Solo hay {s.trades} operaciones simuladas. Por debajo de {MINIMO}, el acierto y el profit factor son
                una anécdota y no una medición. Alarga el periodo o quita filtros antes de sacar conclusiones.
              </span>
            </div>
          )}

          {ambiguasAltas && (
            <div className="news-alert">
              <b>Resolución ambigua</b>
              <span>
                En el {pct1(s.ambiguousPct)} de las operaciones el precio tocó objetivo y stop dentro de la misma vela
                nativa. Se cuentan como stop, que es la hipótesis conservadora. Con este porcentaje, el resultado lo
                decide esa regla de desempate y no el mercado: separa más el objetivo y el stop.
              </span>
            </div>
          )}

          <div className="note">
            <b>Cómo se lee.</b> Todo está en neto (comisión incluida) y a un contrato. Mediana{' '}
            <span className={signClass(s.medianNet ?? 0)}>
              {s.medianNet === null ? '—' : signedUsd(s.medianNet)}
            </span>{' '}
            ({formatTicks(s.medianTicks ?? 0)} ticks) · duración media {numero(s.avgDurationMin, 1)} min · ambiguas{' '}
            {s.ambiguous} ({pct1(s.ambiguousPct)}) · media ganadora {signedUsd(s.avgWin ?? 0)} · media perdedora{' '}
            {signedUsd(s.avgLoss ?? 0)}.
            {s.unresolved > 0 && (
              <>
                {' '}
                {s.unresolved} operación(es) se cerraron al acabarse los datos, fuera de la regla de salida.
              </>
            )}
            {s.clipped > 0 && (
              <>
                {' '}
                {s.clipped} operación(es) se cortaron exactamente en el tope duro diario.
              </>
            )}
            {descartadas > 0 && (
              <>
                {' '}
                Se descartaron {descartadas} señales: {data.skipped.busy} por posición abierta, {data.skipped.limits} por
                límites de la regla y {data.skipped.noData} por falta de velas posteriores.
              </>
            )}
          </div>

          {modo === 'grafico' && selectedTrade && (
            <>
              <div className="bt-chart-cab">
                <h3>Recorrido en gráfico</h3>
                <div className="bt-chart-nav">
                  <button type="button" onClick={() => irA(-1)} disabled={selectedIndex <= 0}>
                    Anterior
                  </button>
                  <span>
                    Operación {selectedIndex + 1} de {data.trades.length}
                  </span>
                  <button
                    type="button"
                    onClick={() => irA(1)}
                    disabled={selectedIndex >= data.trades.length - 1}
                  >
                    Siguiente
                  </button>
                </div>
              </div>
              <BacktestChart data={data} trade={selectedTrade} />
            </>
          )}

          {equity.length > 1 && (
            <>
              <h3>Curva de capital simulada</h3>
              <EquityChart points={equity} />
            </>
          )}

          {data.bySession.length > 1 && (
            <>
              <h3>Por sesión</h3>
              <table>
                <thead>
                  <tr>
                    <th className="izq">Sesión</th>
                    <th>Operaciones</th>
                    <th>Acierto</th>
                    <th>Profit factor</th>
                    <th>Neto</th>
                    <th>Mediana</th>
                  </tr>
                </thead>
                <tbody>
                  {data.bySession.map((r) => (
                    <tr key={r.session}>
                      <td className="izq"><b>{sessionLabel(r.session)}</b></td>
                      <td>{r.trades}</td>
                      <td>{pct1(r.winRate)}</td>
                      <td>{r.profitFactor === null ? (r.wins > 0 && r.netPnl > 0 ? 'sin pérdidas' : '—') : num(r.profitFactor, 2)}</td>
                      <td className={signClass(r.netPnl)}>{signedUsd(r.netPnl)}</td>
                      <td className={signClass(r.medianNet ?? 0)}>{r.medianNet === null ? '—' : signedUsd(r.medianNet)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}

          <div className="bt-tabla-cab">
            <h3>Operaciones simuladas ({data.trades.length})</h3>
            <button type="button" onClick={() => descargarCsv(data)}>Descargar CSV</button>
          </div>

          <table>
            <thead>
              <tr>
                <th className="izq">#</th>
                <th className="izq">Entrada</th>
                <th className="izq">Salida</th>
                <th>Dir.</th>
                <th>Precio entrada</th>
                <th>Precio salida</th>
                <th className="izq">Motivo</th>
                <th>Ticks netos</th>
                <th>Neto</th>
              </tr>
            </thead>
            <tbody>
              {pageRows.map((t: BacktestTrade) => {
                const esSeleccionada = modo === 'grafico' && selectedTrade?.id === t.id;
                const clase = [modo === 'grafico' ? 'bt-fila-click' : '', esSeleccionada ? 'bt-fila-sel' : '']
                  .filter(Boolean)
                  .join(' ');
                return (
                  <tr
                    key={t.id}
                    className={clase || undefined}
                    onClick={modo === 'grafico' ? () => onSelect(t.id) : undefined}
                    title={modo === 'grafico' ? 'Ver esta operación en el gráfico' : undefined}
                  >
                    <td className="izq">
                      {t.id}
                      {esSeleccionada && <span className="bt-sel-mark"> · viendo</span>}
                    </td>
                    <td className="izq">{dateTime(t.entryTs).slice(0, 11)}</td>
                    <td className="izq">{dateTime(t.exitTs).slice(0, 11)}</td>
                    <td>{t.direction === 'LONG' ? 'Long' : 'Short'}</td>
                    <td>{num(t.entryPrice, 2)}</td>
                    <td>{num(t.exitPrice, 2)}</td>
                    <td className="izq">
                      {EXIT_LABEL[t.exitReason] ?? t.exitReason}
                      {t.clipped && (
                        <span style={{ color: 'var(--warn)', marginLeft: 5 }} title="Cortada exactamente en el tope duro diario">
                          tope día
                        </span>
                      )}
                      {t.ambiguous && (
                        <span style={{ color: 'var(--warn)', marginLeft: 5 }} title="Objetivo y stop tocados en la misma vela nativa; se contó como stop">
                          ambigua
                        </span>
                      )}
                    </td>
                    <td className={signClass(t.netTicks)}>{formatTicks(t.netTicks)}</td>
                    <td className={signClass(t.netPnl)}>{signedUsd(t.netPnl)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {totalPages > 1 && (
            <div className="pager">
              <span className="info">
                Página {currentPage + 1} de {totalPages} · {data.trades.length} operaciones
              </span>
              <button type="button" onClick={() => setPage(Math.max(0, currentPage - 1))} disabled={currentPage === 0}>
                Anterior
              </button>
              <button
                type="button"
                onClick={() => setPage(Math.min(totalPages - 1, currentPage + 1))}
                disabled={currentPage >= totalPages - 1}
              >
                Siguiente
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}

export function BacktestPanel() {
  const [form, setForm] = useState<Form>(INICIAL);
  const [data, setData] = useState<BacktestReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [modo, setModo] = useState<ModoVista>('rapido');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [ranking, setRanking] = useState<BacktestRankingReport | null>(null);
  const [rankingLoading, setRankingLoading] = useState(false);
  const [rankingError, setRankingError] = useState<string | null>(null);
  const seq = useRef(0);
  const rankingSeq = useRef(0);
  const rankingSymbol = useRef<string | null>(null);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
  };

  const cargarRanking = useCallback((symbol?: string) => {
    const id = ++rankingSeq.current;
    setRankingLoading(true);
    setRankingError(null);
    setRanking(null);
    api
      .backtestLeaderboard(symbol)
      .then((r) => {
        if (id === rankingSeq.current) setRanking(r);
      })
      .catch((e: unknown) => {
        if (id === rankingSeq.current) {
          setRankingError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        if (id === rankingSeq.current) setRankingLoading(false);
      });
  }, []);

  const ejecutar = useCallback((f: Form = form) => {
    const id = ++seq.current;
    setCargando(true);
    const q: Record<string, string> = {};
    for (const [k, v] of Object.entries(f)) {
      const value = v.trim();
      if (value !== '') q[k] = value;
    }

    api
      .backtest(q)
      .then((d) => {
        if (id !== seq.current) return;
        setData(d);
        setSelectedId(d.trades[0]?.id ?? null);
        setError(null);
        setForm((prev) => (prev.symbol ? prev : { ...prev, symbol: d.config.symbol }));
      })
      .catch((e: unknown) => {
        if (id !== seq.current) return;
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (id === seq.current) setCargando(false);
      });
  }, [form]);

  // Solo al montar: cargar el candidato con los valores iniciales. Los cambios
  // de los mandos NO disparan una simulacion por cada tecla; se pide a mano.
  useEffect(() => {
    ejecutar(INICIAL);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // El ranking se pide DESPUES del primer backtest para no bloquear la carga
  // inicial con 33 variantes. Si cambia el simbolo, se recalcula para el nuevo.
  useEffect(() => {
    const sym = data?.config.symbol;
    if (!sym || rankingSymbol.current === sym) return;
    rankingSymbol.current = sym;
    cargarRanking(sym);
  }, [data?.config.symbol, cargarRanking]);

  const aplicar = (patch: Partial<Form>) => {
    const next = { ...form, ...patch };
    setForm(next);
    ejecutar(next);
  };

  const actual = PATTERNS.find((p) => p.id === form.pattern);
  const symbols = data?.symbols ?? [];
  const config: BacktestConfig | undefined = data?.config;

  return (
    <div className="panel">
      <h2>Backtest sobre velas de 5 minutos</h2>
      <div className="note bt-intro">
        Simula una regla completa sobre el histórico de velas. La señal se decide con la vela de 5 m ya cerrada y se
        entra en la apertura de la siguiente. Con salida a la próxima M5 se cierra en el cierre de esa misma vela; con
        objetivo/stop se usan las velas nativas posteriores (30 s / 1 min); con gestión M5 el stop se mueve al cerrar
        cada vela M5 y lo gatillan las siguientes. En todos los casos sin mirar el futuro. No usa tus operaciones
        reales: es mercado puro.
      </div>

      <div className="bt-modos" role="group" aria-label="Modo de visualización del backtest">
        <button
          type="button"
          className={`bt-modo${modo === 'rapido' ? ' on' : ''}`}
          onClick={() => setModo('rapido')}
          aria-pressed={modo === 'rapido'}
        >
          <b>Simulación rápida</b>
          <span>Solo resultado y tablas, sin pedir velas extra</span>
        </button>
        <button
          type="button"
          className={`bt-modo${modo === 'grafico' ? ' on' : ''}`}
          onClick={() => setModo('grafico')}
          aria-pressed={modo === 'grafico'}
        >
          <b>Ver en gráfico</b>
          <span>Velas M5, entrada/salida y recorrido operación por operación</span>
        </button>
      </div>

      <form
        className="bt-form"
        onSubmit={(e) => {
          e.preventDefault();
          ejecutar();
        }}
      >
        <div className="bt-grupo">
          <div className="bt-grupo-k">Entrada</div>
          <div className="bt-campos">
            <Campo label="Símbolo" title="Instrumento sobre el que se simula. Solo aparece el que tiene velas guardadas.">
              <select value={form.symbol} onChange={(e) => set('symbol', e.target.value)}>
                {form.symbol && !symbols.some((s) => s.symbol === form.symbol) && (
                  <option value={form.symbol}>{form.symbol}</option>
                )}
                {symbols.map((s) => (
                  <option key={s.symbol} value={s.symbol}>
                    {s.symbol} ({num(s.bars, 0)} velas)
                  </option>
                ))}
              </select>
            </Campo>
            <Campo label="Desde (jornada)" title="Fecha de jornada de mercado (corte a las 18:00 de Nueva York). Vacío = todo el histórico.">
              <input type="date" value={form.from} onChange={(e) => set('from', e.target.value)} />
            </Campo>
            <Campo label="Hasta (jornada)" title="Fecha de jornada de mercado, inclusive. Vacío = hasta el último dato.">
              <input type="date" value={form.to} onChange={(e) => set('to', e.target.value)} />
            </Campo>
            <Campo label="Sesión" title="Killzone de la ENTRADA, en hora de Nueva York.">
              <select value={form.session} onChange={(e) => set('session', e.target.value)}>
                {SESSIONS.map((s) => (
                  <option key={s.id} value={s.id}>{s.label}</option>
                ))}
              </select>
            </Campo>
            <Campo label="Hora desde" title="Hora de mercado de la entrada, inclusiva. Vacío = sin límite inferior.">
              <input type="time" value={form.fromTime} onChange={(e) => set('fromTime', e.target.value)} />
            </Campo>
            <Campo label="Hora hasta" title="Hora de mercado de la entrada, inclusiva. Si es menor que 'desde', la ventana cruza medianoche.">
              <input type="time" value={form.toTime} onChange={(e) => set('toTime', e.target.value)} />
            </Campo>
            <Campo
              label="Dirección"
              title="Dirección de la operación. H1: según vela horaria. Diaria: alcista busca largos y bajista busca cortos. Fija: solo largos o solo cortos."
            >
              <select
                value={form.direction}
                onChange={(e) => set('direction', e.target.value as BacktestDirectionChoice)}
              >
                <option value="H1">Según vela H1 (alcista largo / bajista corto)</option>
                <option value="DIARIA">Según vela diaria (alcista largo / bajista corto)</option>
                <option value="SHORT">Corto (Short)</option>
                <option value="LONG">Largo (Long)</option>
              </select>
            </Campo>
            <Campo label="Patrón de la vela cerrada" title="Se evalúa con la última vela del marco elegido que acaba de cerrar, nunca con la que se está formando.">
              <select value={form.pattern} onChange={(e) => set('pattern', e.target.value)}>
                {PATTERNS.map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
            </Campo>
            <Campo
              label="Marco del patrón"
              title="M5 usa la vela de 5 minutos. M15 usa la vela de 15 minutos ya cerrada, como el diario. En M15 están soportados los barridos y «sin filtro»."
            >
              <select
                value={form.patternTimeframe}
                onChange={(e) => set('patternTimeframe', e.target.value as 'm5' | 'm15')}
              >
                <option value="m5">M5 (5 minutos)</option>
                <option value="m15">M15 (15 minutos)</option>
              </select>
            </Campo>
            <Campo
              label="Filtro EMA"
              title="La tendencia se mide sobre el cierre de la misma vela de 5 m. En cortos, el cierre debe quedar por debajo de las EMAs; en largos, por encima."
            >
              <select
                value={form.emaFilter}
                onChange={(e) => set('emaFilter', e.target.value as BacktestEmaFilter)}
              >
                <option value="ninguno">Sin filtro EMA</option>
                <option value="precio">Precio del lado correcto de las EMAs</option>
                <option value="alineadas">Precio + EMAs alineadas</option>
              </select>
            </Campo>
            <Campo label="EMA rápida" title="Periodo de la EMA rápida, en velas de 5 m. Por defecto 20.">
              <input
                type="number"
                min="2"
                max="400"
                step="1"
                style={{ width: 90 }}
                disabled={form.emaFilter === 'ninguno'}
                value={form.emaFast}
                onChange={(e) => set('emaFast', e.target.value)}
              />
            </Campo>
            <Campo label="EMA lenta" title="Periodo de la EMA lenta, en velas de 5 m. Por defecto 50.">
              <input
                type="number"
                min="2"
                max="400"
                step="1"
                style={{ width: 90 }}
                disabled={form.emaFilter === 'ninguno'}
                value={form.emaSlow}
                onChange={(e) => set('emaSlow', e.target.value)}
              />
            </Campo>
            {form.direction !== 'H1' && (
              <Campo
                label="Filtro H1"
                title="Con dirección fija, los largos solo pasan con H1 alcista y los cortos solo con H1 bajista."
              >
                <select
                  value={form.h1Filter}
                  onChange={(e) => set('h1Filter', e.target.value as BacktestH1Filter)}
                >
                  <option value="ninguno">Sin filtro H1</option>
                  <option value="a_favor">Solo a favor de la vela H1</option>
                </select>
              </Campo>
            )}
            <Campo
              label="Vela H1"
              title="En curso compara la apertura de la hora actual con el cierre de la vela M5 de la señal. Última cerrada usa la última H1 completa anterior."
            >
              <select
                value={form.h1Basis}
                disabled={form.direction !== 'H1' && form.h1Filter === 'ninguno'}
                onChange={(e) => set('h1Basis', e.target.value as BacktestH1Basis)}
              >
                <option value="en_curso">En curso (hora actual)</option>
                <option value="cerrada">Última cerrada</option>
              </select>
            </Campo>
            <Campo
              label="Vela diaria"
              title="Última cerrada usa la jornada de mercado anterior (18:00–17:00 NY). En curso compara la apertura de la jornada actual con el cierre de la vela M5 de la señal."
            >
              <select
                value={form.dailyBasis}
                disabled={form.direction !== 'DIARIA' && form.dailyFilter === 'ninguno'}
                onChange={(e) => set('dailyBasis', e.target.value as BacktestDailyBasis)}
              >
                <option value="cerrada">Última cerrada (jornada anterior)</option>
                <option value="en_curso">En curso (jornada actual)</option>
              </select>
            </Campo>
            {form.direction !== 'DIARIA' && (
              <Campo
                label="Filtro diario"
                title="Con dirección fija o por H1, exige que la operación vaya en la misma dirección que la vela diaria."
              >
                <select
                  value={form.dailyFilter}
                  onChange={(e) => set('dailyFilter', e.target.value as BacktestDailyFilter)}
                >
                  <option value="ninguno">Sin filtro diario</option>
                  <option value="a_favor">Solo a favor de la vela diaria</option>
                </select>
              </Campo>
            )}
            <Campo
              label="Mín. marcos a favor"
              title="Alineación multi-marco M1/M15/H1/H4 con EMA 8/21/55/200 y velas cerradas. 0 = sin filtro; 1 a 4 exige al menos esos marcos a favor."
            >
              <input
                type="number"
                min="0"
                max="4"
                step="1"
                style={{ width: 90 }}
                value={form.minFavor}
                onChange={(e) => set('minFavor', e.target.value)}
              />
            </Campo>
            <Campo
              label="H1 de la pila no en contra"
              title="Con la pila de EMAs del marco H1 explícitamente en contra, descarta la entrada. No exige que H1 esté a favor."
            >
              <select value={form.h1NoContra} onChange={(e) => set('h1NoContra', e.target.value)}>
                <option value="0">No exigir</option>
                <option value="1">Descartar si H1 está en contra</option>
              </select>
            </Campo>
            <Campo
              label="No comprar tras barrido bajista M15"
              title="Si la última vela M15 cerrada fue barrido de máximos (barrido_bajista), descarta los largos. Los cortos siguen permitidos."
            >
              <select
                value={form.avoidLongAfterBearishSweep}
                onChange={(e) => set('avoidLongAfterBearishSweep', e.target.value)}
              >
                <option value="0">Permitir largos</option>
                <option value="1">Evitar largos tras barrido bajista M15</option>
              </select>
            </Campo>
            <Campo
              label="Un intento por M15"
              title="Como máximo una entrada por vela de 15 minutos; las señales siguientes dentro del mismo M15 se descartan."
            >
              <select value={form.onePerM15} onChange={(e) => set('onePerM15', e.target.value)}>
                <option value="0">Permitir varias</option>
                <option value="1">Máximo una por M15</option>
              </select>
            </Campo>
            <Campo
              label="Perfil de volumen"
              title="Filtro aproximado sobre el perfil de volumen: POC = precio del lado correcto del nivel con más volumen; Valor = cierre fuera del área de valor del 70%."
            >
              <select
                value={form.volumeProfile}
                onChange={(e) => set('volumeProfile', e.target.value as BacktestVolumeProfile)}
              >
                <option value="ninguno">Sin filtro de volumen</option>
                <option value="poc">Del lado correcto del POC</option>
                <option value="valor">Fuera del área de valor (70%)</option>
              </select>
            </Campo>
            <Campo
              label="Base del perfil"
              title="Jornada anterior usa el perfil ya cerrado de la jornada previa. En curso usa el perfil que se va formando con las velas M5 cerradas de la jornada actual."
            >
              <select
                value={form.volumeProfileBasis}
                disabled={form.volumeProfile === 'ninguno'}
                onChange={(e) => set('volumeProfileBasis', e.target.value as BacktestVolumeProfileBasis)}
              >
                <option value="anterior">Jornada anterior (cerrada)</option>
                <option value="en_curso">Jornada en curso</option>
              </select>
            </Campo>
          </div>
          {actual && <div className="note bt-ayuda">{actual.help}</div>}
          {form.emaFilter !== 'ninguno' && (
            <div className="note bt-ayuda">
              Tendencia con EMA{form.emaFast}/EMA{form.emaSlow}: en cortos, el cierre debe quedar por debajo de las dos;
              en largos, por encima. «Alineadas» exige además EMA rápida por debajo de la lenta en cortos y por encima
              en largos. Todo se calcula con velas de 5 m ya cerradas.
            </div>
          )}
          {form.direction === 'H1' && (
            <div className="note bt-ayuda">
              Dirección automática por H1: si la vela H1 es alcista se buscan largos y si es bajista, cortos. El patrón
              y las EMAs de 5 m se evalúan en esa dirección.{' '}
              {form.h1Basis === 'en_curso'
                ? 'Se compara la apertura de la hora actual con el cierre de la vela M5 de la señal.'
                : 'Se usa la última vela H1 ya cerrada antes de la señal.'}
            </div>
          )}
          {form.direction !== 'H1' && form.h1Filter !== 'ninguno' && (
            <div className="note bt-ayuda">
              Dirección H1: los largos solo pasan si la vela H1 es alcista y los cortos si es bajista.{' '}
              {form.h1Basis === 'en_curso'
                ? 'Se compara la apertura de la hora actual con el cierre de la vela M5 de la señal.'
                : 'Se usa la última vela H1 ya cerrada antes de la señal.'}
            </div>
          )}
          {(form.direction === 'DIARIA' || form.dailyFilter !== 'ninguno') && (
            <div className="note bt-ayuda">
              Vela diaria = jornada de mercado 18:00–17:00 NY.{' '}
              {form.direction === 'DIARIA'
                ? 'Dirección automática: diaria alcista busca largos y diaria bajista busca cortos; el patrón debe ir en esa dirección (por ejemplo «3 velas seguidas a favor»).'
                : 'El filtro diario exige que largos y cortos vayan en la misma dirección que la vela diaria.'}{' '}
              {form.dailyBasis === 'cerrada'
                ? 'Se usa la última jornada ya cerrada, sin mirar la jornada en curso.'
                : 'Se compara la apertura de la jornada actual con el cierre de la M5 de la señal; no usa velas posteriores.'}
            </div>
          )}
          {form.volumeProfile !== 'ninguno' && (
            <div className="note bt-ayuda">
              Perfil de volumen aproximado: reparte el volumen comprado + vendido de cada vela M5 por igual entre su
              mínimo y su máximo; no es un perfil nativo por nivel de precio. Se exige el cierre M5 de la señal del lado
              correcto del POC en largos (arriba) y cortos (abajo)
              {form.volumeProfile === 'valor' ? ', o fuera del área de valor del 70% (sobre el VAH en largos, bajo el VAL en cortos).' : '.'}{' '}
              {form.volumeProfileBasis === 'anterior'
                ? 'Se usa el perfil de la jornada anterior ya cerrada.'
                : 'Se usa el perfil que se va formando con las velas cerradas de la jornada actual.'}
            </div>
          )}
        </div>

        <div className="bt-grupo">
          <div className="bt-grupo-k">Salida y costes</div>
          <div className="bt-campos">
            <Campo
              label="Forma de salida"
              title="Cierre a la próxima M5: entra en la apertura siguiente y cierra en el cierre de esa misma vela M5. Objetivo/stop: usa las barreras y el tiempo con velas nativas. BE/trailing M5: mantiene la posición y mueve el stop tras cada vela M5 cerrada; las velas siguientes lo gatillan."
            >
              <select
                value={form.exitMode}
                onChange={(e) => set('exitMode', e.target.value as BacktestExitMode)}
              >
                <option value="siguiente_vela">Cierre a la próxima M5 (1 vela)</option>
                <option value="gestion_m5">BE / trailing gestionado en M5 (varias velas)</option>
                <option value="barreras">Objetivo / stop / tiempo</option>
              </select>
            </Campo>
            {form.exitMode === 'gestion_m5' && (
              <>
                <Campo
                  label="Gestión del stop"
                  title="Se aplica después de cada vela M5 cerrada y solo puede mover el stop a favor. BE fijo lo deja en la entrada; intermedio lo deja en la mitad entre la entrada y el mejor extremo favorable; máximo lo sigue a una distancia configurable."
                >
                  <select
                    value={form.manageMode}
                    onChange={(e) => set('manageMode', e.target.value as BacktestManageMode)}
                  >
                    <option value="be">BE fijo (entrada)</option>
                    <option value="intermedio">BE intermedio (mitad del máximo favorable)</option>
                    <option value="maximo">BE del máximo (con distancia)</option>
                  </select>
                </Campo>
                <Campo
                  label="Activar BE a favor (ticks)"
                  title="Ticks a favor desde la entrada que deben alcanzarse para mover el stop por primera vez. 0 = desde la primera vela M5 cerrada."
                >
                  <input type="number" min="0" max="1000" step="1" style={{ width: 90 }} value={form.manageStart} onChange={(e) => set('manageStart', e.target.value)} />
                </Campo>
                <Campo
                  label="Distancia al máximo (ticks)"
                  title="Solo con 'BE del máximo'. El stop queda esa cantidad por debajo del máximo favorable en largos o por encima del mínimo favorable en cortos. 0 = justo en el extremo."
                >
                  <input type="number" min="0" max="1000" step="1" style={{ width: 90 }} disabled={form.manageMode !== 'maximo'} value={form.manageTrail} onChange={(e) => set('manageTrail', e.target.value)} />
                </Campo>
              </>
            )}
            <Campo label="Objetivo (ticks)" title="Distancia al objetivo en ticks por contrato. En MNQ, 1 tick = 0,25 puntos = 0,50 $. No se usa con cierre a la próxima M5.">
              <input type="number" min="1" max="1000" step="1" style={{ width: 90 }} disabled={form.exitMode === 'siguiente_vela'} value={form.target} onChange={(e) => set('target', e.target.value)} />
            </Campo>
            <Campo label="Stop (ticks)" title="Distancia al stop inicial en ticks por contrato. No se usa con cierre a la próxima M5, excepto en la trampa 2, donde sí define el stop fijo o el tope de la cola de la primera M1.">
              <input type="number" min="1" max="1000" step="1" style={{ width: 90 }} disabled={form.exitMode === 'siguiente_vela' && form.pattern !== 'trampa2'} value={form.stop} onChange={(e) => set('stop', e.target.value)} />
            </Campo>
            {form.pattern === 'trampa2' && (
              <Campo label="Modo de stop de la trampa 2" title="Fijo: stop a N ticks de la entrada. Cola M1: stop en el mínimo (largo) o máximo (corto) de la primera M1. Cola con tope: cola de la primera M1 limitada a N ticks.">
                <select value={form.stopMode} onChange={(e) => set('stopMode', e.target.value as 'fijo' | 'cola_m1' | 'cola_m1_tope')}>
                  <option value="fijo">Fijo (ticks)</option>
                  <option value="cola_m1">Cola de la primera M1</option>
                  <option value="cola_m1_tope">Cola de la primera M1 con tope</option>
                </select>
              </Campo>
            )}
            <Campo label="Máximo en mercado (min)" title="Si no toca objetivo ni stop gestionado, se cierra al precio de la última vela anterior a este plazo. No se usa con cierre a la próxima M5.">
              <input type="number" min="1" max="1440" step="1" style={{ width: 90 }} disabled={form.exitMode === 'siguiente_vela'} value={form.hold} onChange={(e) => set('hold', e.target.value)} />
            </Campo>
            <Campo label="Comisión $/contrato" title="Ida y vuelta. Si se deja vacío, usa la comisión configurada en Ajustes.">
              <input
                type="number"
                min="0"
                max="100"
                step="0.01"
                style={{ width: 100 }}
                placeholder={config ? num(config.commission, 2) : 'Ajustes'}
                value={form.commission}
                onChange={(e) => set('commission', e.target.value)}
              />
            </Campo>
            <Campo label="Deslizamiento (ticks por lado)" title="Ticks adversos que se suman a la entrada y a la salida. 0 = sin deslizamiento.">
              <input type="number" min="0" max="50" step="0.5" style={{ width: 90 }} value={form.slippage} onChange={(e) => set('slippage', e.target.value)} />
            </Campo>
          </div>
          {form.exitMode === 'siguiente_vela' && (
            <div className="note bt-ayuda">
              Cierre a la próxima M5: se entra en la apertura de la vela siguiente a la señal y se sale en el cierre de
              esa misma vela. Objetivo, stop y tiempo no se usan en este modo.
            </div>
          )}
          {form.exitMode === 'gestion_m5' && (
            <div className="note bt-ayuda">
              Gestión M5: se entra en la apertura de la vela siguiente con el stop y objetivo iniciales. Al cerrar cada
              M5 se actualiza el mejor extremo favorable y, si ya se alcanzaron los ticks de activación, el stop se
              mueve a favor (BE fijo, intermedio o a distancia del máximo). El stop movido nunca se afloja y lo gatillan
              las M5 posteriores, incluida una apertura con hueco peor. Máximo y mínimo de la vela que mueve el stop no
              se usan para salir dentro de esa misma vela; si una M5 toca stop y objetivo a la vez, se cobra el stop y se
              marca ambigua. Con objetivo/stop muy estrechos respecto al rango de una M5 (por ejemplo 40/60 ticks en
              NQ), muchas operaciones se resuelven en la propia vela de entrada; para estudiar BE/trailing conviene
              ampliar las barreras o el plazo.
            </div>
          )}
        </div>

        <div className="bt-grupo">
          <div className="bt-grupo-k">Límites de la regla</div>
          <div className="bt-campos">
            <Campo label="Máx. operaciones por sesión" title="0 = sin tope. Cada reentrada cuenta como operación nueva.">
              <input type="number" min="0" max="500" step="1" style={{ width: 90 }} value={form.maxSession} onChange={(e) => set('maxSession', e.target.value)} />
            </Campo>
            <Campo label="Máx. operaciones por jornada" title="0 = sin tope. Cuenta todas las sesiones de la jornada de mercado.">
              <input type="number" min="0" max="500" step="1" style={{ width: 90 }} value={form.maxDay} onChange={(e) => set('maxDay', e.target.value)} />
            </Campo>
            <Campo label="Pérdida máx. sesión ($)" title="En neto y en positivo. Al cierre de una operación que deja la sesión en -X o peor, no se abren más en esa sesión. 0 = sin tope.">
              <input type="number" min="0" max="100000" step="5" style={{ width: 100 }} value={form.lossSession} onChange={(e) => set('lossSession', e.target.value)} />
            </Campo>
            <Campo label="Pérdida máx. día ($)" title="Tope duro diario en neto y en positivo. La operación que cruza -X se cierra exactamente en -X, sin deslizamiento, y no se abre ninguna otra esa jornada. 0 = sin tope.">
              <input type="number" min="0" max="100000" step="5" style={{ width: 100 }} value={form.lossDay} onChange={(e) => set('lossDay', e.target.value)} />
            </Campo>
            <Campo label="Máx. operaciones por hora" title="Máximo de entradas por hora de reloj. 0 = sin tope.">
              <input type="number" min="0" max="500" step="1" style={{ width: 90 }} value={form.maxOpsH1} onChange={(e) => set('maxOpsH1', e.target.value)} />
            </Campo>
            <Campo label="Máx. pérdidas por hora" title="Máximo de operaciones perdedoras por hora de reloj. 0 = sin tope.">
              <input type="number" min="0" max="500" step="1" style={{ width: 90 }} value={form.maxLossH1} onChange={(e) => set('maxLossH1', e.target.value)} />
            </Campo>
            <Campo label="Parar tras pérdidas seguidas" title="Detiene la jornada tras N pérdidas netas consecutivas; una ganadora o un breakeven reinicia la racha. 0 = sin tope.">
              <input type="number" min="0" max="500" step="1" style={{ width: 90 }} value={form.maxConsecLoss} onChange={(e) => set('maxConsecLoss', e.target.value)} />
            </Campo>
          </div>
          <div className="note bt-ayuda">
            En los límites, 0 significa sin tope. La pérdida máxima diaria es un tope duro: la operación que cruza -X se cierra exactamente en -X y la jornada se detiene.
          </div>
        </div>

        <div className="bt-acciones">
          <button className="primary" type="submit" disabled={cargando}>
            {cargando ? 'Simulando...' : 'Ejecutar backtest'}
          </button>
          <button type="button" onClick={() => aplicar(CANDIDATO)} disabled={cargando}>
            Candidato Asia + tendencia
          </button>
          <button type="button" onClick={() => aplicar(LINEA_BASE)} disabled={cargando}>
            Línea base (sin filtro)
          </button>
          <button type="button" onClick={() => aplicar(ESTRATEGIA_D)} disabled={cargando}>
            Estrategia D (tope -$60)
          </button>
          <button type="button" onClick={() => aplicar(ESTRATEGIA_F)} disabled={cargando}>
            Estrategia F (tope -$60)
          </button>
          <button type="button" onClick={() => aplicar(TRAMPA2_NETO)} disabled={cargando}>
            Trampa 2 (mejor neto: SL 15)
          </button>
          <span className="note">
            Candidato Asia = patrón de 3 velas bajistas en M5 + Asia 20:00–21:00, dirección automática según la vela H1
            en curso, EMAs M5 20/50 alineadas en esa dirección, salida al cierre de la próxima M5 y los topes de la
            regla. Línea base = todas las velas, sin filtros de entrada, con la misma dirección H1, salida M5 y tope duro
            diario de -$60. D = 3 bajistas M5 como disparador, filtros de alineación y máximo 2/día; F = barrido/reclaim
            en M15 y máximo 3/día.
          </span>
          <div className="bt-idoneas">
            <h4>Configuración idónea por estrategia</h4>
            <div className="bt-idonea"><b>Trampa 2 (mejor neto):</b> H1 fuerte (cuerpo ≥ 50% del rango y cierre en el 25% extremo) + primera M1 en dirección de la H1 que cierra inversa devolviendo ≥ 50% de su rango. Entrada al cierre de esa M1; stop fijo 15 ticks; salida al cierre de la primera M5; sin filtros EMA/H1/diarios ni topes de cuenta; tope duro diario -$60; 1 contrato.</div>
            <div className="bt-idonea"><b>Estrategia D:</b> disparador tres_bajistas M5, dirección H1, alineación multi-marco con al menos 1 marco a favor y H1 no en contra, no comprar tras barrido bajista M15, máx. 2/día, parar tras 2 pérdidas seguidas, 8 ops/h y 5 pérdidas/h, salida cierre M5, tope -$60/día.</div>
            <div className="bt-idonea"><b>Estrategia F:</b> barrido/reclaim M15 a favor, dirección H1, alineación con al menos 1 marco a favor y H1 no en contra, máx. 3/día, parar tras 2 pérdidas seguidas, 8 ops/h y 5 pérdidas/h, salida cierre M5, tope -$60/día.</div>
          </div>
        </div>
      </form>

      {error && <div className="error">No se pudo ejecutar el backtest: {error}</div>}
      {!data && !error && <div className="empty">simulando sobre las velas...</div>}
      {data && <Resumen data={data} modo={modo} selectedId={selectedId} onSelect={setSelectedId} />}

      <RankingEstrategias
        report={ranking}
        loading={rankingLoading}
        error={rankingError}
        onReload={() => cargarRanking(data?.config.symbol)}
      />
    </div>
  );
}
