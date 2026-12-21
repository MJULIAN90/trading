import {
  createChart,
  ColorType,
  CrosshairMode,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import type { ChartPrefs, ChartZoneId, Replay } from '../api';
import { displayOffsetAt } from '../format';
import { drawZoneLines } from './zoneLines';

/**
 * Grafico de una operacion: velas, donde entraste, donde saliste, y el delta de
 * cada vela debajo.
 *
 * Las velas no se guardan por operacion, se recortan al vuelo de la tabla de
 * velas que ya alimenta el indicador. Lo que ves aqui es lo mismo que tenias
 * delante, no una reconstruccion aproximada.
 */

const MINUTE = 60;

const clockWithSeconds = (ms: number) =>
  new Date(ms + displayOffsetAt(ms) * 3600_000).toISOString().slice(11, 19);

/**
 * Colores de cada killzone, los mismos que usa KillZones en el grafico de
 * Quantower. Si alli cambian, aqui tambien: la gracia de pintarlas es reconocer
 * de un vistazo la misma franja que veias al operar.
 */
const SESSION_COLOR: Record<string, string> = {
  ASIA: '45, 125, 210',
  LONDON: '214, 88, 74',
  NY_AM: '64, 170, 160',
  NY_LUNCH: '196, 132, 48',
  NY_PM: '150, 96, 196',
};

const SESSION_NAME: Record<string, string> = {
  ASIA: 'Asia',
  LONDON: 'Londres',
  NY_AM: 'NY AM',
  NY_LUNCH: 'NY Lunch',
  NY_PM: 'NY PM',
};

/**
 * lightweight-charts dibuja los tiempos en UTC y no deja cambiar la zona. El
 * truco estandar es desplazar el propio timestamp: asi la hora que aparece en el
 * eje es la de mercado, igual que en el resto de la aplicacion y que en
 * Quantower mientras operabas.
 */
function toChartTime(ms: number): UTCTimestamp {
  // Por marca de tiempo y no con un desfase unico: una ventana que cruce el
  // cambio de hora quedaria con media mitad corrida respecto a la otra.
  return Math.floor((ms + displayOffsetAt(ms) * 3600_000) / 1000) as UTCTimestamp;
}

/**
 * Media movil exponencial sobre los cierres.
 *
 * Se calcula sobre las velas que se estan VIENDO, no sobre las de un minuto:
 * una EMA de 21 en un grafico de 4 horas es otra linea completamente distinta
 * de una EMA de 21 en uno de un minuto, y es la primera la que se mira cuando
 * se cambia a 4h. Las primeras `period` velas no tienen media fiable y se
 * dejan sin dibujar en vez de rellenarlas con el precio: una linea que arranca
 * pegada a la vela y se va separando parece una senal y no lo es.
 */
function ema(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period) return out;

  const k = 2 / (period + 1);
  let acc = 0;
  for (let i = 0; i < period; i++) acc += values[i]!;

  let prev = acc / period;
  out[period - 1] = prev;

  for (let i = period; i < values.length; i++) {
    prev = values[i]! * k + prev * (1 - k);
    out[i] = prev;
  }

  return out;
}

export function TradeChart({
  data,
  offsetHours,
  prefs,
}: {
  data: Replay;
  offsetHours: number;
  prefs: ChartPrefs;
}) {
  const [showSessions, setShowSessions] = useState(prefs.showSessions);
  const [zoneId, setZoneId] = useState<ChartZoneId>('ventana');
  const [showRange, setShowRange] = useState(true);
  const [showProfile, setShowProfile] = useState(true);
  const zone = data.zones?.[zoneId] ?? null;
  const box = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  /**
   * REPRODUCCION.
   *
   * `cut` es cuantas velas se estan enseñando. En null se enseñan TODAS, que
   * es el estado de siempre: mientras no toques los mandos, el grafico se
   * comporta exactamente igual que antes.
   *
   * La idea de taparlo hasta llegar no es un adorno. Un replay que te enseña
   * la linea de salida desde el primer fotograma no sirve para practicar:
   * sabes como acaba, asi que no puedes preguntarte honestamente que habrias
   * hecho en la vela 34. Con la salida oculta, parar a mitad es una pregunta
   * de verdad.
   */
  const [cut, setCut] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(4);

  /**
   * Las series y sus datos completos, guardados al construir el grafico.
   *
   * Hacen falta porque recortar NO puede pasar por reconstruir el grafico: a
   * cuatro velas por segundo eso seria crear y destruir el canvas entero
   * cuatro veces por segundo, con su parpadeo y perdiendo el zoom en cada
   * paso. Con las referencias, recortar es un `setData` y nada mas.
   */
  const play = useRef<{
    candles: ISeriesApi<'Candlestick'>;
    candleData: Array<{ time: UTCTimestamp; open: number; high: number; low: number; close: number }>;
    lines: Array<{ series: ISeriesApi<'Line'>; points: Array<{ time: UTCTimestamp; value: number; i: number }> }>;
    delta: ISeriesApi<'Histogram'>;
    deltaData: Array<{ time: UTCTimestamp; value: number; color: string }>;
    markers: Array<{ time: UTCTimestamp; position: 'belowBar' | 'aboveBar'; color: string; shape: 'arrowUp' | 'arrowDown'; text: string }>;
    exitPrice: number;
    exitColor: string;
    exitBar: number;
    exitLine: IPriceLine | null;
  } | null>(null);

  useEffect(() => {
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
        // Aire arriba y abajo. Sin margenes las velas tocan los bordes y el
        // grafico se lee apretado aunque el numero de velas sea el correcto.
        // El margen inferior vale EXACTAMENTE lo que ocupa el delta, asi que
        // encajan sin hueco. Antes eran 0,34 contra 0,18 de banda y ese 16% de
        // diferencia era espacio muerto en mitad del grafico.
        scaleMargins: { top: prefs.marginTop, bottom: prefs.deltaShare },
      },
      timeScale: {
        borderColor: 'rgba(255,255,255,0.1)',
        timeVisible: true,
        secondsVisible: false,
        // Hueco despues de la ultima vela, para que no quede pegada al eje.
        rightOffset: prefs.rightOffset,
      },
      // Sin alto fijo: autoSize observa el contenedor, asi que el alto lo manda
      // el CSS y ademas se reajusta solo al cambiar el tamano de la ventana.
      autoSize: true,
    });

    chartRef.current = chart;

    const candles = chart.addCandlestickSeries({
      upColor: '#2ecc71',
      downColor: '#e74c3c',
      borderUpColor: '#2ecc71',
      borderDownColor: '#e74c3c',
      wickUpColor: '#2ecc71',
      wickDownColor: '#e74c3c',
    });

    // El delta va como serie superpuesta en el 25% inferior, no en un panel
    // aparte: asi cada barra de delta queda alineada en vertical con su vela y
    // se puede leer la relacion de un vistazo.
    const delta = chart.addHistogramSeries({
      priceScaleId: 'delta',
      priceFormat: { type: 'volume' },
    });

    chart
      .priceScale('delta')
      .applyOptions({ scaleMargins: { top: 1 - prefs.deltaShare, bottom: 0 } });

    // Las EMAs van en la MISMA escala que las velas, sin marcador en el eje:
    // cuatro etiquetas de precio mas a la derecha tapan la de entrada y la de
    // salida, que son las dos que de verdad se consultan.
    const closes = data.bars.map((b) => b.c);
    const lineas: Array<{ series: ISeriesApi<'Line'>; points: Array<{ time: UTCTimestamp; value: number; i: number }> }> = [];

    for (const e of prefs.emas) {
      if (!e.on) continue;

      const values = ema(closes, e.period);
      if (values.every((v) => v === null)) continue;

      const line = chart.addLineSeries({
        color: e.color,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
        // Sin `title`: lightweight-charts pinta el titulo como etiqueta en el
        // eje de precios, y cuatro etiquetas mas tapan las de entrada y salida,
        // que son las dos que de verdad se consultan. Que EMA es cada una se
        // dice en la leyenda de abajo, con su color.
      });

      // Se guarda el indice de la vela con cada punto: la serie de la EMA no
      // tiene los nulos del principio, asi que al recortar no vale cortar por
      // posicion, hay que filtrar por la vela a la que pertenece cada punto.
      const points = data.bars
        .map((b, i) => ({ time: toChartTime(b.ts), value: values[i], i }))
        .filter((p): p is { time: UTCTimestamp; value: number; i: number } => p.value !== null);

      line.setData(points);
      lineas.push({ series: line, points });
    }

    const candleData = data.bars.map((b) => ({
      time: toChartTime(b.ts),
      open: b.o,
      high: b.h,
      low: b.l,
      close: b.c,
    }));

    const deltaData = data.bars.map((b) => ({
      time: toChartTime(b.ts),
      value: b.delta ?? 0,
      color: (b.delta ?? 0) >= 0 ? 'rgba(46,204,113,0.55)' : 'rgba(231,76,60,0.55)',
    }));

    candles.setData(candleData);
    delta.setData(deltaData);

    // Cada ejecucion en SU vela. Si hubo entradas parciales se ven todas, que es
    // justo donde se suele ver si promediaste a la baja sin querer.
    //
    // La marca se ancla al INICIO de la vela que contiene la ejecucion, no al
    // instante exacto. Antes se pasaba f.ts tal cual, y una ejecucion a las
    // 11:05:42 no coincide con ninguna vela -empiezan en :00-, asi que la
    // libreria la colocaba donde podia: en 1m fallaba una vela, y en 15m o 4h
    // la marca podia salir en un sitio que no tenia nada que ver.
    const barFor = (ms: number): number | null => {
      let lo = 0;
      let hi = data.bars.length - 1;
      let found = -1;

      // Ultima vela cuyo inicio es <= ms. Busqueda binaria porque esto corre
      // por cada ejecucion y las ventanas largas traen cientos de velas.
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const bar = data.bars[mid];
        if (bar && bar.ts <= ms) {
          found = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }

      const bar = found >= 0 ? data.bars[found] : undefined;
      return bar ? bar.ts : null;
    };

    // Varias ejecuciones del mismo lado dentro de la misma vela se juntan en una
    // marca con la cantidad sumada. En 4h es lo normal, y dos marcas en el mismo
    // sitio se tapan la una a la otra.
    const grouped = new Map<string, { ts: number; buy: boolean; qty: number }>();

    for (const f of data.fills) {
      const ts = barFor(f.ts);
      if (ts == null) continue;

      const buy = f.side === 0;
      const key = `${ts}:${buy ? 'C' : 'V'}`;
      const prev = grouped.get(key);

      if (prev) prev.qty += f.quantity;
      else grouped.set(key, { ts, buy, qty: f.quantity });
    }

    // La libreria exige las marcas ordenadas por tiempo ascendente.
    const markers = [...grouped.values()]
      .sort((a, b) => a.ts - b.ts)
      .map((g) => ({
        time: toChartTime(g.ts),
        position: (g.buy ? 'belowBar' : 'aboveBar') as 'belowBar' | 'aboveBar',
        color: g.buy ? '#2ecc71' : '#e74c3c',
        shape: (g.buy ? 'arrowUp' : 'arrowDown') as 'arrowUp' | 'arrowDown',
        text: `${g.buy ? 'C' : 'V'} ${g.qty}`,
      }));


    const op = data.operation;

    candles.createPriceLine({
      price: op.entry_price,
      color: '#5aaaff',
      lineWidth: 1,
      lineStyle: 2,
      axisLabelVisible: true,
      title: 'entrada',
    });

    // Niveles de analisis (jornada, sesion o la propia operacion). Se dibujan
    // con el mismo perfil aproximado del backtest; si no hay volumen, la
    // leyenda lo dice y solo aparecen maximo/minimo/medio.
    drawZoneLines(candles, zone, { range: showRange, profile: showProfile });

    // La linea de salida NO se crea aqui. La pone y la quita el efecto del
    // recorte, que es el unico que sabe si la reproduccion ha llegado ya a
    // ese momento. Con `cut` en null la pone de inmediato, asi que sin tocar
    // los mandos se ve igual que siempre.
    const exitBar = (() => {
      const i = data.bars.findIndex((b) => b.ts >= op.closed_at);
      return i < 0 ? data.bars.length - 1 : i;
    })();

    play.current = {
      candles,
      candleData,
      lines: lineas,
      delta,
      deltaData,
      markers,
      exitPrice: op.exit_price,
      exitColor: op.netPnl >= 0 ? '#2ecc71' : '#e74c3c',
      exitBar,
      exitLine: null,
    };

    // Las flechas C/V y la linea de salida son la operacion, no niveles de
    // analisis: tienen que seguir ahi al apagar max/min o POC, o al cambiar de
    // zona. Este efecto reconstruye el grafico entero en esos cambios, asi que
    // se pintan aqui y no solo en el efecto de recorte (que no vuelve a correr
    // si `cut` y `data` no cambian). Si hay una reproduccion a medias, se
    // respeta el mismo corte que aplica el efecto de recorte.
    const nInicial = Math.min(cut ?? data.bars.length, data.bars.length);
    if (nInicial >= 1) {
      const hastaInicial = candleData[nInicial - 1]!.time;
      candles.setMarkers(markers.filter((m) => m.time <= hastaInicial));
      if (nInicial > exitBar) {
        play.current.exitLine = candles.createPriceLine({
          price: op.exit_price,
          color: op.netPnl >= 0 ? '#2ecc71' : '#e74c3c',
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: 'salida',
        });
      }
    }

    // Las killzones van como una capa de fondo dibujada a mano sobre el canvas
    // del grafico. lightweight-charts no tiene rectangulos por tiempo, y la
    // alternativa (una serie de area por sesion) obligaria a inventar valores de
    // precio que luego ensucian la escala.
    const overlay = document.createElement('div');
    overlay.className = 'kz-overlay';
    el.appendChild(overlay);

    /**
     * Los bordes se anclan a velas REALES, no al instante exacto en que empieza
     * o acaba la killzone.
     *
     * timeToCoordinate solo sabe convertir tiempos que existen en la serie:
     * para cualquier otro devuelve null. El final de la caja se recorta al
     * final de la ventana, que es la hora de cierre de la operacion mas unos
     * minutos, y eso cae en un segundo cualquiera (14:33:42) donde no hay vela.
     * Resultado: x2 era null y NO SE DIBUJABA NINGUNA CAJA. Buscando la primera
     * y la ultima vela dentro del tramo siempre se pregunta por un tiempo que
     * el grafico conoce.
     */
    const times = data.bars.map((b) => b.ts);

    const firstAtOrAfter = (ms: number) => {
      let lo = 0;
      let hi = times.length - 1;
      let found = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (times[mid]! >= ms) { found = mid; hi = mid - 1; } else lo = mid + 1;
      }
      return found;
    };

    const lastAtOrBefore = (ms: number) => {
      let lo = 0;
      let hi = times.length - 1;
      let found = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (times[mid]! <= ms) { found = mid; lo = mid + 1; } else hi = mid - 1;
      }
      return found;
    };

    const hhmm = (ms: number) =>
      new Date(ms + displayOffsetAt(ms) * 3600_000).toISOString().slice(11, 16);

    const drawSessions = () => {
      overlay.innerHTML = '';
      if (!showSessions) return;

      const ts = chart.timeScale();
      // Media vela a cada lado, para que la caja empiece en el BORDE de la
      // vela y no en su centro: si no, la primera vela de la sesion queda
      // partida por la mitad.
      const half = ts.options().barSpacing / 2;

      for (const s of data.sessions) {
        const color = SESSION_COLOR[s.name];
        if (!color) continue;

        const i1 = firstAtOrAfter(s.from);
        const i2 = lastAtOrBefore(s.to);
        if (i1 < 0 || i2 < 0 || i2 < i1) continue;

        const x1 = ts.timeToCoordinate(toChartTime(times[i1]!));
        const x2 = ts.timeToCoordinate(toChartTime(times[i2]!));
        if (x1 === null || x2 === null) continue;

        const left = Math.min(x1, x2) - half;
        const width = Math.max(2, Math.abs(x2 - x1) + half * 2);

        // Si la killzone sigue mas alla del borde del grafico, ese lado se
        // dibuja sin raya: asi se distingue de un vistazo "aqui acaba la
        // sesion" de "aqui se acaba lo que estas viendo".
        const openLeft = s.fullFrom < times[0]!;
        const openRight = s.fullTo > times[times.length - 1]!;

        const box = document.createElement('div');
        box.className = 'kz-box';
        box.style.left = `${left}px`;
        box.style.width = `${width}px`;
        box.style.background = `rgba(${color}, 0.09)`;
        if (!openLeft) box.style.borderLeft = `1px solid rgba(${color}, 0.5)`;
        if (!openRight) box.style.borderRight = `1px solid rgba(${color}, 0.5)`;
        box.title = `${SESSION_NAME[s.name] ?? s.name} · ${hhmm(s.fullFrom)} a ${hhmm(s.fullTo)} hora de mercado`;

        const label = document.createElement('span');
        label.textContent =
          (SESSION_NAME[s.name] ?? s.name) + (openLeft || openRight ? ' ›' : '');
        label.style.color = `rgba(${color}, 0.95)`;
        box.appendChild(label);

        overlay.appendChild(box);
      }
    };

    const scale = chart.timeScale();
    scale.fitContent();

    // fitContent estira las velas hasta llenar el ancho: con 69 velas en una
    // pantalla ancha salen de 24 px y el grafico se ve abarrotado, que es
    // justo la sensacion de "muy lleno". Limitando la separacion, la vela
    // mantiene un grosor normal y lo que sobra queda como espacio libre.
    //
    // Si las velas ya salian mas finas que el limite no se toca nada: eso pasa
    // al pedir ventanas largas, y ahi estirarlas seria ir en contra.
    const MAX_BAR_SPACING = 9;

    if (scale.options().barSpacing > MAX_BAR_SPACING) {
      scale.applyOptions({ barSpacing: MAX_BAR_SPACING });

      // Al estrechar las velas el grafico se queda anclado al final. Se
      // recentra en la entrada, que es lo que se viene a mirar.
      const entryIndex = data.bars.findIndex((b) => b.ts >= Number(op.opened_at));
      if (entryIndex >= 0) {
        const visible = Math.floor((el.clientWidth || 900) / MAX_BAR_SPACING);
        const from = Math.max(0, entryIndex - Math.floor(visible * prefs.entryShare));
        scale.setVisibleLogicalRange({ from, to: from + visible });
      }
    }

    // TOPE DURO DEL MARGEN DERECHO.
    //
    // Va aqui fuera y no dentro del bloque de arriba a proposito: ese bloque
    // solo se ejecuta cuando las velas salen demasiado anchas. En ventanas
    // largas no entra, y entonces el hueco lo decidia fitContent sin que ningun
    // ajuste pudiera tocarlo.
    //
    // Esto es lo que de verdad controla la zona vacia entre la ultima vela y el
    // eje de precio: el rango visible no puede terminar mas alla de la ultima
    // vela mas el margen pedido.
    const capRight = () => {
      const r = scale.getVisibleLogicalRange();
      if (!r) return;

      const maxTo = data.bars.length - 1 + prefs.rightOffset;
      if (r.to <= maxTo) return;

      const span = r.to - r.from;
      scale.setVisibleLogicalRange({ from: Math.max(0, maxTo - span), to: maxTo });
    };

    capRight();

    drawSessions();

    // Al desplazar o hacer zoom, las cajas tienen que seguir a las velas.
    const onRange = () => drawSessions();
    scale.subscribeVisibleLogicalRangeChange(onRange);

    return () => {
      scale.unsubscribeVisibleLogicalRangeChange(onRange);
      overlay.remove();
      chart.remove();
      chartRef.current = null;
      play.current = null;
    };
    // `prefs` entra por contenido y no por identidad: el grafico entero se
    // reconstruye en cada cambio de esta lista, y con la identidad del objeto se
    // redibujaba en cada refresco, perdiendo el zoom y el desplazamiento.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    data,
    offsetHours,
    showSessions,
    zone,
    showRange,
    showProfile,
    JSON.stringify(prefs.emas),
    // Sin estos, cambiar un margen en ajustes no se veria hasta recargar: el
    // grafico se construye una vez dentro de este efecto.
    prefs.marginTop,
    prefs.deltaShare,
    prefs.rightOffset,
    prefs.entryShare,
  ]);

  /**
   * El recorte. Es el unico sitio que decide que se ve.
   *
   * Corre DESPUES del efecto que construye el grafico, asi que si este se
   * reconstruye -al cambiar un ajuste, por ejemplo- esto se vuelve a aplicar
   * encima y el recorte no se pierde.
   */
  useEffect(() => {
    const p = play.current;
    if (!p) return;

    // Se recorta contra el tamaño ACTUAL: al cambiar de temporalidad las velas
    // pasan de 478 a 30 y `cut` se queda con el numero viejo. Sin esto,
    // candleData[n-1] seria undefined y el grafico entero se cae.
    const n = Math.min(cut ?? data.bars.length, data.bars.length);
    if (n < 1) return;

    p.candles.setData(p.candleData.slice(0, n));
    p.delta.setData(p.deltaData.slice(0, n));
    for (const l of p.lines) l.series.setData(l.points.filter((x) => x.i < n));

    // Las flechas de ejecucion aparecen cuando les toca. Las de cierre caen en
    // la vela del cierre, asi que se tapan solas mientras no se llegue.
    const hasta = p.candleData[n - 1]!.time;
    p.candles.setMarkers(p.markers.filter((m) => m.time <= hasta));

    // La linea de salida: puesta solo si la reproduccion ya paso por ahi.
    const verSalida = n > p.exitBar;
    if (verSalida && !p.exitLine) {
      p.exitLine = p.candles.createPriceLine({
        price: p.exitPrice,
        color: p.exitColor,
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: 'salida',
      });
    } else if (!verSalida && p.exitLine) {
      p.candles.removePriceLine(p.exitLine);
      p.exitLine = null;
    }
  }, [cut, data]);

  /** El reloj. Se para solo al llegar al final. */
  useEffect(() => {
    if (!playing) return;

    const id = setInterval(() => {
      setCut((c) => {
        const n = (c ?? 0) + 1;
        if (n >= data.bars.length) {
          setPlaying(false);
          return data.bars.length;
        }
        return n;
      });
    }, 1000 / speed);

    return () => clearInterval(id);
  }, [playing, speed, data.bars.length]);

  if (data.bars.length === 0) {
    return (
      <div className="empty">
        No hay velas capturadas para esta operacion. Pasa cuando operaste con
        &quot;Guardar contexto para el diario&quot; apagado en j_Flujo, o en un simbolo que no estabas
        graficando.
      </div>
    );
  }

  // Hay velas en la ventana, pero NINGUNA donde esta la operacion.
  //
  // Esto es peor que no tener nada, y por eso el aviso es grande y va encima
  // del grafico: lo que se dibuja es mercado de otro momento con el marcador
  // de entrada pegado a un borde, y parece que funciona.
  //
  // Se nota al mirar en 4h lo que en 1m sale vacio: la ventana de 4h son 30
  // dias y alcanza velas de hace semanas, la de 1m son 3 horas y cae entera
  // en el hueco.
  const sinVelasEnLaEntrada = data.coverage.aroundEntry === 0;

  return (
    <>
      {sinVelasEnLaEntrada && (
        <div className="aviso-fuerte">
          <b>Estas velas NO son de esta operacion.</b> No hay ninguna vela capturada en los{' '}
          {data.coverage.entryWindowMin} minutos alrededor de la entrada: lo que se dibuja es
          mercado de otro momento de la ventana, con el marcador de entrada pegado a un borde.
          <br />
          En temporalidades cortas la ventana es mas estrecha y sale vacia; en 4h abarca 30 dias y
          alcanza velas lejanas, por eso ahi parece que hay datos. Si estas velas vinieron de otro
          equipo, llegan hasta el minuto en que se exportaron.
        </div>
      )}
      {/* Mandos de reproduccion. Encima del grafico y no debajo: si estan
          abajo, al pararla a mitad hay que bajar la vista justo cuando lo que
          quieres es seguir mirando las velas. */}
      {(() => {
        const total = data.bars.length;
        const n = cut ?? total;
        const bar = data.bars[Math.max(0, n - 1)];
        const op = data.operation;

        // Recorrido desde tu entrada hasta la vela en curso, en PUNTOS. No en
        // ticks: el tamaño del tick depende del instrumento y aqui no hace
        // falta pedirlo para decir lo unico que importa, que es si vas arriba
        // o abajo y cuanto.
        const avance = bar
          ? (bar.c - op.entry_price) * (op.direction === 'LONG' ? 1 : -1)
          : 0;

        const reproduciendo = cut !== null;

        // De donde arranca si le das a play sin tocar nada: TU VELA DE ENTRADA.
        // Empezar en la vela 1 deja el grafico practicamente negro -una vela
        // sola en una caja de 600px- y parece que esta roto. Arrancando en la
        // entrada ves todo el contexto que tenias delante al entrar, que
        // ademas es el momento desde el que tiene sentido mirar.
        const entrada = data.bars.findIndex((b) => b.ts >= op.opened_at);
        const arranque = entrada > 0 ? entrada + 1 : Math.min(total, 30);

        return (
          <div className="replay-bar">
            <button
              className="replay-btn"
              title="Volver a tu entrada"
              onClick={() => { setPlaying(false); setCut(arranque); }}
            >
              ⏮
            </button>

            <button
              className="replay-btn play"
              title={playing ? 'Pausa' : 'Reproducir'}
              onClick={() => {
                // Al darle a play estando al final, vuelve a empezar: si no,
                // el boton no hace nada y parece roto.
                if (!playing && (cut === null || cut >= total)) setCut(arranque);
                setPlaying(!playing);
              }}
            >
              {playing ? '⏸' : '▶'}
            </button>

            <button
              className="replay-btn"
              title="Parar y enseñarlo todo"
              onClick={() => { setPlaying(false); setCut(null); }}
              disabled={!reproduciendo}
            >
              ⏹
            </button>

            <label className="replay-vel">
              <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
                {[1, 2, 4, 8, 16].map((v) => (
                  <option key={v} value={v}>{v} velas/s</option>
                ))}
              </select>
            </label>

            {/* La barra es tambien el mando para elegir por donde empezar:
                arrastrala donde quieras y dale a play desde ahi. */}
            <input
              className="replay-barra"
              type="range"
              min={1}
              max={total}
              value={n}
              onChange={(e) => { setPlaying(false); setCut(Number(e.target.value)); }}
            />

            <span className="replay-pos">
              {n} / {total}
            </span>

            {reproduciendo && bar && (
              <span className={`replay-avance ${avance > 0 ? 'pos' : avance < 0 ? 'neg' : ''}`}>
                {avance > 0 ? '+' : ''}{avance.toFixed(2)} pts
              </span>
            )}

            {reproduciendo && n <= (play.current?.exitBar ?? 0) && (
              <span className="replay-tapado" title="La salida y el resultado no se enseñan hasta que la reproduccion llegue">
                final tapado
              </span>
            )}
          </div>
        );
      })()}

      <div ref={box} className="chart-box" />
      <div className="op-meta">
        <label className="kz-toggle">
          <input type="checkbox" checked={showSessions} onChange={(e) => setShowSessions(e.target.checked)} />
          killzones
        </label>
        {' · '}
        <label
          title="Zona de referencia para los niveles de precio. Por defecto, Desde 1.ª vela visible calcula POC, área de valor y rango solo con velas cerradas desde la primera vela cargada en el gráfico hasta la entrada (sin velas posteriores); si no hay velas visibles previas, usa el inicio de la sesión como respaldo. Jornada, jornada anterior y sesión también usan solo velas cerradas antes de la entrada. Operación resume el tramo entrada-salida."
        >
          zona{' '}
          <select value={zoneId} onChange={(e) => setZoneId(e.target.value as ChartZoneId)}>
            <option value="ventana">Desde 1.ª vela visible</option>
            <option value="jornada">Jornada</option>
            <option value="jornada_anterior">Jornada anterior</option>
            <option value="sesion">Sesión</option>
            <option value="operacion">Operación</option>
          </select>
        </label>
        {' · '}
        <label className="kz-toggle">
          <input type="checkbox" checked={showRange} onChange={(e) => setShowRange(e.target.checked)} />
          máx/mín/medio
        </label>
        <label className="kz-toggle">
          <input type="checkbox" checked={showProfile} onChange={(e) => setShowProfile(e.target.checked)} />
          POC/valor
        </label>
        {' · '}
        {data.bars.length} velas de {data.timeframe >= 60 ? `${data.timeframe / 60}h` : `${data.timeframe}m`} ·{' '}
        {data.symbol}
        {prefs.emas.some((e) => e.on) && (
          <>
            {' · '}
            {prefs.emas
              .filter((e) => e.on)
              .map((e) => {
                // Una EMA de 200 sobre 113 velas no se puede calcular. Se dice
                // en vez de dejar la linea sin aparecer y que parezca un fallo.
                const faltan = data.bars.length < e.period;
                return (
                  <span key={e.period} className={`ema-tag${faltan ? ' off' : ''}`}>
                    <i style={{ background: e.color }} />
                    {e.period}
                    {faltan && ' (faltan velas)'}
                  </span>
                );
              })}
          </>
        )}
        {/* El umbral es bajo a proposito. La ventana se mide en tiempo de reloj
            y el mercado para una hora al dia y los fines de semana, asi que
            tener la mitad de las velas "esperadas" es lo normal en una ventana
            larga. Solo por debajo de un tercio hay de verdad un hueco. */}
        {data.coverage.found < data.coverage.expected * 0.33 && (
          <> · <span style={{ color: '#f1c40f' }}>faltan velas en la captura de ese tramo</span></>
        )}
      </div>
      <div className="op-ejecuciones">
        <b>Ejecuciones reales:</b>{' '}
        {data.fills.slice(0, 10).map((f, i) => (
          <span key={`${f.ts}:${f.side}:${i}`}>
            {i > 0 ? ' · ' : ''}
            {f.side === 0 ? 'C' : 'V'} {f.quantity} @ {f.price.toFixed(2)} ({clockWithSeconds(f.ts)})
          </span>
        ))}
        {data.fills.length > 10 ? ` · +${data.fills.length - 10} más` : ''}
        <span className="note">
          {' '}
          — cada marca C/V se coloca en la vela que contiene la hora del fill; el precio es el de la ejecución real, no
          se fuerza a la apertura ni al cierre de la vela.
        </span>
      </div>
      <div className="zone-resumen">
        {!zone ? (
          <span className="note">Sin velas capturadas para la zona elegida.</span>
        ) : (
          <>
            <b>{zone.label}</b> · máx {zone.high.toFixed(2)} · mín {zone.low.toFixed(2)} · medio{' '}
            {zone.mid.toFixed(2)} · {zone.bars} velas
            {zone.poc !== null ? (
              <>
                {' '}· POC {zone.poc.toFixed(2)} · VAH {zone.vah?.toFixed(2) ?? '—'} · VAL{' '}
                {zone.val?.toFixed(2) ?? '—'} (
                {zone.volumeBars === zone.bars
                  ? `${zone.volumeBars} velas con volumen`
                  : `${zone.volumeBars} de ${zone.bars} velas con volumen; el POC usa solo esas`}
                ; perfil aproximado, no nativo por precio)
              </>
            ) : (
              <> · sin volumen en las velas de este tramo: POC/área de valor no disponible</>
            )}
          </>
        )}
      </div>
    </>
  );
}

/** Serie tipada solo para que TypeScript no se queje del ref sin usar. */
export type _Unused = ISeriesApi<'Candlestick'>;
