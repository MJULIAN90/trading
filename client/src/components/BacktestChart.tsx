import {
  ColorType,
  CrosshairMode,
  createChart,
  type UTCTimestamp,
} from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import {
  api,
  type BacktestCandle,
  type BacktestCandlesReport,
  type BacktestReport,
  type BacktestTrade,
  type ChartZoneId,
} from '../api';
import {
  dateTime,
  displayOffsetAt,
  ticks as formatTicks,
  num,
  signClass,
  signedUsd,
} from '../format';
import { drawZoneLines } from './zoneLines';

/**
 * Recorrido de una operación simulada sobre las velas M5 reales.
 *
 * No reconstruye la serie a mano: pide al servidor la misma M5 que usa el
 * backtest, con las EMAs calculadas sobre el histórico completo, y pinta la
 * entrada/salida de la operación seleccionada. El resto de operaciones se ve en
 * la tabla; aquí se mira una cada vez para no tapar las velas con marcas.
 */

const FIVE_MS = 5 * 60_000;
const CANDLE_CACHE = new Map<string, BacktestCandlesReport>();

const EXIT_LABEL: Record<string, string> = {
  objetivo: 'Objetivo',
  stop: 'Stop',
  gestion: 'Gestión BE/trailing',
  tiempo: 'Tiempo',
  fin_de_datos: 'Fin de datos',
  cierre_m5: 'Cierre M5',
};

/** lightweight-charts pinta en UTC; se desplaza el tiempo a la hora de mercado. */
function toChartTime(ms: number): UTCTimestamp {
  return Math.floor((ms + displayOffsetAt(ms) * 3600_000) / 1000) as UTCTimestamp;
}

function barIndexAt(bars: BacktestCandle[], ts: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.ts <= ts) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

export function BacktestChart({ data, trade }: { data: BacktestReport; trade: BacktestTrade }) {
  const cfg = data.config;
  // Si la operación dura más que la ventana por defecto, se pide el tramo
  // suficiente para que la marca de salida quepa en el gráfico.
  const after = Math.min(300, Math.max(48, Math.ceil((trade.exitTs - trade.entryTs) / FIVE_MS) + 12));
  const before = 72;
  const requestKey = [
    cfg.symbol,
    data.data.to,
    data.data.completeFiveMinuteBars,
    trade.entryTs,
    trade.exitTs,
    before,
    after,
    cfg.emaFast,
    cfg.emaSlow,
  ].join('|');

  const [loaded, setLoaded] = useState<{ key: string; report: BacktestCandlesReport } | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [zoneId, setZoneId] = useState<ChartZoneId>('ventana');
  const [showRange, setShowRange] = useState(true);
  const [showProfile, setShowProfile] = useState(true);
  const box = useRef<HTMLDivElement | null>(null);

  const current = loaded && loaded.key === requestKey ? loaded.report : null;
  const currentError = error && error.key === requestKey ? error.message : null;
  const zone = current?.zones?.[zoneId] ?? null;

  useEffect(() => {
    const key = requestKey;
    const cached = CANDLE_CACHE.get(key);
    if (cached) {
      setLoaded({ key, report: cached });
      setError(null);
      return;
    }

    let cancelled = false;
    setError(null);

    api
      .backtestCandles({
        symbol: cfg.symbol,
        around: trade.entryTs,
        before,
        after,
        emaFast: cfg.emaFast,
        emaSlow: cfg.emaSlow,
        exitTs: trade.exitTs,
      })
      .then((report) => {
        if (cancelled) return;
        CANDLE_CACHE.set(key, report);
        if (CANDLE_CACHE.size > 60) {
          const first = CANDLE_CACHE.keys().next().value;
          if (first) CANDLE_CACHE.delete(first);
        }
        setLoaded({ key, report });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError({ key, message: e instanceof Error ? e.message : String(e) });
      });

    return () => {
      cancelled = true;
    };
    // `requestKey` ya resume símbolo, velas, tiempos y EMAs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  const bars = current?.bars ?? [];

  useEffect(() => {
    if (!bars.length) return;

    const el = box.current;
    if (!el) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#11141b' },
        textColor: '#9aa3b2',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(255,255,255,0.04)' },
        horzLines: { color: 'rgba(255,255,255,0.04)' },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: {
        borderColor: 'rgba(255,255,255,0.1)',
        scaleMargins: { top: 0.12, bottom: 0.12 },
      },
      timeScale: {
        borderColor: 'rgba(255,255,255,0.1)',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 8,
      },
      autoSize: true,
    });

    const candles = chart.addCandlestickSeries({
      upColor: '#2ecc71',
      downColor: '#e74c3c',
      borderUpColor: '#2ecc71',
      borderDownColor: '#e74c3c',
      wickUpColor: '#2ecc71',
      wickDownColor: '#e74c3c',
    });

    candles.setData(
      bars.map((b) => ({
        time: toChartTime(b.ts),
        open: b.o,
        high: b.h,
        low: b.l,
        close: b.c,
      })),
    );

    const addEma = (points: Array<number | null>, color: string) => {
      if (!points.some((v) => v !== null)) return;
      const line = chart.addLineSeries({
        color,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      line.setData(
        bars
          .map((b, i) => ({ time: toChartTime(b.ts), value: points[i] }))
          .filter((p): p is { time: UTCTimestamp; value: number } => p.value !== null && p.value !== undefined),
      );
    };

    if (cfg.emaFilter !== 'ninguno') {
      addEma(bars.map((b) => b.emaFast), '#f1c40f');
      addEma(bars.map((b) => b.emaSlow), '#5aaaff');
    }

    const entryIdx = barIndexAt(bars, trade.entryTs);
    // En objetivo/stop/gestion el toque ocurre DENTRO de la vela M5 que contiene
    // `exitTs`. En cierre M5, tiempo y fin de datos `exitTs` es el borde final:
    // la salida pertenece a la vela anterior a ese borde. Antes se restaba 1 ms
    // siempre, lo que en una salida por stop justo en el inicio de una M5 movia
    // la marca a la vela previa.
    const exitInside =
      trade.exitReason === 'objetivo' || trade.exitReason === 'stop' || trade.exitReason === 'gestion';
    const exitIdx = barIndexAt(bars, Math.max(0, exitInside ? trade.exitTs : trade.exitTs - 1));
    const long = trade.direction === 'LONG';
    const markers: Array<{
      time: UTCTimestamp;
      position: 'aboveBar' | 'belowBar';
      color: string;
      shape: 'arrowUp' | 'arrowDown' | 'circle';
      text: string;
    }> = [];

    if (entryIdx >= 0 && bars[entryIdx]!.ts === trade.entryTs) {
      markers.push({
        time: toChartTime(bars[entryIdx]!.ts),
        position: long ? 'belowBar' : 'aboveBar',
        color: long ? '#2ecc71' : '#e74c3c',
        shape: long ? 'arrowUp' : 'arrowDown',
        text: `Entrada ${long ? 'L' : 'S'}`,
      });
    }

    if (exitIdx >= 0) {
      const sign = trade.netPnl >= 0 ? '+' : '−';
      markers.push({
        time: toChartTime(bars[exitIdx]!.ts),
        position: long ? 'aboveBar' : 'belowBar',
        color: trade.netPnl >= 0 ? '#2ecc71' : '#e74c3c',
        shape: 'circle',
        text: `Salida ${sign}$${Math.abs(trade.netPnl).toFixed(2)}`,
      });
    }

    markers.sort((a, b) => Number(a.time) - Number(b.time));
    candles.setMarkers(markers);

    candles.createPriceLine({
      price: trade.entryPrice,
      color: '#5aaaff',
      lineWidth: 1,
      lineStyle: 2,
      axisLabelVisible: true,
      title: 'Entrada',
    });
    candles.createPriceLine({
      price: trade.exitPrice,
      color: trade.netPnl >= 0 ? '#2ecc71' : '#e74c3c',
      lineWidth: 1,
      lineStyle: 2,
      axisLabelVisible: true,
      title: 'Salida',
    });

    // Niveles de la jornada, la jornada anterior, la sesion o la operacion.
    // Comparten el perfil aproximado del motor; sin volumen no se inventa POC.
    drawZoneLines(candles, zone, { range: showRange, profile: showProfile });

    if (cfg.exitMode === 'barreras' || cfg.exitMode === 'gestion_m5') {
      candles.createPriceLine({
        price: trade.stopPrice,
        color: '#e74c3c',
        lineWidth: 1,
        lineStyle: 3,
        axisLabelVisible: true,
        title: cfg.exitMode === 'gestion_m5' ? 'Stop inicial' : 'Stop',
      });
      candles.createPriceLine({
        price: trade.targetPrice,
        color: '#2ecc71',
        lineWidth: 1,
        lineStyle: 3,
        axisLabelVisible: true,
        title: 'Objetivo',
      });
    }

    const scale = chart.timeScale();
    scale.fitContent();

    const MAX_BAR_SPACING = 9;
    if (scale.options().barSpacing > MAX_BAR_SPACING) {
      scale.applyOptions({ barSpacing: MAX_BAR_SPACING });
      const visible = Math.floor((el.clientWidth || 900) / MAX_BAR_SPACING);
      const center = entryIdx >= 0 ? entryIdx : Math.floor(bars.length / 2);
      const from = Math.max(0, center - Math.floor(visible * 0.55));
      scale.setVisibleLogicalRange({ from, to: from + visible });
    }

    return () => {
      chart.remove();
    };
    // `bars` cambia junto con `requestKey`; las primitivas del trade mandan el
    // redibujado cuando se pasa a la operación anterior/siguiente.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bars, zone, showRange, showProfile, trade.id, trade.direction, trade.entryTs, trade.exitTs, trade.entryPrice, trade.exitPrice, trade.stopPrice, trade.targetPrice, trade.netPnl, cfg.emaFilter, cfg.exitMode]);

  return (
    <>
      <div className="bt-chart-info">
        <div>
          <b>Operación #{trade.id}</b> · {trade.direction === 'LONG' ? 'Long' : 'Short'} ·{' '}
          {dateTime(trade.entryTs)} → {dateTime(trade.exitTs)} · entra {num(trade.entryPrice, 2)} · sale{' '}
          {num(trade.exitPrice, 2)} · {EXIT_LABEL[trade.exitReason] ?? trade.exitReason} ·{' '}
          {formatTicks(trade.netTicks)} ticks
          {trade.ambiguous && <span className="bt-ambigua"> · ambigua</span>}
          {cfg.exitMode === 'siguiente_vela' && (
            <span className="note"> · entra en la apertura de la M5 y sale en su cierre</span>
          )}
          {cfg.exitMode === 'gestion_m5' && (
            <span className="note"> · stop inicial/objetivo fijos; stop gestionado se mueve al cerrar cada M5</span>
          )}
        </div>
        <div className={`bt-chart-pnl ${signClass(trade.netPnl)}`}>{signedUsd(trade.netPnl)}</div>
      </div>

      <div className="bt-zone-bar">
        <label title="Zona de referencia para los niveles de precio. Por defecto, Desde 1.ª vela visible calcula POC, área de valor y rango solo con velas cerradas desde la primera vela cargada en el gráfico hasta la entrada (sin velas posteriores); si no hay velas visibles previas, usa el inicio de la sesión como respaldo. Jornada, jornada anterior y sesión usan solo velas cerradas antes de la entrada. Operación resume el tramo entrada-salida.">
          zona{' '}
          <select value={zoneId} onChange={(e) => setZoneId(e.target.value as ChartZoneId)}>
            <option value="ventana">Desde 1.ª vela visible</option>
            <option value="jornada">Jornada</option>
            <option value="jornada_anterior">Jornada anterior</option>
            <option value="sesion">Sesión</option>
            <option value="operacion">Operación</option>
          </select>
        </label>
        <label className="kz-toggle">
          <input type="checkbox" checked={showRange} onChange={(e) => setShowRange(e.target.checked)} />
          máx/mín/medio
        </label>
        <label className="kz-toggle">
          <input type="checkbox" checked={showProfile} onChange={(e) => setShowProfile(e.target.checked)} />
          POC/valor
        </label>
        {current && (
          <span className="bt-zone-resumen">
            {!zone ? (
              'Sin velas para esta zona.'
            ) : (
              <>
                <b>{zone.label}</b> · máx {zone.high.toFixed(2)} · mín {zone.low.toFixed(2)} · medio{' '}
                {zone.mid.toFixed(2)} · {zone.bars} velas
                {zone.poc !== null
                  ? ` · POC ${zone.poc.toFixed(2)} · VAH ${zone.vah?.toFixed(2) ?? '—'} · VAL ${zone.val?.toFixed(2) ?? '—'} (${
                      zone.volumeBars === zone.bars
                        ? `${zone.volumeBars} velas con volumen`
                        : `${zone.volumeBars} de ${zone.bars} velas con volumen; el POC usa solo esas`
                    }; perfil aproximado)`
                  : ' · sin volumen en este tramo: POC/valor no disponible'}
              </>
            )}
          </span>
        )}
      </div>

      <div className="bt-chart-envoltura">
        <div ref={box} className="bt-chart-box" />
        {!current && !currentError && (
          <div className="bt-chart-estado">cargando velas M5 de la operación...</div>
        )}
        {currentError && (
          <div className="bt-chart-estado error">No se pudieron cargar las velas: {currentError}</div>
        )}
        {current && bars.length === 0 && (
          <div className="bt-chart-estado">No hay velas M5 en esta ventana.</div>
        )}
      </div>

      <div className="bt-chart-leyenda">
        <span>M5</span>
        <span className="bt-chart-punto entrada">Entrada</span>
        <span className="bt-chart-punto salida">Salida</span>
        {cfg.emaFilter !== 'ninguno' && (
          <>
            <span className="bt-chart-punto ema-rapida">EMA{cfg.emaFast}</span>
            <span className="bt-chart-punto ema-lenta">EMA{cfg.emaSlow}</span>
          </>
        )}
        {(cfg.exitMode === 'barreras' || cfg.exitMode === 'gestion_m5') && (
          <>
            <span className="bt-chart-punto stop">{cfg.exitMode === 'gestion_m5' ? 'Stop inicial' : 'Stop'}</span>
            <span className="bt-chart-punto objetivo">Objetivo</span>
          </>
        )}
        {bars.length > 0 && (
          <span className="bt-chart-ventana">
            {bars.length} velas · {dateTime(bars[0]!.ts)} a {dateTime(bars[bars.length - 1]!.ts)}
          </span>
        )}
      </div>
    </>
  );
}
