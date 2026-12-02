/**
 * Comprueba la logica de ventanas.mjs SIN RED.
 *
 * Lo que de verdad se comprueba:
 *   - que una sesion que cruza la medianoche se arma como UNA, no como dos
 *   - que el walk-forward no mira nunca la sesion que esta evaluando
 *   - que con datos donde se sabe la respuesta, sale la respuesta
 */
import { construirSesiones, percentil, walkForward } from './ventanas.mjs';

let ok = 0, fallo = 0;
function check(nombre, cond, extra = '') {
  console.log(`${cond ? 'OK  ' : 'FALLO'} ${nombre}${extra ? ' · ' + extra : ''}`);
  cond ? ok++ : fallo++;
}

// --- 1. El percentil, contra la implementacion de KillZones ---------------
check('percentil 50 de [1..5]', percentil([1, 2, 3, 4, 5], 0.5) === 3);
check('percentil 85 interpola', Math.abs(percentil([1, 2, 3, 4, 5], 0.85) - 4.4) < 1e-9,
  String(percentil([1, 2, 3, 4, 5], 0.85)));
check('percentil de uno solo', percentil([7], 0.85) === 7);

// --- 2. ASIA cruza la medianoche ------------------------------------------
// 20:00 a 00:00 de Nueva York. Se fabrican velas de un dia concreto en UTC:
// el 2 de febrero de 2026 Nueva York esta en UTC-5, asi que las 20:00 NY del
// dia 2 son las 01:00 UTC del dia 3.
{
  const barras = [];
  const push = (iso, alto, bajo) => barras.push({ ms: Date.parse(iso), alto, bajo });

  // ASIA del 2 de febrero: 20:00, 22:00 (NY) y 00:00 del dia 3 (NY).
  push('2026-02-03T01:00:00Z', 100, 90);   // 20:00 NY del dia 2
  push('2026-02-03T03:00:00Z', 110, 95);   // 22:00 NY del dia 2
  push('2026-02-03T05:00:00Z', 105, 80);   // 00:00 NY del dia 3 -> sigue siendo del 2

  // ASIA del 3 de febrero, para que haya dos y se vea que NO se mezclan.
  push('2026-02-04T01:00:00Z', 200, 190);
  push('2026-02-04T03:00:00Z', 210, 195);

  const s = construirSesiones(barras);
  const asia = s['ASIA'];

  check('las velas de las 20:00, 22:00 y 00:00 forman UNA sesion', asia.length === 2, `${asia.length} sesiones`);
  check('  y el rango va de 110 a 80 = 30', asia[0] && Math.abs(asia[0].rango - 30) < 1e-9, String(asia[0]?.rango));
  check('  la medianoche NO abrio una sesion nueva del dia siguiente',
    asia[0]?.dia === 20260202, String(asia[0]?.dia));
  check('  la del dia siguiente va aparte', asia[1] && Math.abs(asia[1].rango - 20) < 1e-9, String(asia[1]?.rango));

  // Y que esas velas no se cuelen en LONDON, que no cruza medianoche.
  check('ninguna de esas velas cae en LONDON', s['LONDON'].length === 0, `${s['LONDON'].length}`);
}

// --- 3. Una vela suelta no es una sesion ----------------------------------
{
  const barras = [{ ms: Date.parse('2026-02-03T01:00:00Z'), alto: 100, bajo: 90 }];
  check('una sola vela no cuenta como sesion', construirSesiones(barras)['ASIA'].length === 0);
}

// --- 4. EL WALK-FORWARD NO MIRA LA SESION QUE EVALUA ----------------------
// Es lo unico que hace honesta la medicion, asi que se comprueba aparte:
// si la ultima sesion es absurda, NO puede mejorar su propia estimacion.
{
  const rangos = Array.from({ length: 30 }, (_, i) => ({ dia: i, rango: 100 }));
  const limpio = walkForward(rangos, 10);
  check('con todo igual, el error es cero', limpio.errorMediano === 0, String(limpio.errorMediano));

  // Una sesion enorme al final. Si el estimador se mirara a si mismo, la
  // acertaria. Se comprueba en el P90 y no en la mediana: con 19 casos
  // perfectos de 20, la MEDIANA del error es cero aunque el ultimo falle por
  // el cuadruple. Esa ceguera de la mediana es la razon de que el informe
  // saque tambien P90 y porcentaje de muy desviadas.
  const conPico = rangos.map((r, i) => (i === 29 ? { ...r, rango: 500 } : r));
  const sucio = walkForward(conPico, 10);
  // Se comprueba en "malas": un unico caso entre veinte es el 5%, y NI la
  // mediana NI el P90 pueden ver una cola del 5%. Que el P90 tampoco la vea
  // aqui no es un fallo, es el recordatorio de que un percentil alto sobre
  // pocos casos sigue siendo ciego -- por eso el informe saca las tres.
  check('una sesion rara NO se predice a si misma', sucio.malas > 0, `${sucio.malas?.toFixed(0)}% muy desviadas`);
  check('  la mediana no la ve', sucio.errorMediano === 0, String(sucio.errorMediano));
  check('  y con 20 casos el P90 tampoco', sucio.errorP90 === 0, String(sucio.errorP90));
  check('  se evaluan 20 casos, no 30', sucio.casos === 20, String(sucio.casos));
}

// --- 5. Con una respuesta conocida, sale esa respuesta --------------------
// Cambio de regimen a mitad: 100 la primera mitad, 300 la segunda. Una
// ventana CORTA se adapta en cinco sesiones; una larga arrastra el regimen
// viejo durante ochenta. Se mide en "muy desviadas", que es donde se ve.
{
  const rangos = Array.from({ length: 200 }, (_, i) => ({ dia: i, rango: i < 100 ? 100 : 300 }));
  const corta = walkForward(rangos, 5);
  const larga = walkForward(rangos, 80);
  check('con un cambio de regimen, la corta se recupera antes',
    corta.malas < larga.malas,
    `corta ${corta.malas.toFixed(0)}% de sesiones muy desviadas vs larga ${larga.malas.toFixed(0)}%`);
}

// --- 6. Y al reves: con ruido puro, la ventana larga gana ------------------
// Sin regimen que seguir, lo unico que queda es promediar ruido, y mas datos
// promedian mejor. Las dos pruebas juntas dicen que la medicion distingue las
// dos fuerzas, que es justo lo que hace falta para contestar la pregunta.
{
  let semilla = 42;
  const aleatorio = () => (semilla = (semilla * 1103515245 + 12345) % 2147483648) / 2147483648;
  const rangos = Array.from({ length: 400 }, (_, i) => ({ dia: i, rango: 200 * Math.exp(0.4 * (aleatorio() - 0.5) * 3.46) }));
  const corta = walkForward(rangos, 5);
  const larga = walkForward(rangos, 160);
  check('con ruido sin regimen, la ventana larga gana',
    larga.errorMediano < corta.errorMediano,
    `larga ${larga.errorMediano.toFixed(1)}% vs corta ${corta.errorMediano.toFixed(1)}%`);
}

console.log(`\n${ok} OK / ${fallo} FALLO`);
if (fallo > 0) process.exitCode = 1;
