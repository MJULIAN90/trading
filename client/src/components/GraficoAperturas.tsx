import { createChart, ColorType, CrosshairMode, type IChartApi, type UTCTimestamp } from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { api, VELAS_APERTURAS, type GraficoAperturas as Datos, type NombreSesion } from '../api';
import { displayOffsetAt } from '../format';

/**
 * Tres jornadas de contexto: la anterior, la elegida y la siguiente.
 *
 * La tabla de arriba dice CUANTO se movio cada sesion. Esto contesta la otra
 * mitad: DE DONDE VENIA. Una sesion de 1.800 ticks significa una cosa detras
 * de dos dias planos y otra muy distinta detras de dos igual de anchos, y esa
 * diferencia no cabe en una cifra.
 *
 * Sin una sola marca de operativa: ni entradas, ni salidas, ni resultado. Es un
 * grafico de mercado.
 */

/**
 * Los mismos colores que KillZones en Quantower y que el replay del diario.
 *
 * Tres pantallas distintas pintando la misma franja de otro color obligarian a
 * reaprender el codigo en cada una. Si cambian alli, cambian aqui.
 */
const COLOR_SESION: Record<string, string> = {
  ASIA: '45, 125, 210',
  LONDON: '214, 88, 74',
  NY_AM: '64, 170, 160',
  NY_LUNCH: '196, 132, 48',
  NY_PM: '150, 96, 196',
};

const NOMBRE_SESION: Record<string, string> = {
  ASIA: 'ASIA',
  LONDON: 'LONDON',
  NY_AM: 'NY AM',
  NY_LUNCH: 'NY LUNCH',
  NY_PM: 'NY PM',
};

/** "15m", "1h", "4h": como se nombran las temporalidades en cualquier plataforma. */
function etiquetaVela(min: number): string {
  return min < 60 ? `${min}m` : `${min / 60}h`;
}

export default function GraficoAperturas({
  dia,
  velaMin,
  onVela,
  sesiones,
}: {
  dia: string;
  velaMin: number;
  onVela: (min: number) => void;
  /** Las que se pintan. Las ocultas no dejan de contar, solo no se dibujan. */
  sesiones: NombreSesion[];
}) {
  const caja = useRef<HTMLDivElement | null>(null);
  const capa = useRef<HTMLDivElement | null>(null);
  const [datos, setDatos] = useState<Datos | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verSesiones, setVerSesiones] = useState(true);

  useEffect(() => {
    let vivo = true;
    setDatos(null);
    setError(null);

    api.graficoAperturas(dia, velaMin)
      .then((d) => { if (vivo) setDatos(d); })
      .catch(() => { if (vivo) setError('no hay velas de esa jornada'); });

    return () => { vivo = false; };
  }, [dia, velaMin]);

  useEffect(() => {
    if (!datos || !caja.current || datos.velas.length === 0) return;

    const chart: IChartApi = createChart(caja.current, {
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: '#8891a6', fontSize: 10 },
      grid: {
        vertLines: { color: 'rgba(255,255,255,0.04)' },
        horzLines: { color: 'rgba(255,255,255,0.04)' },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: 'rgba(255,255,255,0.1)' },
      timeScale: { borderColor: 'rgba(255,255,255,0.1)', timeVisible: true, secondsVisible: false },
      autoSize: true,
    });

    const velas = chart.addCandlestickSeries({
      upColor: '#2ecc71',
      downColor: '#e74c3c',
      borderUpColor: '#2ecc71',
      borderDownColor: '#e74c3c',
      wickUpColor: '#2ecc71',
      wickDownColor: '#e74c3c',
    });

    // El eje va en hora de mercado, igual que el resto del diario: una vela de
    // las 09:30 tiene que caer donde uno espera verla, no donde la ponga el
    // reloj del portatil.
    const aHora = (ms: number) => Math.floor((ms + displayOffsetAt(ms) * 3600_000) / 1000) as UTCTimestamp;

    velas.setData(
      datos.velas.map((v) => ({
        time: aHora(v.ts),
        open: v.o,
        high: v.h,
        low: v.l,
        close: v.c,
        // Las velas a las que les falta parte de la media hora van apagadas y
        // sin borde: su maximo y su minimo salen cortos, y pintarlas igual que
        // las demas seria dar por bueno un rango que no se midio entero.
        ...(v.completa
          ? {}
          : {
              color: 'rgba(136,145,166,0.45)',
              borderColor: 'rgba(136,145,166,0.45)',
              wickColor: 'rgba(136,145,166,0.45)',
            }),
      })),
    );

    const tiempos = datos.velas.map((v) => v.ts);
    const primeraDesde = (ms: number) => tiempos.findIndex((t) => t >= ms);
    const ultimaHasta = (ms: number) => {
      for (let i = tiempos.length - 1; i >= 0; i--) if ((tiempos[i] as number) <= ms) return i;
      return -1;
    };

    const pintarSesiones = () => {
      const overlay = capa.current;
      if (!overlay) return;
      overlay.innerHTML = '';
      if (!verSesiones) return;

      const eje = chart.timeScale();
      // Media vela a cada lado para que la caja empiece en el BORDE de la vela
      // y no en su centro. Es el mismo detalle que el borde derecho de las
      // cajas del indicador: `timeToCoordinate` da la posicion, no el canto.
      const media = eje.options().barSpacing / 2;

      for (const f of datos.franjas) {
        const color = COLOR_SESION[f.nombre];
        if (!color) continue;
        if (!sesiones.includes(f.nombre)) continue;

        const i1 = primeraDesde(f.desde);
        const i2 = ultimaHasta(f.hasta);
        if (i1 < 0 || i2 < 0 || i2 < i1) continue;

        const x1 = eje.timeToCoordinate(aHora(tiempos[i1] as number));
        const x2 = eje.timeToCoordinate(aHora(tiempos[i2] as number));
        if (x1 === null || x2 === null) continue;

        const izq = Math.min(x1, x2) - media;
        const ancho = Math.max(2, Math.abs(x2 - x1) + media * 2);

        const d = document.createElement('div');
        d.className = 'kz-box';
        d.style.left = `${izq}px`;
        d.style.width = `${ancho}px`;
        d.style.background = `rgba(${color}, 0.10)`;
        d.style.borderLeft = `1px solid rgba(${color}, 0.45)`;
        d.style.borderRight = `1px solid rgba(${color}, 0.45)`;

        const t = document.createElement('span');
        t.textContent = NOMBRE_SESION[f.nombre] ?? f.nombre;
        t.style.color = `rgba(${color}, 0.9)`;
        d.appendChild(t);

        overlay.appendChild(d);

        // El nombre solo si CABE en su caja.
        //
        // Las sesiones cortas pegadas -- NY AM y NY LUNCH -- son dos cajas
        // estrechas una al lado de la otra, y sus nombres se salen y se montan
        // uno encima del otro: se lee "NY AMNY LUNCH", que no es ninguna de las
        // dos. Mejor sin nombre: el color ya dice cual es, y el nombre completo
        // sigue en el title al pasar el raton.
        //
        // Se mide despues de meterlo en el DOM porque el ancho del texto
        // depende de la fuente real del navegador, y calcularlo a ojo con
        // caracteres por pixel falla justo en las que importan.
        if (t.offsetWidth > ancho - 8) t.remove();
        d.title = NOMBRE_SESION[f.nombre] ?? f.nombre;
      }
    };

    pintarSesiones();
    chart.timeScale().fitContent();
    chart.timeScale().subscribeVisibleLogicalRangeChange(pintarSesiones);

    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(pintarSesiones);
      chart.remove();
      if (capa.current) capa.current.innerHTML = '';
    };
  }, [datos, verSesiones, sesiones]);

  if (error) return <div className="note" style={{ marginTop: 12 }}>{error}</div>;
  if (!datos) return <div className="note" style={{ marginTop: 12 }}>cargando el grafico...</div>;

  if (datos.velas.length === 0)
    return <div className="note" style={{ marginTop: 12 }}>esa jornada no tiene velas guardadas</div>;

  return (
    <div style={{ marginTop: 16 }}>
      <div className="filters" style={{ marginBottom: 6 }}>
        <label className="kz-toggle">
          <input type="checkbox" checked={verSesiones} onChange={(e) => setVerSesiones(e.target.checked)} />
          <span>ver las killzones</span>
        </label>
        {VELAS_APERTURAS.map((m) => (
          <button
            key={m}
            className={m === datos.velaMin ? 'on' : ''}
            onClick={() => onVela(m)}
            title={
              m === 15
                ? 'A quince minutos una de cada cuatro velas sale con el rango incompleto: la base mezcla temporalidades y no siempre hay con que llenarla.'
                : `Velas de ${etiquetaVela(m)}`
            }
          >
            {etiquetaVela(m)}
          </button>
        ))}

        <span className="note">
          {datos.dias.join(' · ')} · {datos.simbolo}
          {datos.parciales > 0 && (
            <>
              {' · '}
              <span style={{ color: 'var(--warn)' }}>
                {datos.parciales} a medias
                {/* El porcentaje y no solo el numero: "23 a medias" no dice
                    nada sin saber sobre cuantas. A 15 min es uno de cada
                    cuatro y conviene verlo antes de leer los rangos. */}
                {datos.velas.length > 0 && ` (${Math.round((datos.parciales / datos.velas.length) * 100)}%)`}
              </span>
            </>
          )}
        </span>
      </div>

      {/*
        El alto se da en proporcion a la PANTALLA, no en pixeles fijos.

        Trescientos pixeles fijos daban una tira aplastada: tres jornadas de
        velas de media hora son casi ciento cincuenta velas, y con ese alto el
        recorrido de un dia entero queda en un par de centimetros. Pero un
        numero mayor fijo tampoco sirve: lo que en un monitor grande se ve bien
        en un portatil tapa la tabla de arriba y obliga a bajar con la rueda
        para ver las dos cosas que hay que comparar.

        `clamp` lo resuelve solo: el 62% de la altura de la ventana, con un
        suelo para que nunca quede aplastado y un techo para que en una pantalla
        muy alta no se coma la pagina entera.
      */}
      <div style={{ position: 'relative', height: 'clamp(380px, 62vh, 820px)' }}>
        <div ref={caja} style={{ position: 'absolute', inset: 0 }} />
        <div ref={capa} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }} />
      </div>

      <div className="note" style={{ marginTop: 6, lineHeight: 1.5 }}>
        Tres jornadas: la anterior, la elegida y la siguiente, para ver de donde venia el movimiento.
        Las vecinas son las anteriores y posteriores <b>con datos</b>, no las del calendario: un
        festivo en blanco no dice nada y el dia que de verdad precedio, si.
        <br />
        La temporalidad se elige arriba. <b>No todas salen igual de enteras</b>, porque la base
        mezcla velas de M5, M15, M30 y H1 y solo guarda una por instante: medido sobre una jornada
        real, a 15 min queda completo el 75% de las velas, a 30 min el 98%, a 1h el 96% y a 4h el
        83%. Las que salen a medias van <b>en gris</b>: su maximo y su minimo estan medidos sobre
        parte del rato, asi que se quedan cortos.
      </div>
    </div>
  );
}
