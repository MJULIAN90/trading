import { useEffect, useMemo, useState } from 'react';
import { api, type AjustesAperturas, type DiaApertura, type NombreSesion, type VistaAperturas } from '../api';
import { COLUMNAS, celdasDelMes, weekdayMondayFirst } from '../calendario';
import { useSort } from '../sortable';
import GraficoAperturas from './GraficoAperturas';

/**
 * Cuanto recorre cada killzone. SOLO mercado: aqui no entran tus operaciones.
 *
 * Contesta lo de antes de operar -- "¿cuanto suele dar esta apertura y lo de
 * hoy es mucho o poco?" -- y deliberadamente no lo de despues.
 *
 * ------------------------------------------------------------------------
 * POR QUE EL COLOR NO ES EL VERDE Y ROJO DE SIEMPRE
 * ------------------------------------------------------------------------
 *
 * En el resto del diario el color dice si algo es bueno o malo, porque hay un
 * signo. Un recorrido no tiene signo: un dia de 400 ticks no es "bueno" ni
 * "malo", es grande. Pintarlo de verde diria que conviene, y eso depende de lo
 * que uno haga con el.
 *
 * Asi que va una escala de UN solo tono, de menos a mas. Es la misma excepcion
 * que ya tienen los bonos, las cuentas atras y la columna de diferencia de
 * Yahoo, y esta documentada por el mismo motivo: el signo no es juicio.
 */

const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

const DIAS_SEMANA = ['L', 'M', 'X', 'J', 'V'];

/**
 * Los nombres EXACTOS de la tabla del indicador, no una traduccion.
 *
 * Esta pantalla y la tabla del grafico se miran con minutos de diferencia. Si
 * una dice "NY manana" y la otra "NY AM", hay que traducir mentalmente cada
 * vez, y eso con cinco sesiones es justo el tipo de friccion que hace que no
 * se mire ninguna de las dos.
 *
 * FUERA va al final porque es el resto, no una sesion.
 */
const SESIONES: Array<{ id: NombreSesion; nombre: string }> = [
  { id: 'ASIA', nombre: 'ASIA' },
  { id: 'LONDON', nombre: 'LONDON' },
  { id: 'NY_AM', nombre: 'NY AM' },
  { id: 'NY_LUNCH', nombre: 'NY LUNCH' },
  { id: 'NY_PM', nombre: 'NY PM' },
  { id: 'OUTSIDE', nombre: 'FUERA' },
];

/** Un solo tono, de menos a mas. Azul: no compite con el verde/rojo del diario. */
const TONO = '90, 170, 255';

/**
 * El "Uso" de la tabla del indicador: lo recorrido contra lo que esa sesion
 * recorre en un dia normal.
 *
 * 168% es "ASIA ya hizo un 68% mas de lo que suele hacer". Es la cifra que se
 * mira antes de operar una apertura, y es distinta del reparto: el reparto
 * compara la sesion con las OTRAS de hoy, y el uso la compara CONSIGO MISMA en
 * su historia. Un dia flojo entero puede dar un reparto alto con un uso bajo.
 *
 * Contra la MEDIANA y no contra el promedio, por lo mismo que lo hace el
 * indicador: los dias de noticias estiran la media y dejarian el "normal" en un
 * sitio donde casi nunca esta.
 */
const DIAS_MINIMOS = 10;

function Uso({ ticks, tipico, dias }: { ticks: number | null; tipico: number | null; dias: number }) {
  if (ticks === null || tipico === null || tipico <= 0) return <span className="note">—</span>;

  // Con pocas jornadas detras, "lo normal" no esta medido: es el propio dia.
  // Con UNA, la mediana ES ese dia y el uso sale 100% siempre -- un numero
  // perfecto que no dice nada. Antes de diez, mejor una raya que una cifra
  // redonda que invita a confiar en ella.
  if (dias < DIAS_MINIMOS) {
    return (
      <span className="note" title={`Solo ${dias} jornada${dias === 1 ? '' : 's'} con datos en esta sesion: todavia no hay con que comparar`}>
        —
      </span>
    );
  }

  const pct = Math.round((ticks / tipico) * 100);

  // Resaltado a partir del 100%, SIN verde ni rojo: pasarse de lo normal no es
  // bueno ni malo, es la misma excepcion que el resto de esta pantalla.
  return (
    <b
      style={pct >= 100 ? { color: 'var(--warn)' } : { fontWeight: 400 }}
      title={`${ticks} ticks contra los ${tipico} de un dia normal en esta sesion`}
    >
      {pct}%
    </b>
  );
}

const pad = (n: number) => String(n).padStart(2, '0');
const clave = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

function percentil(ordenados: number[], p: number): number {
  if (ordenados.length === 0) return 0;
  const i = Math.min(ordenados.length - 1, Math.max(0, Math.round(p * (ordenados.length - 1))));
  return ordenados[i] as number;
}

/** Ticks, o una raya si no se sabe. Nunca un cero inventado. */
function Ticks({ v }: { v: number | null }) {
  if (v === null) return <span className="note">—</span>;
  return <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v.toLocaleString('es')}</span>;
}

/**
 * Cuantas velas llegaron de las que deberia tener la sesion.
 *
 * Sin esto, una sesion de la que solo llegaron dos velas ensenia un recorrido
 * pequenio que parece un dato y es un hueco. Se marca en ambar cuando falta
 * mas de un cuarto: ni verde ni rojo, porque tampoco es bueno ni malo.
 */
function Cobertura({ cubierto, esperados }: { cubierto: number; esperados: number | null }) {
  if (esperados === null) return <span className="note">{cubierto}</span>;

  const falta = cubierto < esperados * 0.75;
  return (
    <span
      className="note"
      style={falta ? { color: 'var(--warn)' } : undefined}
      title={`${cubierto} tramos de cinco minutos con datos, de los ${esperados} que tiene esta sesion completa`}
    >
      {cubierto}/{esperados}
    </span>
  );
}

/** La tabla de un dia concreto. */
function Dia({
  dia,
  resumen,
  visibles,
}: {
  dia: DiaApertura;
  resumen: VistaAperturas['resumen'];
  /** Las que se pintan. Los porcentajes NO se recalculan: ver la nota del panel. */
  visibles: NombreSesion[];
}) {
  // Se lleva tambien cuantas jornadas sostienen cada mediana: el uso sin ese
  // dato es una division cualquiera.
  const tipico = new Map(resumen.map((r) => [r.nombre, { mediana: r.mediana, dias: r.dias }]));

  const ocultas = SESIONES.length - SESIONES.filter((s) => visibles.includes(s.id)).length;

  return (
    <table>
      <thead>
        <tr>
          <th className="izq">sesion</th>
          <th title="Lo que recorrio la sesion ese dia, maximo menos minimo.">ticks</th>
          {/* "normal" va PEGADO a "uso" y antes que el: el uso es la division
              de los dos, y con "reparto" metido en medio no se veia que una
              columna fuera el 100% de la otra. */}
          <th title="El recorrido de esta sesion en un dia corriente. Es el 100%: el uso de al lado es los ticks del dia divididos por esta cifra.">
            normal <span className="note">(=100%)</span>
          </th>
          <th title="Los ticks del dia divididos por el normal de al lado. 191% es un 91% mas de lo que suele recorrer esa sesion.">uso</th>
          <th title="Que parte del recorrido total de la jornada se hizo en esta sesion. Compara con las OTRAS sesiones de ese dia, no consigo misma.">reparto</th>
          <th title="Tramos de cinco minutos con datos, de los que tiene la sesion completa. No son velas: la base mezcla temporalidades.">datos</th>
        </tr>
      </thead>
      <tbody>
        {SESIONES.filter((s) => visibles.includes(s.id)).map((s) => {
          const d = dia.sesiones[s.id];
          const t = tipico.get(s.id);
          const med = t?.mediana ?? null;

          return (
            <tr key={s.id}>
              <td className="izq">{s.nombre}</td>
              <td><Ticks v={d?.ticks ?? null} /></td>
              <td className="note" title={`Mediana de ${t?.dias ?? 0} jornadas con datos en esta sesion`}>
                <Ticks v={med} />
              </td>
              <td><Uso ticks={d?.ticks ?? null} tipico={med} dias={t?.dias ?? 0} /></td>
              <td className="note">{d?.pct === null || d?.pct === undefined ? '—' : `${d.pct}%`}</td>
              <td><Cobertura cubierto={d?.cubierto ?? 0} esperados={d?.esperados ?? null} /></td>
            </tr>
          );
        })}
      </tbody>
      <tfoot>
        <tr>
          <td className="izq"><b>suma</b></td>
          <td><b><Ticks v={dia.suma} /></b></td>
          <td className="note">—</td>
          <td className="note">—</td>
          <td className="note">100%</td>
          <td className="note">{dia.cubierto}/276</td>
        </tr>
        <tr>
          <td className="izq"><b>rango del dia</b></td>
          <td><b><Ticks v={dia.ticks} /></b></td>
          <td className="note" colSpan={4}>
            {dia.suma > 0 ? `la suma es el ${Math.round((dia.suma / dia.ticks) * 100)}% del rango real` : ''}
          </td>
        </tr>

        {/* Con sesiones ocultas, las filas a la vista NO suman el total de
            abajo, y eso se lee como un error de cuentas. La suma y el reparto
            se calculan sobre las seis a proposito -- si no, un porcentaje
            cambiaria segun lo que tengas marcado -- pero hay que decirlo donde
            se ve la resta que no cuadra, no en una nota tres parrafos mas
            abajo. */}
        {ocultas > 0 && (
          <tr>
            <td className="izq note" colSpan={6} style={{ paddingTop: 6 }}>
              La suma y el reparto cuentan las <b>seis</b> filas, incluidas las {ocultas} que tiene
              ocultas en Ajustes. Por eso lo que se ve aqui no suma el total.
            </td>
          </tr>
        )}
      </tfoot>
    </table>
  );
}

/**
 * De donde sale el 100%, escrito y con cifras.
 *
 * El uso es una division, y una division sin denominador a la vista es un
 * numero que hay que creerse. Esto dice exactamente sobre que se calcula: que
 * estadistico, sobre cuantas jornadas y entre que fechas.
 */
function DeDondeSaleElCien({
  resumen,
  visibles,
  desde,
  hasta,
}: {
  resumen: VistaAperturas['resumen'];
  visibles: NombreSesion[];
  desde: string | null;
  hasta: string | null;
}) {
  const conDatos = resumen.filter((r) => visibles.includes(r.nombre) && r.dias > 0);
  if (conDatos.length === 0) return null;

  const cuentas = conDatos.map((r) => r.dias);
  const min = Math.min(...cuentas);
  const max = Math.max(...cuentas);

  return (
    <div className="note" style={{ marginTop: 8, lineHeight: 1.55 }}>
      <b>El 100% es la columna «normal»</b>, y sale de la MEDIANA del recorrido de esa sesion
      sobre {min === max ? `${min} jornadas` : `entre ${min} y ${max} jornadas segun la sesion`}
      {desde && hasta ? `, de ${desde} a ${hasta}` : ''}. Mediana quiere decir que la mitad de los
      dias quedo por debajo de esa cifra y la otra mitad por encima.
      <br />
      <b>No es el promedio, y la diferencia importa.</b> Un dia de noticias con el triple de
      recorrido estira la media y dejaria el «normal» en un sitio donde casi ningun dia esta; la
      mediana no se mueve por un dia suelto. Es el mismo criterio que usa el Uso del indicador en
      Quantower, asi que las dos cifras son comparables.
      <br />
      <b>Solo entran las jornadas grabadas enteras.</b> El diario solo tiene velas con Quantower
      abierto, asi que una sesion que se grabo a medias tiene por fuerza menos recorrido: no es
      que el mercado se moviera poco, es que no se miro. Esas quedan fuera del normal (se exige
      el 90% de la ventana cubierta) y se cuentan aparte, en ambar, en la columna de dias.
      <br />
      Cada sesion tiene su propio normal: pasa el raton por una cifra y dice sobre cuantas
      jornadas esta calculada.
    </div>
  );
}

/** El resumen de todo el periodo, ordenable. */
function Resumen({
  resumen,
  visibles,
}: {
  resumen: VistaAperturas['resumen'];
  visibles: NombreSesion[];
}) {
  const filas = resumen
    .filter((r) => visibles.includes(r.nombre))
    .map((r) => ({
      ...r,
      etiqueta: SESIONES.find((s) => s.id === r.nombre)?.nombre ?? r.nombre,
    }));

  const t = useSort<(typeof filas)[number]>(filas, {
    sesion: (r) => r.etiqueta,
    tipico: (r) => r.mediana,
    grande: (r) => r.p85,
    reparto: (r) => r.pctMediano,
    dias: (r) => r.dias,
  });

  return (
    <table>
      <thead>
        <tr>
          <t.Th k="sesion" className="izq">sesion</t.Th>
          <t.Th k="tipico" title="Mediana. La mitad de las sesiones recorre menos que esto.">tipico</t.Th>
          <t.Th k="grande" title="Solo 15 de cada 100 sesiones pasan de aqui.">dia grande</t.Th>
          <t.Th k="reparto" title="Que parte de la jornada se lleva esta sesion en un dia normal.">reparto</t.Th>
          <t.Th k="dias" title="Jornadas con al menos una vela en esta sesion.">dias</t.Th>
        </tr>
      </thead>
      <tbody>
        {t.rows.map((r) => (
          <tr key={r.nombre}>
            <td className="izq">{r.etiqueta}</td>
            <td><b><Ticks v={r.mediana} /></b></td>
            <td className="note"><Ticks v={r.p85} /></td>
            <td className="note">{r.pctMediano === null ? '—' : `${r.pctMediano}%`}</td>
            <td className="note" title={`${r.incompletos} de ellas incompletas`}>
              {r.dias}
              {r.incompletos > 0 && <span style={{ color: 'var(--warn)' }}> ·{r.incompletos}</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function AperturasPanel() {
  const [vista, setVista] = useState<VistaAperturas | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [elegido, setElegido] = useState<string | null>(null);
  const [ajustes, setAjustes] = useState<AjustesAperturas | null>(null);
  const [mesIndice, setMesIndice] = useState<number | null>(null);

  useEffect(() => {
    api.aperturas()
      .then(setVista)
      .catch(() => setError('no se pudo leer el recorrido'));

    // Si los ajustes fallan se siguen ensenando todas: quedarse sin pantalla
    // por no poder leer una preferencia seria peor que ignorarla.
    api.ajustesAperturas().then(setAjustes).catch(() => {});
  }, []);

  const meses = useMemo(() => {
    if (!vista) return [];
    return [...new Set(vista.dias.map((d) => d.dia.slice(0, 7)))].sort();
  }, [vista]);

  // La escala se ancla en el percentil 85 y no en el maximo: un solo dia
  // enorme aplastaria el color de todos los demas hasta no distinguirse.
  const escala = useMemo(() => {
    if (!vista) return 1;
    const xs = vista.dias.map((d) => d.ticks).sort((a, b) => a - b);
    return Math.max(1, percentil(xs, 0.85));
  }, [vista]);

  const indice = useMemo(() => new Map((vista?.dias ?? []).map((d) => [d.dia, d])), [vista]);

  if (!vista) {
    return <div className="panel"><div className="note">{error ?? 'cargando...'}</div></div>;
  }

  if (vista.dias.length === 0) {
    return (
      <div className="panel">
        <h2>Aperturas</h2>
        <div className="note">
          No hay velas guardadas todavia. Esto se alimenta de los snapshots que escribe el indicador
          mientras Quantower esta abierto.
        </div>
      </div>
    );
  }

  // Mientras los ajustes no han llegado se ensenian todas. Es lo que ya se
  // veia, y es mejor que una pantalla vacia por medio segundo.
  const visibles: NombreSesion[] = ajustes?.sesiones ?? SESIONES.map((s) => s.id);

  const i = mesIndice ?? meses.length - 1;
  const mes = meses[Math.min(i, meses.length - 1)] as string;
  const y = Number(mes.slice(0, 4));
  const m = Number(mes.slice(5, 7));

  const celdas = celdasDelMes(y, m);
  const delMes = vista.dias.filter((d) => d.dia.startsWith(mes));
  const medianaMes = delMes.length
    ? percentil(delMes.map((d) => d.ticks).sort((a, b) => a - b), 0.5)
    : 0;

  const finDeSemana = delMes.filter((d) => {
    const dd = Number(d.dia.slice(8, 10));
    return weekdayMondayFirst(y, m, dd) >= COLUMNAS;
  });

  const dia = elegido ? indice.get(elegido) : undefined;

  return (
    <div className="panel">
      <h2>Aperturas</h2>

      <div className="note" style={{ marginBottom: 12, lineHeight: 1.55 }}>
        Cuanto recorre cada killzone, en ticks. <b>Solo mercado:</b> aqui no entran tus operaciones.
        Es para decidir antes de abrir, no para repasar despues.
        <br />
        <b>Los recorridos de las sesiones NO suman el rango del dia.</b> Una sesion puede moverse
        mucho dentro de un rango que ya existia, sin ensanchar la jornada ni un tick, asi que la
        suma sale bastante mayor que el dia. Las dos cifras estan abajo para que la diferencia se
        vea en vez de esconderse en un porcentaje.
        <br />
        <b>El «uso» es la misma cifra que la columna Uso del indicador</b>, pero de cualquier dia
        pasado y no solo del de hoy: lo que recorrio la sesion contra lo que recorre en un dia
        normal. El <b>reparto</b> contesta otra cosa — cuanto se llevo frente a las demas sesiones
        de ESE dia. Un dia flojo entero puede dar un reparto alto con un uso bajo.
        <br />
        Si oculta sesiones en Ajustes, <b>los porcentajes no cambian</b>: se siguen calculando
        sobre las seis. Un reparto que se recalculara con lo que esta a la vista haria que «ASIA
        30%» significara una cosa distinta segun lo que tuviera marcado, y eso no es un dato.
        <br />
        El color va en un solo tono, de menos a mas: un dia de 400 ticks no es bueno ni malo, es
        grande. El verde y el rojo del diario dicen si algo conviene, y eso un recorrido no lo dice.
      </div>

      <div className="grid2">
        <div>
          <div className="calendar">
            <div className="cal-head">
              <button disabled={i <= 0} onClick={() => setMesIndice(i - 1)} title="Mes anterior">‹</button>
              <span className="cal-title">
                {MESES[m - 1]} {y}
                <b title="Recorrido de la jornada mediana de este mes">
                  <i>tipico</i> {Math.round(medianaMes).toLocaleString('es')} <span className="note">ticks</span>
                </b>
              </span>
              <button
                disabled={i >= meses.length - 1}
                onClick={() => setMesIndice(i + 1)}
                title="Mes siguiente"
              >
                ›
              </button>
            </div>

            <div className="cal-grid cal-weekdays">
              {DIAS_SEMANA.map((w, k) => <span key={k}>{w}</span>)}
            </div>

            <div className="cal-grid">
              {celdas.map((d, k) => {
                if (d === null) return <span key={k} className="cal-cell empty" />;

                const fecha = clave(y, m, d);
                const info = indice.get(fecha);
                if (!info) return <span key={k} className="cal-cell off">{d}</span>;

                const fuerza = Math.min(1, info.ticks / escala);

                return (
                  <button
                    key={k}
                    className={`cal-cell day ${elegido === fecha ? 'on' : ''}`}
                    style={{ background: `rgba(${TONO}, ${(0.12 + fuerza * 0.6).toFixed(2)})` }}
                    title={`${fecha} · ${info.ticks.toLocaleString('es')} ticks de rango · ${info.cubierto}/276 tramos con datos · ${info.simbolo}`}
                    onClick={() => setElegido(elegido === fecha ? null : fecha)}
                  >
                    <span className="n">{d}</span>
                    <span className="v">{info.ticks.toLocaleString('es')}</span>
                  </button>
                );
              })}
            </div>

            {finDeSemana.length > 0 && (
              <div className="cal-aviso">
                Hay {finDeSemana.length} jornada{finDeSemana.length === 1 ? '' : 's'} en fin de semana,
                que con el corte de las 18:00 no deberia existir:{' '}
                {finDeSemana.map((d) => `${d.dia} (${d.ticks})`).join(' · ')}
              </div>
            )}
          </div>
        </div>

        <div>
          {dia ? (
            <>
              <div className="tag-grupo-titulo">
                {dia.dia} · {dia.simbolo}
              </div>
              <Dia dia={dia} resumen={vista.resumen} visibles={visibles} />
              <DeDondeSaleElCien
                resumen={vista.resumen}
                visibles={visibles}
                desde={vista.desde}
                hasta={vista.hasta}
              />
              <button style={{ marginTop: 8 }} onClick={() => setElegido(null)}>ver el resumen</button>
            </>
          ) : (
            <>
              <div className="tag-grupo-titulo">
                Todo el periodo · {vista.desde} a {vista.hasta}
              </div>
              <Resumen resumen={vista.resumen} visibles={visibles} />
              <div className="note" style={{ marginTop: 8, lineHeight: 1.5 }}>
                Pulsa un dia del calendario para ver su reparto. En la columna de dias, el numero en
                ambar son jornadas en las que esa sesion llego incompleta: el recorrido de esas sale
                corto por falta de velas, no porque el mercado se moviera poco, asi que NO entran en
                el normal.
              </div>
            </>
          )}
        </div>
      </div>

      {/* A lo ancho de las dos columnas y DEBAJO: un grafico de tres dias en
          una columna de 300 px no se lee. */}
      {dia && (
        <GraficoAperturas
          dia={dia.dia}
          velaMin={ajustes?.velaMin ?? 30}
          sesiones={visibles}
          onVela={(min) => {
            // Se guarda al vuelo: la temporalidad se cambia mirando, y tener
            // que ir a Ajustes para fijarla seria absurdo. Si el guardado
            // falla, la pantalla ya cambio igual.
            setAjustes((a) => (a ? { ...a, velaMin: min } : { sesiones: visibles, velaMin: min }));
            api.guardarAjustesAperturas({ velaMin: min }).catch(() => {});
          }}
        />
      )}

      <div className="note" style={{ marginTop: 14, lineHeight: 1.55 }}>
        <b>De donde salen estos numeros.</b> De las velas de 15 minutos que guarda el indicador,
        no de la tabla <code>bars</code>: esa mezcla M5, M15, M30 y H1 del mismo simbolo con la
        misma clave, asi que el recuento de velas ahi no significaria nada y no se podria saber si
        un dia esta completo.
        <br />
        Cada jornada usa <b>un solo contrato</b>, el que mas velas trae ese dia. En los dias de rolo
        conviven dos vencimientos separados por el diferencial del rolo, y juntarlos daria una
        jornada gigante que no ocurrio.
        {vista.descartadasPorRolo > 0 && (
          <> Se descartaron {vista.descartadasPorRolo.toLocaleString('es')} velas por ese motivo.</>
        )}
        <br />
        La jornada corta a las <b>18:00 de Nueva York</b>, como el resto del diario y como la mesa:
        lo del domingo por la tarde cuenta como el lunes.
      </div>
    </div>
  );
}
