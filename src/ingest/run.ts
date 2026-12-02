import { CONTEXT_DIR, JOURNAL_DB, findQuantowerTradesDbs } from '../config.js';
import { refreshBars } from '../domain/bars.js';
import { ingestCalendar } from './calendar.js';
import { ingestContextLog } from './context.js';
import { ingestQuantower } from './quantower.js';

/**
 * Punto de entrada de la ingesta: npm run ingest
 *
 * Es idempotente a proposito. Se puede lanzar las veces que haga falta, o
 * dejarlo en una tarea programada, sin duplicar nada: los fills se identifican
 * por su trade_id y las operaciones por el fill que las abre.
 */
async function main() {
  console.log(`base del diario: ${JOURNAL_DB}`);

  // Las dos fuentes son independientes: que falte una no es motivo para
  // saltarse la otra. El contexto se graba aunque Quantower no este instalado
  // en esta maquina, por ejemplo al analizar datos copiados de otro sitio.
  const tradesDbs = findQuantowerTradesDbs();
  if (tradesDbs.length > 0) {
    for (const tradesDb of tradesDbs) {
      console.log(`operaciones de Quantower: ${tradesDb}`);
      const trades = ingestQuantower(tradesDb);
      console.log(
        `  fills: ${trades.fillsRead} leidos, ${trades.fillsNew} nuevos   |   ` +
          `operaciones: ${trades.operations} reconstruidas, ${trades.operationsNew} nuevas`,
      );
      if (trades.operationsUpdated > 0 || trades.operationsRemoved > 0) {
        console.log(
          `  corregidas por ejecuciones que llegaron tarde: ${trades.operationsUpdated} actualizadas, ` +
            `${trades.operationsRemoved} borradas`,
        );
      }
      if (trades.operationsOrphanKept > 0) {
        console.log(
          `  OJO: ${trades.operationsOrphanKept} operaciones ya no cuadran con ningun ciclo pero tienen notas ` +
            `o etiquetas; se conservan, revisalas a mano`,
        );
      }
      if (trades.repriced > 0) {
        console.log(`  PnL recalculado desde los precios en ${trades.repriced} operaciones`);
      }
    }
  } else {
    console.log('operaciones de Quantower: no se encontro user-trades.db');
    console.log('  (configura QUANTOWER_ROOT o QUANTOWER_TRADES_DB si deberia estar ahi)');
  }

  console.log(`contexto de los indicadores: ${CONTEXT_DIR}`);
  const ctx = await ingestContextLog();
  if (ctx.files === 0) {
    console.log('  (sin ficheros todavia: activa "Guardar contexto para el diario" en j_Flujo)');
  } else {
    console.log(`  ${ctx.files} ficheros, ${ctx.read} lineas leidas, ${ctx.added} nuevas, ${ctx.bad} descartadas`);
  }

  // Las velas se derivan del JSON crudo a columnas tipadas. Va al final porque
  // depende de que el contexto ya este ingerido.
  const bars = refreshBars();
  console.log(`velas derivadas: ${bars.written} escritas de ${bars.scanned} snapshots revisados`);

  const cal = ingestCalendar();
  if (cal.files === 0) {
    console.log(`calendario economico: sin ficheros en ${cal.dir}`);
    console.log('  (exporta el calendario en .ics o .csv y dejalo ahi)');
  } else {
    console.log(`calendario economico: ${cal.files} ficheros, ${cal.read} eventos, ${cal.added} nuevos`);
    if (cal.floating > 0) {
      console.log(`  aviso: ${cal.floating} eventos del ICS sin zona horaria, tomados como UTC`);
    }
    // Lo que se ha saltado y lo que se ha quitado se dice SIEMPRE, aunque sea
    // ruido en la salida. Un fichero que se ignora en silencio es peor que uno
    // que da error: el usuario cree que lo importo.
    if (cal.plantillas.length > 0) {
      console.log(`  ${cal.plantillas.join(', ')}: fichero de ejemplo, no se importa`);
    }
    if (cal.finDeSemana > 0) {
      console.log(`  ${cal.finDeSemana} eventos descartados por caer en fin de semana (revisa la fecha o la zona en el fichero)`);
    }
    if (cal.limpiadas > 0) {
      console.log(`  ${cal.limpiadas} eventos inventados borrados de la base`);
    }
    for (const f of cal.soloCatalogo) {
      console.log(`  ${f}: trae ${cal.named} NOMBRES de evento pero ninguna fecha.`);
      console.log('    Es la mitad del calendario de Investing que no lleva datos: sin las');
      console.log('    ocurrencias no hay prevision ni dato real, y la pestana Reaccion no');
      console.log('    puede decir si un dato es bueno o malo para el Nasdaq.');
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
