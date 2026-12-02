/**
 * Recorrido por sesion.
 *
 *   npx tsx scripts/prueba-aperturas.ts
 *
 * Base temporal, velas fabricadas a mano. Lo que de verdad se comprueba:
 *
 *   - que la jornada corta a las 18:00 de Nueva York y no a medianoche
 *   - que ASIA cruza la medianoche y sale como UNA sesion
 *   - que un dia de rolo NO junta dos contratos en un rango imposible
 *   - que "sin velas" y "cero ticks" son cosas distintas
 *   - que el reparto suma 100 y que la suma NO es el rango del dia
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.JOURNAL_DB = join(mkdtempSync(join(tmpdir(), 'tj-ap-')), 'prueba.db');

const { db } = await import('../src/db/index.js');
const {
  vistaAperturas,
  graficoAperturas,
  getAjustesAperturas,
  setAjustesAperturas,
  VELAS_OFRECIDAS,
  olvidarCacheAperturas,
} = await import('../src/domain/aperturas.js');
const { marketDate, sessionOf } = await import('../src/domain/sessions.js');

let ok = 0;
let fallo = 0;
function check(nombre: string, cond: boolean, extra = '') {
  console.log(`${cond ? 'OK  ' : 'FALLO'} ${nombre}${extra ? ' · ' + extra : ''}`);
  cond ? ok++ : fallo++;
}

const TICK = 0.25;

/**
 * Una vela de quince minutos, dada en hora de Nueva York.
 *
 * Enero: Nueva York va en UTC-5, asi que las 20:00 NY del dia D son las 01:00
 * UTC del dia D+1. Las fechas se escriben ya convertidas para que la prueba no
 * dependa de la misma funcion que esta comprobando.
 */
function vela(isoUtc: string, symbol: string, h: number, l: number) {
  db()
    .prepare(
      `INSERT INTO context_snapshots (ts, symbol, event, payload)
       VALUES (?, ?, 'bar_close', ?)`,
    )
    .run(
      Date.parse(isoUtc),
      symbol,
      JSON.stringify({ barSeconds: 900, bar: { o: l, h, l, c: h, tickSize: TICK } }),
    );
}

/** Una vela de OTRA temporalidad, que no debe contarse. */
function velaM5(isoUtc: string, symbol: string, h: number, l: number) {
  db()
    .prepare(
      `INSERT INTO context_snapshots (ts, symbol, event, payload)
       VALUES (?, ?, 'bar_close', ?)`,
    )
    .run(
      Date.parse(isoUtc),
      symbol,
      JSON.stringify({ barSeconds: 300, bar: { o: l, h, l, c: h, tickSize: TICK } }),
    );
}

// ---------------------------------------------------------------------------
// 1. El corte de jornada son las 18:00 de Nueva York
// ---------------------------------------------------------------------------
{
  // 19:00 NY del lunes 12 de enero = 00:00 UTC del martes 13.
  const lunesNoche = Date.parse('2026-01-13T00:00:00Z');
  // 10:00 NY del martes 13 = 15:00 UTC del 13.
  const martesManana = Date.parse('2026-01-13T15:00:00Z');

  check(
    'lo del lunes por la noche cuenta como jornada del martes',
    marketDate(lunesNoche) === marketDate(martesManana),
    `${marketDate(lunesNoche)} y ${marketDate(martesManana)}`,
  );
}

// ---------------------------------------------------------------------------
// 2. ASIA cruza la medianoche y es UNA sesion
// ---------------------------------------------------------------------------
{
  const antes = Date.parse('2026-01-14T02:00:00Z'); // 21:00 NY del dia 13
  const despues = Date.parse('2026-01-14T04:00:00Z'); // 23:00 NY del dia 13

  check('las 21:00 NY son ASIA', sessionOf(antes) === 'ASIA', sessionOf(antes));
  check('las 23:00 NY tambien', sessionOf(despues) === 'ASIA', sessionOf(despues));
  check('y las dos caen en la misma jornada', marketDate(antes) === marketDate(despues));
}

// ---------------------------------------------------------------------------
// 3. Un dia completo, con sus cuentas
// ---------------------------------------------------------------------------
// Jornada del 15 de enero de 2026. Se fabrican sesiones con rangos conocidos.
{
  const S = 'MNQH26';

  // ASIA del dia 14 por la noche: 20:00 a 23:45 NY = 01:00 a 04:45 UTC del 15.
  // Rango 100 - 60 = 40 puntos = 160 ticks.
  vela('2026-01-15T01:00:00Z', S, 100, 80);
  vela('2026-01-15T03:00:00Z', S, 90, 60);

  // LONDON: 02:00 a 04:45 NY = 07:00 a 09:45 UTC. Rango 120 - 70 = 50 = 200 ticks.
  vela('2026-01-15T07:00:00Z', S, 120, 90);
  vela('2026-01-15T09:00:00Z', S, 110, 70);

  // NY AM: 09:30 a 10:45 NY = 14:30 a 15:45 UTC. Con la vela de M5 de abajo,
  // el rango va de 135 a 100 = 35 puntos = 140 ticks.
  vela('2026-01-15T14:30:00Z', S, 130, 110);
  vela('2026-01-15T15:00:00Z', S, 125, 100);

  // Una vela de M5 a las 10:05 NY. SI cuenta: cabe entera dentro de NY AM, y
  // con las temporalidades mezcladas en la base puede ser el unico dato que
  // haya de esos cinco minutos. Estira el maximo de 130 a 135.
  velaM5('2026-01-15T15:05:00Z', S, 135, 115);

  const v = vistaAperturas();
  const dia = v.dias.find((d) => d.dia === '2026-01-15');

  check('la jornada existe', dia !== undefined, dia?.dia ?? '(ninguna)');
  check('  y usa el contrato correcto', dia?.simbolo === S, dia?.simbolo);

  check('ASIA: 160 ticks', dia?.sesiones.ASIA?.ticks === 160, String(dia?.sesiones.ASIA?.ticks));
  check('LONDON: 200 ticks', dia?.sesiones.LONDON?.ticks === 200, String(dia?.sesiones.LONDON?.ticks));
  // 140 y no 120: la vela de M5 cabe entera en NY AM y estira el maximo.
  check('NY AM: 140 ticks, contando la de M5', dia?.sesiones.NY_AM?.ticks === 140, String(dia?.sesiones.NY_AM?.ticks));

  // Sin velas no es cero: es "no se sabe".
  check('una sesion sin velas sale en null, no en 0', dia?.sesiones.NY_PM?.ticks === null, String(dia?.sesiones.NY_PM?.ticks));
  check('  y sin un solo hueco cubierto', dia?.sesiones.NY_PM?.cubierto === 0, String(dia?.sesiones.NY_PM?.cubierto));

  // El reparto.
  check('la suma de las tres es 500', dia?.suma === 500, String(dia?.suma));
  const pcts = ['ASIA', 'LONDON', 'NY_AM'].map((k) => dia?.sesiones[k]?.pct ?? 0);
  check('  los porcentajes suman 100', Math.abs(pcts.reduce((a, b) => a + b, 0) - 100) < 0.5, pcts.join(' + '));

  // EL PUNTO QUE MOTIVO TODO: la suma NO es el rango del dia.
  // Maximo 135, minimo 60 -> 75 puntos -> 300 ticks. La suma era 500.
  check('el rango del dia es 300 ticks', dia?.ticks === 300, String(dia?.ticks));
  check(
    '  y la suma de sesiones es MAYOR que el dia',
    (dia?.suma ?? 0) > (dia?.ticks ?? 0),
    `${dia?.suma} contra ${dia?.ticks}`,
  );

  // Cobertura: ASIA son 16 velas en una sesion completa y aqui hay 2.
  // Cobertura en huecos de 5 min: ASIA son 4 horas = 48 huecos. Dos velas de
  // quince minutos cubren 6.
  check('ASIA completa serian 48 huecos de 5 min', dia?.sesiones.ASIA?.esperados === 48, String(dia?.sesiones.ASIA?.esperados));
  check('  y estas dos velas cubren 6', dia?.sesiones.ASIA?.cubierto === 6, String(dia?.sesiones.ASIA?.cubierto));
  check('FUERA no tiene ventana fija', dia?.sesiones.OUTSIDE?.esperados === null, String(dia?.sesiones.OUTSIDE?.esperados));
}

// ---------------------------------------------------------------------------
// 4. DIA DE ROLO: dos contratos no se juntan
// ---------------------------------------------------------------------------
// Es el que mas dano haria sin querer: los precios de dos vencimientos se
// separan por el diferencial del rolo, y sumarlos da una jornada que no paso.
{
  const S = 'MNQH26';
  const NUEVO = 'MNQM26';

  // Jornada del 16: tres velas del contrato que manda, alrededor de 100.
  vela('2026-01-16T14:30:00Z', S, 110, 100);
  vela('2026-01-16T14:45:00Z', S, 112, 102);
  vela('2026-01-16T15:00:00Z', S, 108, 98);

  // Y una del siguiente vencimiento, 500 puntos mas arriba.
  vela('2026-01-16T15:15:00Z', NUEVO, 610, 600);

  const v = vistaAperturas();
  const dia = v.dias.find((d) => d.dia === '2026-01-16');

  check('el dia de rolo usa el contrato con mas velas', dia?.simbolo === S, dia?.simbolo);
  // Con los dos juntos: 610 - 98 = 512 puntos = 2048 ticks. Con uno solo: 56.
  check(
    '  y el rango NO mezcla los dos vencimientos',
    dia?.ticks === 56,
    `${dia?.ticks} ticks (mezclados serian 2048)`,
  );
  check('  la vela descartada se cuenta', v.descartadasPorRolo >= 1, String(v.descartadasPorRolo));
}

// ---------------------------------------------------------------------------
// 4b. UNA VELA A CABALLO NO CONTAMINA LA SESION DE AL LADO
// ---------------------------------------------------------------------------
// La trampa de mezclar temporalidades. NY PM va de 13:30 a 16:00. Una vela de
// UNA HORA que empieza a las 13:00 abarca hasta las 14:00: media fuera de
// sesion y media dentro. Si se contara, su maximo entraria en la sesion que
// toque y seria movimiento de un sitio apuntado en otro.
{
  const S = 'MNQH26';

  // Jornada del 26. NY PM de verdad: 14:00 NY = 19:00 UTC. Rango 20 pts = 80 ticks.
  vela('2026-01-26T19:00:00Z', S, 1020, 1000);

  // Y una vela de una hora que arranca a las 13:00 NY (18:00 UTC) con un
  // maximo disparatado. Empieza fuera de NY PM y termina dentro.
  db()
    .prepare(`INSERT INTO context_snapshots (ts, symbol, event, payload) VALUES (?, ?, 'bar_close', ?)`)
    .run(
      Date.parse('2026-01-26T18:00:00Z'),
      S,
      JSON.stringify({ barSeconds: 3600, bar: { o: 1000, h: 5000, l: 1000, c: 5000, tickSize: TICK } }),
    );

  const v = vistaAperturas('2026-01-26');
  const dia = v.dias.find((d) => d.dia === '2026-01-26');

  check('la vela de una hora a caballo NO entra en NY PM', dia?.sesiones.NY_PM?.ticks === 80, String(dia?.sesiones.NY_PM?.ticks));
  check('  ni en FUERA, que es donde empieza', dia?.sesiones.OUTSIDE?.ticks === null, String(dia?.sesiones.OUTSIDE?.ticks));
  // Pero el rango del DIA si la tiene en cuenta: el maximo del dia es el
  // maximo, caiga la vela donde caiga. 5000 - 1000 = 4000 pts = 16000 ticks.
  check('  aunque el rango del DIA si la cuenta', dia?.ticks === 16000, String(dia?.ticks));
}

// ---------------------------------------------------------------------------
// 5. El resumen: mediana, no promedio
// ---------------------------------------------------------------------------
{
  const S = 'MNQH26';
  // Cinco jornadas de NY AM con rangos 10, 20, 30, 40 y 500 puntos.
  // Mediana = 30 puntos = 120 ticks. Promedio = 120 puntos = 480 ticks.
  const dias = ['19', '20', '21', '22', '23'];
  const rangos = [10, 20, 30, 40, 500];

  // Enero: Nueva York va en UTC-5, asi que las 09:30 NY son las 14:30 UTC.
  // La sesion se graba ENTERA -- 18 tramos de cinco minutos -- porque si no
  // ya no entra en la mediana: la primera vela lleva el rango del dia y las
  // demas van dentro, solo para rellenar la cobertura.
  for (let i = 0; i < dias.length; i++) {
    for (let k = 0; k < 18; k++) {
      const h = 14 + Math.floor((30 + k * 5) / 60);
      const m = (30 + k * 5) % 60;
      const alto = k === 0 ? 1000 + (rangos[i] as number) : 1000;
      vela(`2026-01-${dias[i]}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`, S, alto, 1000);
    }
  }

  const v = vistaAperturas('2026-01-19');
  const r = v.resumen.find((x) => x.nombre === 'NY_AM');

  check('el resumen cuenta las cinco jornadas', r?.dias === 5, String(r?.dias));
  check('  y usa la MEDIANA (120), no el promedio (480)', r?.mediana === 120, String(r?.mediana));
  check('  el P85 queda por encima', (r?.p85 ?? 0) > (r?.mediana ?? 0), `${r?.p85} contra ${r?.mediana}`);

  // Las cinco estan grabadas enteras, asi que ninguna queda fuera: el contador
  // de incompletas tiene que estar a cero. Es el contraste de la seccion 13.
  check('y ninguna de las cinco queda fuera por incompleta', (r?.incompletos ?? 0) === 0, String(r?.incompletos));
}

// ---------------------------------------------------------------------------
// 6. El filtro por fecha
// ---------------------------------------------------------------------------
{
  const todo = vistaAperturas();
  const desde = vistaAperturas('2026-01-19');
  check('el filtro recorta jornadas', desde.dias.length < todo.dias.length, `${desde.dias.length} de ${todo.dias.length}`);
  check('  y ninguna es anterior', desde.dias.every((d) => d.dia >= '2026-01-19'));
}

// ---------------------------------------------------------------------------
// 7. Sin datos no revienta
// ---------------------------------------------------------------------------
{
  const v = vistaAperturas('2099-01-01');
  check('sin jornadas devuelve lista vacia', v.dias.length === 0);
  check('  y el resumen sale en null, no en cero', v.resumen.every((r) => r.mediana === null));
  check('  y las fechas en null', v.desde === null && v.hasta === null);
}

// ---------------------------------------------------------------------------
// 8. El grafico de tres jornadas
// ---------------------------------------------------------------------------
{
  const S = 'MNQH26';

  // Tres jornadas con datos: 2 (lunes), 3 y 4 de febrero. NY AM de cada una.
  // 09:30 NY en febrero = 14:30 UTC.
  vela('2026-02-02T14:30:00Z', S, 110, 100);
  vela('2026-02-03T14:30:00Z', S, 120, 110);
  vela('2026-02-04T14:30:00Z', S, 130, 120);

  const g = graficoAperturas('2026-02-03');
  check('el grafico existe', g !== null);
  check('  trae tres jornadas', g?.dias.length === 3, g?.dias.join(' · '));
  check('  con la elegida en medio', g?.dias[1] === '2026-02-03', g?.dias[1]);
  check('  y un solo contrato', g?.simbolo === S, g?.simbolo);

  // Dos velas de quince minutos dentro de la MISMA media hora se funden en una.
  vela('2026-02-03T15:00:00Z', S, 125, 115);
  vela('2026-02-03T15:15:00Z', S, 128, 118);
  const g2 = graficoAperturas('2026-02-03');
  const media = g2?.velas.find((v) => v.ts === Date.parse('2026-02-03T15:00:00Z'));
  check('dos velas de 15 min hacen UNA de media hora', media !== undefined);
  check('  con el maximo de las dos', media?.h === 128, String(media?.h));
  check('  y el minimo de las dos', media?.l === 115, String(media?.l));
  // Apertura de la mas temprana y cierre de la mas tardia, no al reves.
  check('  la apertura es la de la primera', media?.o === 115, String(media?.o));
  check('  y el cierre el de la ultima', media?.c === 128, String(media?.c));
  // Dos velas de quince minutos cubren la media hora entera: 6 huecos.
  check('  y queda marcada como completa', media?.completa === true, String(media?.completa));

  // Una sola vela de quince minutos NO llena la media hora.
  const sola = g2?.velas.find((v) => v.ts === Date.parse('2026-02-03T14:30:00Z'));
  check('una vela de 15 min deja la media hora a medias', sola?.completa === false, String(sola?.completa));
  check('  y se cuentan las parciales', (g2?.parciales ?? 0) > 0, String(g2?.parciales));

  // Las franjas de sesion, para las cajas del grafico.
  check('hay franjas de sesion', (g2?.franjas.length ?? 0) > 0, String(g2?.franjas.length));
  check('  y ninguna es FUERA', g2?.franjas.every((f) => f.nombre !== 'OUTSIDE'));

  // Una jornada que no existe no revienta.
  check('una jornada sin velas devuelve null', graficoAperturas('2099-05-05') === null);
}

// ---------------------------------------------------------------------------
// 9. Las jornadas vecinas son las que TIENEN DATOS, no las del calendario
// ---------------------------------------------------------------------------
// Si el dia anterior fue festivo, el grafico debe ensenar el anterior con
// velas. Un hueco en blanco no dice de donde venia el movimiento.
{
  const S = 'MNQH26';
  // Salto: hay 9 y 12 de febrero, pero no 10 ni 11.
  vela('2026-02-09T14:30:00Z', S, 210, 200);
  vela('2026-02-12T14:30:00Z', S, 220, 210);

  const g = graficoAperturas('2026-02-12');
  check('la vecina salta los dias sin datos', g?.dias.includes('2026-02-09') === true, g?.dias.join(' · '));
  check('  y no inventa el 2026-02-11', g?.dias.includes('2026-02-11') === false);
}

// ---------------------------------------------------------------------------
// 10. La temporalidad del grafico
// ---------------------------------------------------------------------------
{
  const S = 'MNQH26';

  // Cuatro velas de quince minutos que llenan UNA hora de reloj, 15:00 a 16:00
  // UTC. Alineadas a la hora a proposito: si empezaran a y media cruzarian el
  // borde y a 1h saldrian dos velas, que es correcto pero no es lo que se
  // quiere comprobar aqui.
  vela('2026-03-02T15:00:00Z', S, 110, 100);
  vela('2026-03-02T15:15:00Z', S, 115, 105);
  vela('2026-03-02T15:30:00Z', S, 120, 110);
  vela('2026-03-02T15:45:00Z', S, 125, 95);

  const desde = Date.parse('2026-03-02T15:00:00Z');
  const hasta = Date.parse('2026-03-02T16:00:00Z');
  // El grafico trae TRES jornadas, asi que se cuenta solo la ventana de prueba.
  const enLaHora = (g: { velas: Array<{ ts: number }> } | null) =>
    (g?.velas ?? []).filter((v) => v.ts >= desde && v.ts < hasta);

  const q = enLaHora(graficoAperturas('2026-03-02', 15 * 60_000));
  const m = enLaHora(graficoAperturas('2026-03-02', 30 * 60_000));
  const h1 = graficoAperturas('2026-03-02', 60 * 60_000);
  const h = enLaHora(h1);

  check('a 15 min salen cuatro velas', q.length === 4, String(q.length));
  check('a 30 min salen dos', m.length === 2, String(m.length));
  check('a 1 hora sale una', h.length === 1, String(h.length));

  // Agrupar no puede cambiar los extremos: el maximo de la hora es el maximo
  // de las cuatro, y el minimo el minimo. Si no, la vela mentiria.
  check('  y la de una hora tiene el maximo de las cuatro', h[0]?.h === 125, String(h[0]?.h));
  check('  y el minimo de las cuatro', h[0]?.l === 95, String(h[0]?.l));
  check('  abre donde abrio la primera', h[0]?.o === 100, String(h[0]?.o));
  check('  y cierra donde cerro la ultima', h[0]?.c === 125, String(h[0]?.c));

  check('el grafico dice con que vela se hizo', h1?.velaMin === 60, String(h1?.velaMin));

  // Cuatro velas de quince llenan la hora entera.
  check('la de una hora sale completa', h[0]?.completa === true, String(h[0]?.completa));
}

// ---------------------------------------------------------------------------
// 11. Los ajustes de la pestana
// ---------------------------------------------------------------------------
{
  const porDefecto = getAjustesAperturas();
  check('por defecto se ensenian las seis filas', porDefecto.sesiones.length === 6, String(porDefecto.sesiones.length));
  check('  y la vela es de 30 min', porDefecto.velaMin === 30, String(porDefecto.velaMin));

  const guardado = setAjustesAperturas({ sesiones: ['ASIA', 'LONDON'], velaMin: 60 });
  check('se guarda lo elegido', guardado.sesiones.join(',') === 'ASIA,LONDON', guardado.sesiones.join(','));
  check('  y la temporalidad', guardado.velaMin === 60, String(guardado.velaMin));
  check('  y se relee igual', getAjustesAperturas().velaMin === 60);

  // Una temporalidad que no esta en la lista no se acepta: nadie sabria leer
  // una vela de siete minutos.
  const raro = setAjustesAperturas({ velaMin: 7 });
  check('una vela fuera de la lista no entra', raro.velaMin === 60, String(raro.velaMin));
  check('  y las ofrecidas son 15, 30, 60 y 240', VELAS_OFRECIDAS.join(',') === '15,30,60,240', VELAS_OFRECIDAS.join(','));

  // Un nombre de sesion inventado se ignora en vez de guardarse.
  const sucio = setAjustesAperturas({ sesiones: ['ASIA', 'INVENTADA'] as never });
  check('una sesion inventada se descarta', sucio.sesiones.join(',') === 'ASIA', sucio.sesiones.join(','));

  // Y quitarlas TODAS vuelve a todas: una pantalla en blanco parece rota.
  const vacio = setAjustesAperturas({ sesiones: [] });
  check('sin ninguna marcada se vuelve a todas', vacio.sesiones.length === 6, String(vacio.sesiones.length));

  setAjustesAperturas({ sesiones: ['ASIA', 'LONDON', 'NY_AM', 'NY_LUNCH', 'NY_PM', 'OUTSIDE'], velaMin: 30 });
}

// ---------------------------------------------------------------------------
// 12. LA CACHE INCREMENTAL DA LO MISMO QUE RECALCULAR ENTERO
// ---------------------------------------------------------------------------
// Es la unica prueba que justifica la cache. Si lo incremental y lo completo
// no coinciden, la pantalla ensenia numeros que dependen de en que orden se
// cargaron los datos, y eso es peor que ir lento.
{
  // Lo que hay ahora, llegando por partes como llega de verdad.
  const incremental = JSON.stringify(vistaAperturas());

  olvidarCacheAperturas();
  const completo = JSON.stringify(vistaAperturas());

  check('la cache incremental coincide con el calculo entero', incremental === completo);

  // Y despues de meter velas NUEVAS en una jornada que ya estaba calculada.
  const S = 'MNQH26';
  vela('2026-03-02T16:00:00Z', S, 500, 50);   // un rango enorme en una jornada vieja

  const trasAnadir = JSON.stringify(vistaAperturas());
  olvidarCacheAperturas();
  const recalculado = JSON.stringify(vistaAperturas());

  check('  y tambien tras anadir velas a una jornada ya calculada', trasAnadir === recalculado);
  check('  que ademas cambia el resultado, no es que no mire', trasAnadir !== incremental);

  // Una jornada NUEVA, posterior a todo lo anterior.
  vela('2026-06-01T14:30:00Z', S, 310, 300);
  const conNueva = JSON.stringify(vistaAperturas());
  olvidarCacheAperturas();
  check('  y al aparecer una jornada nueva', conNueva === JSON.stringify(vistaAperturas()));
}

// ---------------------------------------------------------------------------
// 13. UNA SESION A MEDIO GRABAR NO ENTRA EN SU MEDIANA
// ---------------------------------------------------------------------------
// Es lo que hacia que el "normal" del diario saliera la mitad que el del
// indicador. El diario solo tiene velas con Quantower abierto, asi que una
// jornada en la que se cerro pronto deja la sesion a medias, y su recorrido
// es menor por fuerza: no es que el mercado se moviera poco, es que no se
// miro. Metiendolas en la mediana, el normal baja y el uso sale inflado.
{
  const S = 'MNQH26';

  // Diez jornadas de NY AM grabadas ENTERAS (18 tramos de 5 min = 6 velas de
  // quince), todas de 200 puntos = 800 ticks.
  for (let d = 0; d < 10; d++) {
    const dia = String(5 + d).padStart(2, '0');
    // Abril: Nueva York va en UTC-4, asi que las 09:30 NY son las 13:30 UTC.
    for (let k = 0; k < 6; k++) {
      const h = 13 + Math.floor((30 + k * 15) / 60);
      const m = (30 + k * 15) % 60;
      vela(`2026-04-${dia}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`, S, 1200, 1000);
    }
  }

  // Y diez jornadas a MEDIAS: una sola vela de quince minutos, con un
  // recorrido pequenio porque solo se grabo ese rato.
  for (let d = 0; d < 10; d++) {
    const dia = String(15 + d).padStart(2, '0');
    vela(`2026-04-${dia}T13:30:00Z`, S, 1030, 1000);
  }

  const v = vistaAperturas('2026-04-01');
  const r = v.resumen.find((x) => x.nombre === 'NY_AM');

  check('solo cuentan las jornadas grabadas enteras', r?.dias === 10, String(r?.dias));
  // `incompletos` cuenta las de toda la ventana, asi que aqui se pide "al
  // menos las diez": otras secciones dejan sus propias jornadas a medias.
  check('  y las medias se descartan y se cuentan aparte', (r?.incompletos ?? 0) >= 10, String(r?.incompletos));

  // La prueba de fondo: la mediana es la de las enteras (800), no una mezcla
  // con las de 120 ticks, que habria dado algo entre medias.
  check('el normal sale de las enteras: 800 ticks', r?.mediana === 800, String(r?.mediana));
  check('  y NO se hunde por las medias (habria dado ~460)', (r?.mediana ?? 0) > 700, String(r?.mediana));
}

console.log(`\n${ok} OK / ${fallo} FALLO`);
console.log('base temporal:', process.env.JOURNAL_DB);
if (fallo > 0) process.exitCode = 1;
