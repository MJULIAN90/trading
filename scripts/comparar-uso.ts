/**
 * Por que el "uso" del diario no da lo mismo que el de KillZones.
 *
 *   npx tsx scripts/comparar-uso.ts
 *
 * ------------------------------------------------------------------------
 * LAS DOS CIFRAS SE CALCULAN IGUAL
 * ------------------------------------------------------------------------
 *
 * KillZones (ComputeStats):   uso = recorrido de hoy / P50Range
 * El diario (vistaAperturas): uso = recorrido de hoy / mediana
 *
 * Misma formula y misma mediana. Lo que cambia es SOBRE QUE SESIONES se
 * saca esa mediana:
 *
 *   KillZones -> symbol.GetHistory(MIN15, hoy - StatsHistoryDays, hoy)
 *                con StatsHistoryDays = 90 y tope StatsLookback = 500.
 *                Es historia del broker: estan TODAS las sesiones.
 *
 *   El diario -> context_snapshots, o sea solo lo que se grabo con
 *                Quantower abierto, y desde que existe la captura.
 *
 * Asi que son dos muestras distintas: una ventana de 90 dias completa
 * contra un ano de dias sueltos. Este script mide cuanto de la diferencia
 * es la ventana y cuanto es que al diario le faltan dias.
 */
import { vistaAperturas, FILAS } from '../src/domain/aperturas.js';

const DIAS_KILLZONES = 90; // StatsHistoryDays del indicador

function hace(dias: number): string {
  const d = new Date(Date.now() - dias * 86_400_000);
  return d.toISOString().slice(0, 10);
}

const todo = vistaAperturas();
const corto = vistaAperturas(hace(DIAS_KILLZONES));
const tick = todo.tickSize;

console.log(`\ntick = ${tick} puntos\n`);
console.log(`ventana larga : ${todo.desde} a ${todo.hasta}`);
console.log(`ventana corta : ${corto.desde} a ${corto.hasta}  (los ${DIAS_KILLZONES} dias de KillZones)\n`);

const cab = ['sesion', 'dias largo', 'normal largo', 'dias 90d', 'normal 90d', 'normal 90d', 'razon'];
console.log(
  cab[0]!.padEnd(10) +
    cab[1]!.padStart(11) +
    cab[2]!.padStart(14) +
    cab[3]!.padStart(10) +
    cab[4]!.padStart(13) +
    cab[5]!.padStart(13) +
    cab[6]!.padStart(8),
);
console.log(''.padEnd(10) + ''.padStart(11) + '(ticks)'.padStart(14) + ''.padStart(10) + '(ticks)'.padStart(13) + '(puntos)'.padStart(13) + ''.padStart(8));
console.log('-'.repeat(79));

for (const nombre of FILAS) {
  const a = todo.resumen.find((r) => r.nombre === nombre);
  const b = corto.resumen.find((r) => r.nombre === nombre);
  if (!a || !b) continue;

  const razon = a.mediana && b.mediana ? (b.mediana / a.mediana).toFixed(2) + 'x' : '—';

  console.log(
    nombre.padEnd(10) +
      String(a.dias).padStart(11) +
      String(a.mediana ?? '—').padStart(14) +
      String(b.dias).padStart(10) +
      String(b.mediana ?? '—').padStart(13) +
      (b.mediana === null ? '—' : (b.mediana * tick).toFixed(1)).padStart(13) +
      razon.padStart(8),
  );
}

console.log(`
Como se lee:

  "normal 90d (puntos)" es lo que tendria que parecerse a la "Sesion tipica
  (mediana)" que sale en el globo del indicador al pasar el raton por la
  celda Uso. Si se parecen, la unica diferencia era la ventana de tiempo.

  Si siguen lejos, lo que falla es la MUESTRA: mira "dias 90d". El
  indicador cuenta todas las sesiones de esos 90 dias (unas 62 de bolsa);
  si el diario tiene bastantes menos, es que faltan dias grabados y la
  mediana sale de otro conjunto de dias, no del mismo.
`);
