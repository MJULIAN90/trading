/**
 * Comprobacion de identidad de contratos y alias para el historial.
 *
 *   npx tsx scripts/prueba-contratos.ts
 *
 * El caso que motiva la prueba: una operacion de Quantower puede venir como
 * `F.US.MNQH27`, `MNQH27` o `/MNQH27:XCME`, mientras las velas se guardaron
 * bajo otro de esos nombres. El historial tiene que encontrar la serie del
 * MISMO contrato sin mezclar contratos ni fusionar dos fuentes a ciegas.
 *
 * Escribe en una base temporal, nunca en la tuya.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.JOURNAL_DB = join(mkdtempSync(join(tmpdir(), 'tj-contratos-')), 'prueba.db');

const { db } = await import('../src/db/index.js');
const { refreshBars } = await import('../src/domain/bars.js');
const { parseContract, instrumentRoot, instrumentOf, canonicalSymbol } = await import('../src/domain/instruments.js');
const { syncContractCatalog, canonicalizeStoredSymbols } = await import('../src/domain/contractCatalog.js');
const { resolveBarsSymbol, resolveBarsSymbolAround, contractIdOf } = await import('../src/domain/contracts.js');
const { replay } = await import('../src/domain/replay.js');
const { excursionOf } = await import('../src/domain/excursion.js');
const { simular } = await import('../src/domain/scalper.js');

let ok = 0;
let fallos = 0;

function check(titulo: string, cond: boolean, detalle = '') {
  if (cond) {
    ok++;
    console.log(`OK    ${titulo}${detalle ? ' -- ' + detalle : ''}`);
  } else {
    fallos++;
    console.log(`FALLO ${titulo}${detalle ? ' -- ' + detalle : ''}`);
  }
}

const d = db();
const insertBar = d.prepare(
  'INSERT INTO bars (symbol, ts, o, h, l, c) VALUES (?, ?, ?, ?, ?, ?)',
);
let barId = 0;

function meterVelas(symbol: string, from: number, count: number, price = 100) {
  for (let i = 0; i < count; i++) {
    const p = price + i * 0.01;
    insertBar.run(symbol, from + i * 60_000, p, p + 2, p - 1, p + 0.25);
    barId++;
  }
}

let opId = 0;
const insertOp = d.prepare(
  `INSERT INTO operations
     (symbol, opened_at, closed_at, direction, entry_price, exit_price, max_quantity,
      fills_count, gross_pnl, duration_sec, session, market_hour, is_real,
      account_id, first_fill_id, last_fill_id)
   VALUES (?, ?, ?, 'LONG', ?, ?, 1, 2, ?, ?, 'ASIA', 21, 1, 'PRUEBA', ?, ?)`,
);

function meterOperacion(symbol: string, openedAt: number, closedAt: number, entry = 100, exit = 101) {
  opId++;
  insertOp.run(
    symbol,
    openedAt,
    closedAt,
    entry,
    exit,
    (exit - entry) * 2,
    Math.round((closedAt - openedAt) / 1000),
    `prueba-fill-${opId}-a`,
    `prueba-fill-${opId}-b`,
  );
  return Number((d.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id);
}

console.log('\n--- 1. identidad del contrato ---\n');

const formatos = [
  ['/MNQH27:XCME', 'MNQH27', 'MNQ', 'H27'],
  ['F.US.MNQH27', 'MNQH27', 'MNQ', 'H27'],
  ['MNQH27', 'MNQH27', 'MNQ', 'H27'],
  ['/MNQZ26:XCME', 'MNQZ26', 'MNQ', 'Z26'],
  ['MNQZ26', 'MNQZ26', 'MNQ', 'Z26'],
  ['F.US.MNQZ26', 'MNQZ26', 'MNQ', 'Z26'],
  ['MESZ26', 'MESZ26', 'MES', 'Z26'],
  ['/NQZ26:XCME', 'NQZ26', 'NQ', 'Z26'],
  ['/MNQZ27:XCME', 'MNQZ27', 'MNQ', 'Z27'],
] as const;

for (const [symbol, contractId, root, expiry] of formatos) {
  const p = parseContract(symbol);
  check(
    `${symbol} -> ${contractId}`,
    p?.contractId === contractId && p?.root === root && p?.expiry === expiry,
    JSON.stringify(p),
  );
  check(`${symbol} conserva la raiz ${root}`, instrumentRoot(symbol) === root, instrumentRoot(symbol));
}

check('instrumentOf sigue reconociendo MNQ', instrumentOf('/MNQH27:XCME')?.pointValue === 2);
check('sin vencimiento no se inventa contrato', parseContract('MNQ') === null);
check('un ticker sin vencimiento no es contrato', parseContract('AAPL') === null);
check('no acepta anos de mas de dos digitos', parseContract('MNQZ2026') === null);
check('contractIdOf(MNQ) es null', contractIdOf('MNQ') === null);
check('contractIdOf(/MNQH27:XCME) es MNQH27', contractIdOf('/MNQH27:XCME') === 'MNQH27');

for (const [symbol, contractId] of formatos) {
  check(
    `canonicalSymbol(${symbol}) = ${contractId}`,
    canonicalSymbol(symbol) === contractId,
    canonicalSymbol(symbol),
  );
}
check('canonicalSymbol deja AAPL igual', canonicalSymbol('AAPL') === 'AAPL');
check('canonicalSymbol separa micro y mini', canonicalSymbol('/MNQZ26:XCME') !== canonicalSymbol('/NQZ26:XCME'));

console.log('\n--- 2. alias y replay entre formatos ---\n');

const T0 = Date.UTC(2026, 11, 17, 2, 0, 0);
meterVelas('/MNQH27:XCME', T0, 30);
const opH27 = meterOperacion('F.US.MNQH27', T0 + 5 * 60_000, T0 + 15 * 60_000, 100.05, 101);

// El exacto (MNQH27) no tiene velas; el resolver debe descubrir el alias.
const resueltoH27 = resolveBarsSymbol('F.US.MNQH27', T0, T0 + 30 * 60_000);
check('F.US.MNQH27 resuelve a /MNQH27:XCME', resueltoH27 === '/MNQH27:XCME', resueltoH27);
check(
  'resolveBarsSymbolAround tambien encuentra el alias',
  resolveBarsSymbolAround('MNQH27', T0 + 10 * 60_000) === '/MNQH27:XCME',
  resolveBarsSymbolAround('MNQH27', T0 + 10 * 60_000),
);

const catalogo = d
  .prepare('SELECT contract_id, root, expiry FROM contracts ORDER BY contract_id')
  .all() as Array<{ contract_id: string; root: string; expiry: string }>;
check(
  'el catalogo tiene MNQH27 con su raiz y vencimiento',
  catalogo.some((c) => c.contract_id === 'MNQH27' && c.root === 'MNQ' && c.expiry === 'H27'),
  JSON.stringify(catalogo),
);

const aliasH27 = d
  .prepare("SELECT symbol FROM contract_symbols WHERE contract_id = 'MNQH27' ORDER BY symbol")
  .all() as Array<{ symbol: string }>;
check(
  'MNQH27 agrupa los dos formatos vistos',
  aliasH27.some((a) => a.symbol === '/MNQH27:XCME') && aliasH27.some((a) => a.symbol === 'F.US.MNQH27'),
  aliasH27.map((a) => a.symbol).join(', '),
);

const rep = replay(opH27, 5, 5, 1);
check('replay encuentra velas por alias', rep !== null && rep.bars.length > 0, `${rep?.bars.length ?? 0} velas`);
check('replay informa el simbolo de la serie usada', rep?.symbol === '/MNQH27:XCME', rep?.symbol);
check('la operacion conserva su simbolo original', rep?.operation.symbol === 'F.US.MNQH27');
check('el replay no rompe tendencia/patron/estadistica', rep !== null && rep.trend !== undefined && rep.pattern !== undefined);

const opParaExcursion = d.prepare('SELECT * FROM operations WHERE id = ?').get(opH27) as any;
const ex = excursionOf(opParaExcursion);
check('la excursion tambien usa el alias', ex.bars > 0 && ex.mae !== null && ex.mfe !== null, JSON.stringify(ex));

const resultadoFijo = simular(opParaExcursion, { target: 2, stop: 8, horizonMin: 30 });
check('el simulador de salida fija encuentra velas por alias', resultadoFijo !== 'sin_velas', resultadoFijo);

console.log('\n--- 3. exacto primero y alias como respaldo ---\n');

const T1 = T0 + 10 * 86_400_000;
meterVelas('MNQZ26', T1, 3, 200);
meterVelas('/MNQZ26:XCME', T1, 12, 200);

const resueltoExacto = resolveBarsSymbol('F.US.MNQZ26', T1, T1 + 12 * 60_000);
check('si el simbolo exacto tiene velas, manda el exacto', resueltoExacto === 'MNQZ26', resueltoExacto);

const resueltoOtroFormato = resolveBarsSymbol('/MNQZ26:XCME', T1, T1 + 12 * 60_000);
check('cualquier formato de MNQZ26 usa el nombre canonico', resueltoOtroFormato === 'MNQZ26', resueltoOtroFormato);

const T2 = T1 + 86_400_000;
meterVelas('/MNQZ26:XCME', T2, 6, 201);
const resueltoRespaldo = resolveBarsSymbol('F.US.MNQZ26', T2, T2 + 6 * 60_000);
check('si el exacto no cubre la ventana, cae al alias con velas', resueltoRespaldo === '/MNQZ26:XCME', resueltoRespaldo);

syncContractCatalog(d);
const q = (sql: string) => d.prepare(sql).all() as Array<{ symbol?: string; n?: number; contract_id?: string }>;
const contratos = q("SELECT contract_id, COUNT(*) AS n FROM contract_symbols GROUP BY contract_id ORDER BY contract_id");
check('MNQH27 y MNQZ26 quedan como contratos separados', contratos.some((c) => c.contract_id === 'MNQH27') && contratos.some((c) => c.contract_id === 'MNQZ26'));
check('MNQZ26 agrupa sus formatos sin mezclarse con H27', (contratos.find((c) => c.contract_id === 'MNQZ26')?.n ?? 0) >= 2);

console.log('\n--- 4. simbolos ajenos al catalogo ---\n');
check('un simbolo sin vencimiento se resuelve a si mismo', resolveBarsSymbol('AAPL', T1, T1 + 60_000) === 'AAPL');
check('un contrato desconocido no rompe nada', resolveBarsSymbol('MNQZ99', T1, T1 + 60_000) === 'MNQZ99');

console.log('\n--- 5. consolidacion canonica sin pisar fechas ---\n');
{
  const T3 = T2 + 10 * 86_400_000;
  // Dos fuentes del mismo contrato: el canonico ya tiene una vela y el alias
  // trae un duplicado en la misma fecha (NO debe pisarlo) y una fecha nueva.
  insertBar.run('MNQZ26', T3, 111, 112, 110, 111.5);
  insertBar.run('/MNQZ26:XCME', T3, 999, 1000, 998, 999.5);
  insertBar.run('/MNQZ26:XCME', T3 + 60_000, 222, 223, 221, 222.5);
  // El mini comparte vencimiento, pero es otro contrato: no puede mezclarse.
  insertBar.run('NQZ26', T3, 555, 556, 554, 555.5);
  insertBar.run('/NQZ26:XCME', T3, 777, 778, 776, 777.5);
  insertBar.run('/NQZ26:XCME', T3 + 60_000, 666, 667, 665, 666.5);

  const opCanon = meterOperacion('F.US.MNQZ26', T3, T3 + 30_000, 100, 101);

  const insertFill = d.prepare(
    `INSERT INTO fills (trade_id, symbol, account_id, ts, price, quantity, side)
     VALUES (?, ?, 'PRUEBA', ?, ?, 1, 0)`,
  );
  insertFill.run('prueba-fill-canon', '/MNQZ26:XCME', T3, 100);
  insertFill.run('prueba-fill-nq', '/NQZ26:XCME', T3, 500);

  const insertSnap = d.prepare(
    'INSERT INTO context_snapshots (ts, symbol, event, payload) VALUES (?, ?, ?, ?)',
  );
  insertSnap.run(T3, 'MNQZ26', 'bar_close', '{"origen":"canonico"}');
  insertSnap.run(T3, '/MNQZ26:XCME', 'bar_close', '{"origen":"alias-duplicado"}');
  insertSnap.run(T3 + 60_000, '/MNQZ26:XCME', 'bar_close', '{"origen":"alias-nuevo"}');
  insertSnap.run(T3, '/NQZ26:XCME', 'bar_close', '{"origen":"mini"}');

  const cambios = canonicalizeStoredSymbols(d);
  syncContractCatalog(d);

  const barra = (symbol: string, ts: number) =>
    d.prepare('SELECT symbol, o FROM bars WHERE symbol = ? AND ts = ?').get(symbol, ts) as
      | { symbol: string; o: number }
      | undefined;

  check('la consolidacion movio filas', cambios > 0, String(cambios));
  check(
    'el duplicado NO pisa la vela canonica ya escrita',
    barra('MNQZ26', T3)?.o === 111,
    String(barra('MNQZ26', T3)?.o),
  );
  check('la fecha nueva del alias pasa al canonico', barra('MNQZ26', T3 + 60_000)?.o === 222);
  check(
    'no quedan velas con el alias',
    (d.prepare("SELECT COUNT(*) AS n FROM bars WHERE symbol LIKE '/%'").get() as { n: number }).n === 0,
  );
  check('MNQZ26 y NQZ26 siguen separados', barra('NQZ26', T3)?.o === 555 && barra('NQZ26', T3 + 60_000)?.o === 666);

  const opRow = d.prepare('SELECT symbol FROM operations WHERE id = ?').get(opCanon) as { symbol: string };
  check('la operacion queda con el contrato canonico', opRow.symbol === 'MNQZ26', opRow.symbol);
  const fillRow = d.prepare("SELECT symbol FROM fills WHERE trade_id = 'prueba-fill-canon'").get() as { symbol: string };
  const fillNq = d.prepare("SELECT symbol FROM fills WHERE trade_id = 'prueba-fill-nq'").get() as { symbol: string };
  check('y los fills tambien, sin cruzar raices', fillRow.symbol === 'MNQZ26' && fillNq.symbol === 'NQZ26');

  const snap = (ts: number, symbol: string) =>
    d.prepare('SELECT payload FROM context_snapshots WHERE ts = ? AND symbol = ?').get(ts, symbol) as
      | { payload: string }
      | undefined;
  check(
    'el crudo duplicado no pisa el canonico',
    snap(T3, 'MNQZ26')?.payload === '{"origen":"canonico"}',
    snap(T3, 'MNQZ26')?.payload,
  );
  check('la fecha nueva del crudo pasa al canonico', snap(T3 + 60_000, 'MNQZ26')?.payload === '{"origen":"alias-nuevo"}');
  check('el crudo de NQ queda en NQZ26', snap(T3, 'NQZ26')?.payload === '{"origen":"mini"}');

  const aliasDespues = d
    .prepare("SELECT symbol, contract_id FROM contract_symbols WHERE symbol IN ('/MNQZ26:XCME', '/NQZ26:XCME') ORDER BY symbol")
    .all() as Array<{ symbol: string; contract_id: string }>;
  check(
    'el catalogo conserva los alias originales y su contrato',
    aliasDespues.find((a) => a.symbol === '/MNQZ26:XCME')?.contract_id === 'MNQZ26' &&
      aliasDespues.find((a) => a.symbol === '/NQZ26:XCME')?.contract_id === 'NQZ26',
  );

  const aliasH27Op = d.prepare("SELECT symbol FROM operations WHERE id = ?").get(opH27) as { symbol: string } | undefined;
  check('las operaciones viejas tambien pasan al canonico', aliasH27Op?.symbol === 'MNQH27', aliasH27Op?.symbol);

  // La ingesta de velas tambien guarda canonico y no pisa lo ya escrito.
  const maxId = (d.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM context_snapshots').get() as { m: number }).m;
  d.prepare(
    "INSERT INTO meta (key, value) VALUES ('bars_cursor_id', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  ).run(String(maxId));

  const T4 = T3 + 86_400_000;
  insertBar.run('MNQH27', T4, 100, 101, 99, 100.5);
  const snapIngesta = d.prepare(
    'INSERT INTO context_snapshots (ts, symbol, event, payload) VALUES (?, ?, ?, ?)',
  );
  snapIngesta.run(T4, '/MNQH27:XCME', 'bar_close', JSON.stringify({ bar: { o: 999, h: 1000, l: 998, c: 999.5, tickSize: 0.25 } }));
  snapIngesta.run(T4 + 60_000, '/MNQH27:XCME', 'bar_close', JSON.stringify({ bar: { o: 101, h: 102, l: 100, c: 101.5, tickSize: 0.25 } }));

  const recien = refreshBars();
  check('refreshBars guarda la vela nueva bajo el canonico', barra('MNQH27', T4 + 60_000)?.o === 101, String(recien.written));
  check('refreshBars NO pisa la fecha ya escrita', barra('MNQH27', T4)?.o === 100, String(barra('MNQH27', T4)?.o));
  check(
    'refreshBars no deja la vela con el simbolo de la fuente',
    (d.prepare("SELECT COUNT(*) AS n FROM bars WHERE symbol = '/MNQH27:XCME'").get() as { n: number }).n === 0,
  );
}

console.log(`\n${ok} OK, ${fallos} fallos`);
if (fallos > 0) process.exitCode = 1;
