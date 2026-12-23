import { useEffect, useRef, useState } from 'react';
import { api, type BacktestRankingReport, type BacktestReport } from '../api';
import { num, signedUsd, usd } from '../format';
import { Resumen } from './BacktestPanel';

/**
 * Seccion dedicada a analizar una estrategia del top 10 del ranking.
 *
 * No mezcla el formulario del backtest: aqui solo se elige simbolo, se carga el
 * ranking, se elige una estrategia del top 10 y al pulsar Calcular se ejecuta
 * su backtest completo reutilizando el mismo Resumen/grafico del panel de
 * backtest (metricas, curva, sesiones y operacion por operacion).
 */

const pct1 = (v: number | null) => (v === null ? '—' : `${(v * 100).toFixed(1)}%`);

export function TopAnalisisPanel() {
  const [symbols, setSymbols] = useState<Array<{ symbol: string; bars: number }>>([]);
  const [symbol, setSymbol] = useState('');
  const [ranking, setRanking] = useState<BacktestRankingReport | null>(null);
  const [rankingLoading, setRankingLoading] = useState(false);
  const [rankingError, setRankingError] = useState<string | null>(null);
  const [selId, setSelId] = useState<string | null>(null);
  const [analisis, setAnalisis] = useState<BacktestReport | null>(null);
  const [analisisLoading, setAnalisisLoading] = useState(false);
  const [analisisError, setAnalisisError] = useState<string | null>(null);
  const [tradeId, setTradeId] = useState<number | null>(null);

  const rankingSeq = useRef(0);
  const analisisSeq = useRef(0);

  const cargarRanking = (sym: string) => {
    const id = ++rankingSeq.current;
    setRankingLoading(true);
    setRankingError(null);
    api
      .backtestLeaderboard(sym || undefined)
      .then((r) => {
        if (id === rankingSeq.current) {
          setRanking(r);
          setSymbol(r.symbol);
        }
      })
      .catch((e: unknown) => {
        if (id === rankingSeq.current) setRankingError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (id === rankingSeq.current) setRankingLoading(false);
      });
  };

  useEffect(() => {
    let vivo = true;
    api
      .backtest({})
      .then((d) => {
        if (!vivo) return;
        setSymbols(d.symbols);
        setSymbol(d.data.symbol);
        cargarRanking(d.data.symbol);
      })
      .catch((e: unknown) => {
        if (!vivo) return;
        setRankingError(e instanceof Error ? e.message : String(e));
        cargarRanking('');
      });
    return () => {
      vivo = false;
    };
    // Solo al montar: el simbolo y el ranking se gestionan desde aqui.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cambiarSimbolo = (sym: string) => {
    setSymbol(sym);
    setAnalisis(null);
    setAnalisisError(null);
    setTradeId(null);
    cargarRanking(sym);
  };

  const sel = ranking?.rows.find((r) => r.id === selId) ?? ranking?.rows[0] ?? null;

  const calcular = () => {
    if (!sel || !ranking) return;
    const id = ++analisisSeq.current;
    setAnalisisLoading(true);
    setAnalisisError(null);
    setTradeId(null);
    api
      .backtest({ symbol: ranking.symbol, ...sel.config })
      .then((d) => {
        if (id === analisisSeq.current) setAnalisis(d);
      })
      .catch((e: unknown) => {
        if (id === analisisSeq.current) setAnalisisError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (id === analisisSeq.current) setAnalisisLoading(false);
      });
  };

  return (
    <div>
      <h1>Analizar estrategias del top 10</h1>
      <div className="sub">
        Seccion dedicada a probar una estrategia concreta del ranking: elige simbolo y estrategia,
        pulsa Calcular y veras sus metricas completas y cada operacion en grafico para buscar
        optimizaciones. No usa tus operaciones reales: es mercado simulado, como el backtest.
      </div>

      <div className="panel">
        <div className="filters" style={{ marginBottom: 0 }}>
          <label>
            Simbolo
            <select
              value={symbol}
              onChange={(e) => cambiarSimbolo(e.target.value)}
              disabled={symbols.length === 0}
            >
              {symbol && !symbols.some((s) => s.symbol === symbol) && <option value={symbol}>{symbol}</option>}
              {symbols.map((s) => (
                <option key={s.symbol} value={s.symbol}>
                  {s.symbol} ({num(s.bars, 0)} velas)
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => cargarRanking(symbol)} disabled={rankingLoading}>
            {rankingLoading ? 'Calculando ranking...' : 'Recalcular ranking'}
          </button>
        </div>

        {rankingError && <div className="error">No se pudo calcular el ranking: {rankingError}</div>}
        {rankingLoading && !ranking && <div className="empty">calculando el ranking de estrategias...</div>}
        {ranking && ranking.rows.length === 0 && <div className="empty">El ranking no devolvió estrategias para analizar.</div>}

        {ranking && ranking.rows.length > 0 && (
          <>
            <div className="bt-top-lista">
              {ranking.rows.slice(0, 10).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={`bt-top-item${sel?.id === r.id ? ' on' : ''}`}
                  onClick={() => setSelId(r.id)}
                  aria-pressed={sel?.id === r.id}
                >
                  <span>
                    <b>#{r.rank} {r.name}</b> <span className="bt-rank-family">{r.family}</span>
                  </span>
                  <span className="bt-top-datos">
                    {signedUsd(r.netPnl)} · PF {r.profitFactor === null ? '—' : num(r.profitFactor, 2)} · {pct1(r.winRate)} · DD {usd(-r.maxDrawdown)} · Peor día {usd(r.worstDay)}
                  </span>
                </button>
              ))}
            </div>

            <div className="bt-acciones">
              <button className="primary" type="button" onClick={calcular} disabled={!sel || analisisLoading}>
                {analisisLoading ? 'Calculando...' : sel ? `Calcular y analizar: ${sel.name}` : 'Calcular y analizar'}
              </button>
              {sel?.bestConfig && <span className="note"><b>Configuración idónea:</b> {sel.bestConfig}</span>}
            </div>
          </>
        )}

        {analisisError && <div className="error">No se pudo analizar la estrategia: {analisisError}</div>}
      </div>

      {analisisLoading && !analisis && <div className="empty">ejecutando el backtest completo de la estrategia...</div>}

      {analisis && (
        <div className="panel">
          <Resumen data={analisis} modo="grafico" selectedId={tradeId} onSelect={setTradeId} />
        </div>
      )}
    </div>
  );
}
