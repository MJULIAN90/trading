/**
 * Comprobacion del motor de backtest.
 *
 *   npx tsx scripts/prueba-backtest.ts
 *
 * Escribe en una base temporal. Comprueba lo que es facil equivocar y deja
 * todo lo demas sin tocar: la senal usa la vela cerrada, se entra en la
 * apertura siguiente, el stop y el objetivo se resuelven con velas nativas y
 * los limites de la regla frenan las senales posteriores.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.JOURNAL_DB = join(mkdtempSync(join(tmpdir(), 'tj-backtest-')), 'prueba.db');

const { db } = await import('../src/db/index.js');
const { runBacktest, backtestCandles } = await import('../src/domain/backtest.js');
const { runBacktestLeaderboard } = await import('../src/domain/backtestLeaderboard.js');

let fallos = 0;
function check(nombre: string, cond: boolean, extra = '') {
  console.log(`${cond ? 'OK  ' : 'FALLO'} ${nombre}${extra ? ' - ' + extra : ''}`);
  if (!cond) {
    fallos++;
    process.exitCode = 1;
  }
}

const d = db();
const insert = d.prepare(
  'INSERT INTO bars (symbol, ts, o, h, l, c, delta, buy, sell) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
);

/** Epoch UTC de una hora de Nueva York en diciembre (EST, UTC-5). */
function ny(day: number, hour: number, minute = 0): number {
  return Date.UTC(2026, 11, day, hour + 5, minute, 0);
}

/**
 * Velas de un minuto dentro de un cubo de 5 m. Sin `minutos` se repite la
 * misma vela en los cinco minutos: basta para que el cubo sea completo y para
 * probar un toque de stop u objetivo. `volumen` es el volumen total del cubo
 * (comprado + vendido), repartido por igual entre sus cinco velas nativas.
 */
function bucket(
  symbol: string,
  ts: number,
  o: number,
  h: number,
  l: number,
  c: number,
  minutos: Array<[number, number, number, number]> | null = null,
  volumen: number | null = null,
) {
  const buy = volumen === null ? null : volumen / 10;
  const sell = volumen === null ? null : volumen / 10;
  if (minutos) {
    minutos.forEach(([mo, mh, ml, mc], i) => {
      insert.run(symbol, ts + i * 60_000, mo, mh, ml, mc, null, buy, sell);
    });
    return;
  }
  for (let i = 0; i < 5; i++) {
    insert.run(symbol, ts + i * 60_000, o, h, l, c, null, buy, sell);
  }
}

const SYM = 'MNQZ26';

// --- Escenario 1: tres bajistas en Asia, entrada siguiente y objetivo ------
{
  const day = 15;
  bucket(SYM, ny(day, 20, 0), 101, 101.1, 100.4, 100.5);
  bucket(SYM, ny(day, 20, 5), 100.5, 100.6, 99.9, 100);
  bucket(SYM, ny(day, 20, 10), 100, 100.1, 99.4, 99.5);
  // Entrada 20:15 en la apertura de esta vela. Objetivo short a 10 ticks
  // (2,5 puntos) desde 99,5 = 97,0. El minimo 96,5 lo toca.
  bucket(SYM, ny(day, 20, 15), 99.5, 99.6, 96.5, 97, [
    [99.5, 99.6, 98.8, 99.0],
    [99.0, 99.1, 97.4, 97.6],
    [97.6, 97.8, 96.5, 97.0],
    [97.0, 97.1, 96.8, 97.0],
    [97.0, 97.2, 96.9, 97.0],
  ]);

  const r = runBacktest(SYM, {
    from: '2026-12-16',
    to: '2026-12-16',
    session: 'ASIA',
    fromTime: '20:00',
    toTime: '21:00',
    direction: 'SHORT',
    pattern: 'tres_bajistas',
    target: '10',
    stop: '20',
    hold: '30',
    commission: '2',
  });

  check('escenario 1: una senal y una operacion', r.summary.signals === 1 && r.trades.length === 1, JSON.stringify({ signals: r.summary.signals, trades: r.trades.length, skipped: r.skipped }));
  const t = r.trades[0];
  check('escenario 1: entra en la apertura de la vela siguiente', t?.entryTs === ny(day, 20, 15), String(t?.entryTs));
  check('escenario 1: sale por objetivo a 97,0', t?.exitReason === 'objetivo' && t.exitPrice === 97, JSON.stringify({ reason: t?.exitReason, exit: t?.exitPrice }));
  check('escenario 1: bruto 5,00 y neto 3,00', t?.grossPnl === 5 && t.netPnl === 3 && t.netTicks === 6, JSON.stringify({ gross: t?.grossPnl, net: t?.netPnl, netTicks: t?.netTicks }));
  check('escenario 1: no ambigua', t?.ambiguous === false);

  // Filtro horario: la misma senal queda fuera si la ventana empieza a las 21.
  const fuera = runBacktest(SYM, {
    from: '2026-12-16',
    to: '2026-12-16',
    session: 'ASIA',
    fromTime: '21:00',
    toTime: '22:00',
    direction: 'SHORT',
    pattern: 'tres_bajistas',
    target: '10',
    stop: '20',
    hold: '30',
    commission: '2',
  });
  check('escenario 1: el filtro horario descarta la entrada', fuera.trades.length === 0 && fuera.summary.signals === 0);
}

// --- Escenario 2: objetivo y stop en la misma vela nativa -------------------
{
  const day = 16;
  bucket(SYM, ny(day, 20, 0), 101, 101.1, 100.4, 100.5);
  bucket(SYM, ny(day, 20, 5), 100.5, 100.6, 99.9, 100);
  bucket(SYM, ny(day, 20, 10), 100, 100.1, 99.4, 99.5);
  // Vela nativa amplia: maximo 105 y minimo 95. Con entrada short a 100 y
  // objetivo/stop de 10 ticks, toca los dos (102,5 y 97,5). Manda el stop.
  bucket(SYM, ny(day, 20, 15), 100, 105, 95, 99);

  const r = runBacktest(SYM, {
    from: '2026-12-17',
    to: '2026-12-17',
    session: 'ASIA',
    fromTime: '20:00',
    toTime: '21:00',
    direction: 'SHORT',
    pattern: 'tres_bajistas',
    target: '10',
    stop: '10',
    hold: '30',
    commission: '2',
  });

  const t = r.trades[0];
  check('escenario 2: una operacion', r.trades.length === 1, String(r.trades.length));
  check('escenario 2: manda el stop y se marca ambigua', t?.exitReason === 'stop' && t.ambiguous === true && t.exitPrice === 102.5, JSON.stringify({ reason: t?.exitReason, amb: t?.ambiguous, exit: t?.exitPrice }));
  check('escenario 2: neto -7,00 a un contrato', t?.grossPnl === -5 && t.netPnl === -7, JSON.stringify({ gross: t?.grossPnl, net: t?.netPnl }));
}

// --- Escenario 3: el tope de operaciones por sesion frena la reentrada ------
{
  const day = 17;
  bucket(SYM, ny(day, 20, 0), 101, 101.1, 100.4, 100.5);
  bucket(SYM, ny(day, 20, 5), 100.5, 100.6, 99.9, 100);
  bucket(SYM, ny(day, 20, 10), 100, 100.1, 99.4, 99.5);
  // Objetivo corto en la misma vela de entrada. Los cubos siguientes siguen
  // bajistas, asi que el patron vuelve a aparecer en 20:15 y 20:20.
  bucket(SYM, ny(day, 20, 15), 99.5, 99.6, 96.5, 97);
  bucket(SYM, ny(day, 20, 20), 97, 97.1, 96.4, 96.5);
  bucket(SYM, ny(day, 20, 25), 96.5, 96.6, 95.9, 96);
  bucket(SYM, ny(day, 20, 30), 96, 96.1, 95.4, 95.5);

  const r = runBacktest(SYM, {
    from: '2026-12-18',
    to: '2026-12-18',
    session: 'ASIA',
    fromTime: '20:00',
    toTime: '21:00',
    direction: 'SHORT',
    pattern: 'tres_bajistas',
    target: '10',
    stop: '20',
    hold: '30',
    commission: '2',
    maxSession: '1',
  });

  check('escenario 3: solo una operacion por sesion', r.trades.length === 1, JSON.stringify({ trades: r.trades.length, signals: r.summary.signals, skipped: r.skipped }));
  check('escenario 3: las demas senales se descartan por limite', r.summary.signals > 1 && r.skipped.limits > 0, JSON.stringify({ signals: r.summary.signals, limits: r.skipped.limits }));

  const dia = runBacktest(SYM, {
    from: '2026-12-18',
    to: '2026-12-18',
    session: 'ASIA',
    fromTime: '20:00',
    toTime: '21:00',
    direction: 'SHORT',
    pattern: 'tres_bajistas',
    target: '10',
    stop: '20',
    hold: '30',
    commission: '2',
    maxDay: '1',
  });
  check('escenario 3: el tope diario tambien frena', dia.trades.length === 1 && dia.skipped.limits > 0);
}

// --- Escenario 4: el limite de perdida de sesion frena tras el stop ---------
{
  const day = 18;
  bucket(SYM, ny(day, 20, 0), 101, 101.1, 100.4, 100.5);
  bucket(SYM, ny(day, 20, 5), 100.5, 100.6, 99.9, 100);
  bucket(SYM, ny(day, 20, 10), 100, 100.1, 99.4, 99.5);
  // Entrada 20:15, stop en 102,5 (pierde 5 $ brutos, 7 $ netos con comision 2).
  bucket(SYM, ny(day, 20, 15), 100, 105, 95, 99);
  bucket(SYM, ny(day, 20, 20), 99, 99.1, 98.4, 98.5);
  bucket(SYM, ny(day, 20, 25), 98.5, 98.6, 97.9, 98);
  bucket(SYM, ny(day, 20, 30), 98, 98.1, 97.4, 97.5);

  const r = runBacktest(SYM, {
    from: '2026-12-19',
    to: '2026-12-19',
    session: 'ASIA',
    fromTime: '20:00',
    toTime: '21:00',
    direction: 'SHORT',
    pattern: 'tres_bajistas',
    target: '10',
    stop: '10',
    hold: '30',
    commission: '2',
    lossSession: '7',
  });

  check('escenario 4: tras perder 7 $ netos no reentra', r.trades.length === 1, JSON.stringify({ trades: r.trades.length, signals: r.summary.signals, skipped: r.skipped }));
  check('escenario 4: la siguiente senal se descarta por limite', r.skipped.limits > 0, JSON.stringify(r.skipped));
}

// --- Escenario 5: direccion larga, objetivo por arriba --------------------
{
  const day = 19;
  // La vela de 20:00 es la senal (patron sin filtro); se entra a las 20:05.
  bucket(SYM, ny(day, 20, 0), 101, 101.1, 100.4, 100.5);
  // Larga desde 100. Objetivo a 10 ticks = 102,5; maximo 103 lo toca.
  bucket(SYM, ny(day, 20, 5), 100, 103, 99.8, 102);

  const r = runBacktest(SYM, {
    from: '2026-12-20',
    to: '2026-12-20',
    session: 'ASIA',
    fromTime: '20:00',
    toTime: '21:00',
    direction: 'LONG',
    pattern: 'ninguno',
    target: '10',
    stop: '20',
    hold: '30',
    commission: '2',
  });

  const t = r.trades[0];
  check('escenario 5: larga entra en la vela siguiente', r.trades.length === 1 && t?.entryTs === ny(day, 20, 5), JSON.stringify({ trades: r.trades.length, entry: t?.entryTs }));
  check('escenario 5: larga sale por objetivo a 102,5 con neto 3,00', t?.exitReason === 'objetivo' && t.exitPrice === 102.5 && t.netPnl === 3 && t.netTicks === 6, JSON.stringify({ reason: t?.exitReason, exit: t?.exitPrice, net: t?.netPnl }));
}

// --- Escenario 6: filtro de tendencia EMA con el patron --------------------
{
  const day = 20;
  // Diez velas alcistas seguidas para que las EMAs existan y esten girando.
  for (let k = 0; k < 10; k++) {
    const o = 100 + k;
    bucket(SYM, ny(day, 20, k * 5), o, o + 0.4, o - 0.2, o + 0.3);
  }
  // Tres bajistas: la tercera es la senal. El cierre 100 queda por debajo de
  // las EMAs rapidas (3 y 5) y la rapida queda por debajo de la lenta.
  bucket(SYM, ny(day, 20, 50), 109.3, 109.5, 108.2, 108.5);
  bucket(SYM, ny(day, 20, 55), 108.5, 108.6, 107.2, 107.5);
  bucket(SYM, ny(day, 21, 0), 107.5, 107.6, 99.8, 100);
  // Entrada 21:05 a 100; objetivo short a 10 ticks = 97,5.
  bucket(SYM, ny(day, 21, 5), 100, 100.2, 97, 98);

  const base = {
    from: '2026-12-21',
    to: '2026-12-21',
    session: 'ASIA',
    fromTime: '20:00',
    toTime: '21:10',
    direction: 'SHORT',
    pattern: 'tres_bajistas',
    emaFilter: 'alineadas',
    emaFast: '3',
    emaSlow: '5',
    target: '10',
    stop: '20',
    hold: '30',
    commission: '2',
  };

  const r = runBacktest(SYM, base);
  const t = r.trades[0];
  check('escenario 6: el filtro EMA deja pasar el short a favor', r.trades.length === 1 && t?.exitReason === 'objetivo' && t.netPnl === 3, JSON.stringify({ trades: r.trades.length, signals: r.summary.signals, first: t }));

  const contra = runBacktest(SYM, { ...base, direction: 'LONG' });
  check('escenario 6: el filtro EMA descarta el patron contra tendencia', contra.trades.length === 0 && contra.summary.signals === 0, JSON.stringify({ trades: contra.trades.length, signals: contra.summary.signals }));

  const sin = runBacktest(SYM, { ...base, emaFilter: 'ninguno' });
  check('escenario 6: sin filtro EMA el patron si entra', sin.trades.length === 1, JSON.stringify({ trades: sin.trades.length, signals: sin.summary.signals }));
}

// --- Escenario 7: salida a la proxima M5 y filtro de direccion H1 ---------
{
  const day = 21;
  // H1 en curso: abre a 100 a las 20:00 y la senal de las 20:15 cierra en 98,
  // asi que la vela H1 va bajista.
  bucket(SYM, ny(day, 20, 0), 100, 100.2, 99.9, 100.1);
  bucket(SYM, ny(day, 20, 5), 100.1, 100.2, 99.6, 99.7);
  bucket(SYM, ny(day, 20, 10), 99.7, 99.8, 99.1, 99.2);
  bucket(SYM, ny(day, 20, 15), 99.2, 99.3, 97.9, 98);
  // Entrada 20:20 en 98; cierre de esa misma M5 en 96,5. Aunque target/stop
  // sean de 1 tick, el modo siguiente_vela no los usa.
  bucket(SYM, ny(day, 20, 20), 98, 98.2, 96.4, 96.5);

  const base = {
    from: '2026-12-22',
    to: '2026-12-22',
    session: 'ASIA',
    fromTime: '20:00',
    toTime: '20:30',
    direction: 'SHORT',
    pattern: 'tres_bajistas',
    emaFilter: 'ninguno',
    h1Filter: 'a_favor',
    h1Basis: 'en_curso',
    exitMode: 'siguiente_vela',
    target: '1',
    stop: '1',
    hold: '1',
    commission: '2',
  };

  const r = runBacktest(SYM, base);
  const t = r.trades[0];
  check(
    'escenario 7: cierra en el cierre de la M5 siguiente',
    r.trades.length === 1 &&
      t?.exitReason === 'cierre_m5' &&
      t.entryTs === ny(day, 20, 20) &&
      t.exitTs === ny(day, 20, 25) &&
      t.barsHeld === 1,
    JSON.stringify({ trades: r.trades.length, first: t }),
  );
  check(
    'escenario 7: precio de cierre 96,5 y neto 1,00',
    t?.entryPrice === 98 && t.exitPrice === 96.5 && t.grossPnl === 3 && t.netPnl === 1,
    JSON.stringify({ entry: t?.entryPrice, exit: t?.exitPrice, gross: t?.grossPnl, net: t?.netPnl }),
  );
  check(
    'escenario 7: el filtro H1 deja pasar el short con H1 bajista',
    r.summary.signals === 1 && r.summary.ambiguous === 0,
    JSON.stringify({ signals: r.summary.signals, amb: r.summary.ambiguous }),
  );
  const velasEntrada = d
    .prepare('SELECT ts, o, c FROM bars WHERE symbol = ? AND ts >= ? AND ts < ? ORDER BY ts')
    .all(SYM, t!.entryTs, t!.exitTs) as Array<{ ts: number; o: number; c: number }>;
  check(
    'escenario 7: entrada = apertura y salida = cierre de las velas M5 reales',
    velasEntrada.length === 5 &&
      velasEntrada[0]?.ts === t!.entryTs &&
      velasEntrada[0]?.o === t!.entryPrice &&
      velasEntrada[velasEntrada.length - 1]?.c === t!.exitPrice,
    JSON.stringify({ velas: velasEntrada.length, abre: velasEntrada[0]?.o, cierra: velasEntrada.at(-1)?.c, t: { e: t?.entryPrice, x: t?.exitPrice } }),
  );

  const contra = runBacktest(SYM, { ...base, direction: 'LONG' });
  check('escenario 7: el filtro H1 descarta el long con H1 bajista', contra.trades.length === 0 && contra.summary.signals === 0, JSON.stringify({ trades: contra.trades.length, signals: contra.summary.signals }));

  const sin = runBacktest(SYM, { ...base, h1Filter: 'ninguno' });
  check('escenario 7: sin filtro H1 el patron si entra', sin.trades.length === 1, JSON.stringify({ trades: sin.trades.length, signals: sin.summary.signals }));

  const auto = runBacktest(SYM, { ...base, direction: 'H1', h1Filter: 'ninguno' });
  check(
    'escenario 7: direccion automatica H1 elige short con H1 bajista',
    auto.trades.length === 1 && auto.trades[0]?.direction === 'SHORT' && auto.trades[0].netPnl === 1,
    JSON.stringify({ trades: auto.trades.length, dir: auto.trades[0]?.direction, net: auto.trades[0]?.netPnl }),
  );
}

// --- Escenario 8: direccion automatica H1 alcista elige long ----------------
{
  const day = 22;
  bucket(SYM, ny(day, 20, 0), 100, 100.2, 99.8, 99.9);
  bucket(SYM, ny(day, 20, 5), 99.9, 100.6, 99.8, 100.5);
  bucket(SYM, ny(day, 20, 10), 100.5, 101.1, 100.4, 101);
  bucket(SYM, ny(day, 20, 15), 101, 101.6, 100.9, 101.5);
  // Entrada 20:20 en 101,5; cierre de esa M5 en 103,0.
  bucket(SYM, ny(day, 20, 20), 101.5, 103.1, 101.4, 103);

  const r = runBacktest(SYM, {
    from: '2026-12-23',
    to: '2026-12-23',
    session: 'ASIA',
    fromTime: '20:00',
    toTime: '20:30',
    direction: 'H1',
    pattern: 'tres_alcistas',
    emaFilter: 'ninguno',
    h1Filter: 'ninguno',
    h1Basis: 'en_curso',
    exitMode: 'siguiente_vela',
    target: '1',
    stop: '1',
    hold: '1',
    commission: '2',
  });
  const t = r.trades[0];
  check(
    'escenario 8: direccion automatica H1 elige long con H1 alcista',
    r.trades.length === 1 && t?.direction === 'LONG' && t.entryPrice === 101.5 && t.exitPrice === 103 && t.netPnl === 1,
    JSON.stringify({ trades: r.trades.length, first: t }),
  );
}

// --- Escenario 9: velas M5 para el gráfico de una operación ----------------
{
  const pivot = ny(16, 20, 15); // vela de entrada del escenario 2
  const exacta = backtestCandles(SYM, { around: pivot, before: 0, after: 0 });
  check(
    'escenario 9: la ventana exacta devuelve la vela de entrada',
    exacta.bars.length === 1 &&
      exacta.bars[0]?.ts === pivot &&
      exacta.bars[0]?.o === 100 &&
      exacta.bars[0]?.h === 105 &&
      exacta.bars[0]?.l === 95 &&
      exacta.bars[0]?.c === 99,
    JSON.stringify(exacta),
  );

  const ventana = backtestCandles(SYM, {
    around: ny(16, 20, 16), // dentro del mismo cubo de 5 m
    before: 2,
    after: 2,
    emaFast: 3,
    emaSlow: 5,
  });
  check(
    'escenario 9: around dentro de la vela sigue centrando esa misma vela',
    ventana.bars.length === 3 &&
      ventana.bars[0]?.ts === ny(16, 20, 5) &&
      ventana.bars[1]?.ts === ny(16, 20, 10) &&
      ventana.bars[2]?.ts === pivot,
    JSON.stringify(ventana.bars.map((b) => b.ts)),
  );
  const ordenadas = ventana.bars.every((b, i) => i === 0 || b.ts > ventana.bars[i - 1]!.ts);
  check('escenario 9: las velas salen en orden cronológico', ordenadas);
  check(
    'escenario 9: las EMAs se calculan sobre la serie completa y llegan a la ventana',
    ventana.bars.some((b) => b.emaFast !== null) && ventana.bars.some((b) => b.emaSlow !== null),
    JSON.stringify(ventana.bars.map((b) => ({ f: b.emaFast, s: b.emaSlow }))),
  );
  const zj = exacta.zones.jornada;
  check(
    'escenario 9: la zona de jornada al entrar solo usa velas cerradas antes de la entrada',
    zj?.high === 101.1 &&
      zj.low === 99.4 &&
      zj.mid === 100.25 &&
      zj.bars === 15 &&
      zj.volumeBars === 0 &&
      zj.poc === null &&
      zj.label.includes('al entrar'),
    JSON.stringify(zj),
  );
  const zs = exacta.zones.sesion;
  check(
    'escenario 9: la zona de sesion (Asia) al entrar tampoco inventa POC sin volumen',
    zs?.low === 99.4 &&
      zs.high === 101.1 &&
      zs.bars === 15 &&
      zs.poc === null &&
      zs.vah === null &&
      zs.val === null &&
      zs.label.includes('al entrar'),
    JSON.stringify(zs),
  );
  const conOperacion = backtestCandles(SYM, { around: pivot, before: 0, after: 0, exitTs: pivot + 5 * 60_000 });
  const zo = conOperacion.zones.operacion;
  check(
    'escenario 9: la zona de operacion usa las 5 velas nativas entre entrada y salida',
    zo?.bars === 5 && zo.high === 105 && zo.low === 95 && zo.poc === null,
    JSON.stringify(zo),
  );
}

// --- Escenario 10: ranking de variantes -------------------------------------
{
  const r = runBacktestLeaderboard(SYM, { minTrades: 1, top: 5 });
  const netos = r.rows.map((x) => x.netPnl);
  const ordenado = netos.every((v, i) => i === 0 || v <= netos[i - 1]!);
  const rangos = r.rows.every((x, i) => x.rank === i + 1);
  check('escenario 10: el ranking corre las 31 variantes de regla', r.tested === 31, JSON.stringify({ tested: r.tested, ranked: r.ranked }));
  check('escenario 10: devuelve como máximo el top pedido y ordenado por neto', r.rows.length <= 5 && ordenado && rangos, JSON.stringify(netos));
  check('escenario 10: cada fila trae la regla, drawdown y tiempo', r.rows.every((x) => x.name.length > 0 && x.rule.length > 0 && x.maxDrawdown >= 0 && x.avgDurationMin !== undefined));
}

// --- Escenario 11: vela diaria, direccion automatica y patrones a favor -----
{
  // Jornada de mercado 2026-12-27 (tarde del 26): perfil anterior alcista y
  // velas M5 para las pruebas de perfil de volumen.
  bucket(SYM, ny(25, 20, 0), 100, 100, 100, 100, null, 40);
  bucket(SYM, ny(25, 20, 5), 101, 101, 101, 101, null, 20);
  bucket(SYM, ny(25, 20, 10), 102, 102, 102, 102, null, 10);

  bucket(SYM, ny(26, 20, 0), 100.25, 100.6, 100.2, 100.5);
  bucket(SYM, ny(26, 20, 5), 100.5, 101.6, 100.4, 101.5);
  bucket(SYM, ny(26, 20, 10), 101.5, 101.8, 101.3, 101.6);
  bucket(SYM, ny(26, 20, 15), 101.6, 101.7, 101.4, 101.5);

  // Jornada 2026-12-28. La diaria cerrada anterior (jornada 27: 100,25 ->
  // 101,5) es alcista. La jornada actual abre en 200 y mas tarde cae fuerte:
  // sus velas iniciales son bajistas y la diaria en curso arranca bajista.
  bucket(SYM, ny(27, 20, 0), 200, 200.1, 199.4, 199.5);
  bucket(SYM, ny(27, 20, 5), 199.5, 199.6, 198.9, 199);
  bucket(SYM, ny(27, 20, 10), 199, 199.1, 198.4, 198.5);
  bucket(SYM, ny(27, 20, 15), 198.6, 198.8, 198.3, 198.4);
  bucket(SYM, ny(27, 20, 20), 198.6, 199.3, 198.5, 199.2);
  bucket(SYM, ny(27, 20, 25), 199.2, 199.9, 199.1, 199.8);
  bucket(SYM, ny(27, 20, 30), 199.8, 200.6, 199.7, 200.5);
  bucket(SYM, ny(27, 20, 35), 200.5, 200.7, 200.3, 200.6);
  // Ultima vela de la jornada 28: deja la diaria cerrada bajista (200 -> 190,2).
  bucket(SYM, ny(27, 20, 40), 200.6, 200.7, 190, 190.2);

  // Jornada 2026-12-29 con las primeras velas bajistas.
  bucket(SYM, ny(28, 20, 0), 190, 190.2, 189.4, 189.5);
  bucket(SYM, ny(28, 20, 5), 189.5, 189.6, 188.9, 189);
  bucket(SYM, ny(28, 20, 10), 189, 189.1, 188.4, 188.5);
  bucket(SYM, ny(28, 20, 15), 188.5, 188.9, 188.3, 188.7);

  const base = {
    session: 'ASIA',
    emaFilter: 'ninguno',
    exitMode: 'siguiente_vela',
    target: '1',
    stop: '1',
    hold: '1',
    commission: '0',
    slippage: '0',
  };

  const cerradaAlcista = runBacktest(SYM, {
    ...base,
    from: '2026-12-28',
    to: '2026-12-28',
    fromTime: '20:25',
    toTime: '20:35',
    direction: 'DIARIA',
    dailyBasis: 'cerrada',
    pattern: 'tres_a_favor',
  });
  const tc = cerradaAlcista.trades[0];
  check(
    'escenario 11: diaria cerrada alcista busca 3 alcistas y entra long',
    cerradaAlcista.trades.length === 1 &&
      tc?.direction === 'LONG' &&
      tc.signalTs === ny(27, 20, 30) &&
      tc.entryTs === ny(27, 20, 35),
    JSON.stringify({ trades: cerradaAlcista.trades.length, first: tc, signals: cerradaAlcista.summary.signals }),
  );

  const cerradaAlcistaContra = runBacktest(SYM, {
    ...base,
    from: '2026-12-28',
    to: '2026-12-28',
    fromTime: '20:00',
    toTime: '20:15',
    direction: 'DIARIA',
    dailyBasis: 'cerrada',
    pattern: 'tres_a_favor',
  });
  check(
    'escenario 11: con diaria cerrada alcista no acepta tres bajistas a favor',
    cerradaAlcistaContra.trades.length === 0 && cerradaAlcistaContra.summary.signals === 0,
    JSON.stringify({ trades: cerradaAlcistaContra.trades.length, signals: cerradaAlcistaContra.summary.signals }),
  );

  const enCursoBajista = runBacktest(SYM, {
    ...base,
    from: '2026-12-28',
    to: '2026-12-28',
    fromTime: '20:00',
    toTime: '20:15',
    direction: 'DIARIA',
    dailyBasis: 'en_curso',
    pattern: 'tres_a_favor',
  });
  const te = enCursoBajista.trades[0];
  check(
    'escenario 11: diaria en curso bajista busca 3 bajistas y entra short',
    enCursoBajista.trades.length === 1 &&
      te?.direction === 'SHORT' &&
      te.signalTs === ny(27, 20, 10) &&
      te.entryTs === ny(27, 20, 15),
    JSON.stringify({ trades: enCursoBajista.trades.length, first: te, signals: enCursoBajista.summary.signals }),
  );

  const cerradaBajista = runBacktest(SYM, {
    ...base,
    from: '2026-12-29',
    to: '2026-12-29',
    fromTime: '20:00',
    toTime: '20:15',
    direction: 'DIARIA',
    dailyBasis: 'cerrada',
    pattern: 'tres_a_favor',
  });
  const tb = cerradaBajista.trades[0];
  check(
    'escenario 11: diaria cerrada bajista busca 3 bajistas y entra short',
    cerradaBajista.trades.length === 1 &&
      tb?.direction === 'SHORT' &&
      tb.signalTs === ny(28, 20, 10) &&
      tb.entryTs === ny(28, 20, 15),
    JSON.stringify({ trades: cerradaBajista.trades.length, first: tb, signals: cerradaBajista.summary.signals }),
  );

  const filtroContra = runBacktest(SYM, {
    ...base,
    from: '2026-12-29',
    to: '2026-12-29',
    fromTime: '20:00',
    toTime: '20:05',
    direction: 'LONG',
    dailyFilter: 'a_favor',
    dailyBasis: 'cerrada',
    pattern: 'ninguno',
    maxSession: '1',
  });
  check(
    'escenario 11: filtro diario descarta un long con diaria cerrada bajista',
    filtroContra.trades.length === 0 && filtroContra.summary.signals === 0,
    JSON.stringify({ trades: filtroContra.trades.length, signals: filtroContra.summary.signals }),
  );

  const filtroFavor = runBacktest(SYM, {
    ...base,
    from: '2026-12-29',
    to: '2026-12-29',
    fromTime: '20:00',
    toTime: '20:05',
    direction: 'SHORT',
    dailyFilter: 'a_favor',
    dailyBasis: 'cerrada',
    pattern: 'ninguno',
    maxSession: '1',
  });
  const tf = filtroFavor.trades[0];
  check(
    'escenario 11: filtro diario deja pasar el short con diaria cerrada bajista',
    filtroFavor.trades.length === 1 && tf?.direction === 'SHORT' && tf.entryTs === ny(28, 20, 5),
    JSON.stringify({ trades: filtroFavor.trades.length, first: tf, signals: filtroFavor.summary.signals }),
  );
}

// --- Escenario 12: perfil de volumen aproximado de la jornada anterior ------
{
  const base = {
    session: 'ASIA',
    from: '2026-12-27',
    to: '2026-12-27',
    fromTime: '20:00',
    toTime: '20:15',
    direction: 'LONG',
    pattern: 'a_favor',
    emaFilter: 'ninguno',
    exitMode: 'siguiente_vela',
    target: '1',
    stop: '1',
    hold: '1',
    commission: '0',
    slippage: '0',
    maxSession: '1',
    volumeProfileBasis: 'anterior',
  };

  // Perfil del dia 25 por la noche: 40 en 100, 20 en 101 y 10 en 102.
  // POC = 100; area de valor 70% = 100..101 (VAH 101).
  const poc = runBacktest(SYM, { ...base, volumeProfile: 'poc' });
  const tp = poc.trades[0];
  check(
    'escenario 12: POC de jornada anterior deja pasar el cierre 100,5 sobre 100',
    poc.trades.length === 1 &&
      tp?.signalTs === ny(26, 20, 0) &&
      tp.entryTs === ny(26, 20, 5),
    JSON.stringify({ trades: poc.trades.length, first: tp, signals: poc.summary.signals }),
  );

  const valor = runBacktest(SYM, { ...base, volumeProfile: 'valor' });
  const tv = valor.trades[0];
  check(
    'escenario 12: area de valor 70% descarta 100,5 (dentro) y acepta 101,5 (sobre VAH 101)',
    valor.trades.length === 1 &&
      tv?.signalTs === ny(26, 20, 5) &&
      tv.entryTs === ny(26, 20, 10),
    JSON.stringify({ trades: valor.trades.length, first: tv, signals: valor.summary.signals }),
  );
}

// --- Escenario 13: perfil de volumen en curso, causal ----------------------
{
  // Jornada 2026-12-30. El perfil en curso arranca con volumen 100 en 300; a
  // las 20:05 el cierre 302 esta sobre POC/VAH. A las 20:15 entra una vela con
  // volumen 1000 en 400: si el motor mirase el futuro, el POC seria 400 y la
  // senal de 20:05 habria quedado descartada.
  bucket(SYM, ny(29, 20, 0), 300, 300, 300, 300, null, 100);
  bucket(SYM, ny(29, 20, 5), 301, 302, 301, 302, null, 10);
  bucket(SYM, ny(29, 20, 10), 302, 302.5, 301.5, 302.2, null, 1);
  bucket(SYM, ny(29, 20, 15), 400, 400, 400, 400, null, 1000);

  const base = {
    session: 'ASIA',
    from: '2026-12-30',
    to: '2026-12-30',
    fromTime: '20:05',
    toTime: '20:10',
    direction: 'LONG',
    pattern: 'ninguno',
    emaFilter: 'ninguno',
    exitMode: 'siguiente_vela',
    target: '1',
    stop: '1',
    hold: '1',
    commission: '0',
    slippage: '0',
    maxSession: '1',
    volumeProfileBasis: 'en_curso',
  };

  for (const volumeProfile of ['poc', 'valor'] as const) {
    const r = runBacktest(SYM, { ...base, volumeProfile });
    const t = r.trades[0];
    check(
      `escenario 13: perfil en curso (${volumeProfile}) no usa la vela futura de volumen 1000`,
      r.trades.length === 1 && t?.signalTs === ny(29, 20, 5) && t.entryTs === ny(29, 20, 10),
      JSON.stringify({ trades: r.trades.length, first: t, signals: r.summary.signals }),
    );
  }

  const sinVolumenPrevio = runBacktest(SYM, { ...base, volumeProfile: 'poc', volumeProfileBasis: 'anterior' });
  check(
    'escenario 13: jornada anterior sin volumen falla cerrado y no inventa perfil',
    sinVolumenPrevio.trades.length === 0 && sinVolumenPrevio.summary.signals === 0,
    JSON.stringify({ trades: sinVolumenPrevio.trades.length, signals: sinVolumenPrevio.summary.signals }),
  );
}

// --- Escenario 14: gestion BE / trailing sobre velas M5 posteriores -------
{
  // Jornada 2027-01-02 (tarde del dia 32 = 1 de enero). Tres bajistas dan
  // senal a las 20:10 y se entra short en la apertura de 20:15 a 99,50.
  bucket(SYM, ny(32, 20, 0), 101, 101.1, 100.4, 100.5);
  bucket(SYM, ny(32, 20, 5), 100.5, 100.6, 99.9, 100);
  bucket(SYM, ny(32, 20, 10), 100, 100.1, 99.4, 99.5);
  // Vela de entrada: minimo 98,00 (6 ticks a favor, no activa con umbral 10),
  // sin tocar stop inicial (114,50) ni objetivo lejano (87,00).
  bucket(SYM, ny(32, 20, 15), 99.5, 99.6, 98, 98.5);
  // Minimo 96,50 = 12 ticks a favor: al CERRAR esta vela se mueve el stop.
  // Maximo 99,40 no debe sacar antes de mover el stop.
  bucket(SYM, ny(32, 20, 20), 98.5, 99.4, 96.5, 97);
  // Vela siguiente: maximo 99,60 gatilla el stop movido (BE, intermedio o
  // distancia al maximo). No es una salida dentro de la vela que movio el stop.
  bucket(SYM, ny(32, 20, 25), 97, 99.6, 96.8, 97.2);

  const base = {
    from: '2027-01-02',
    to: '2027-01-02',
    session: 'ASIA',
    fromTime: '20:15',
    toTime: '20:15',
    direction: 'SHORT',
    pattern: 'tres_bajistas',
    emaFilter: 'ninguno',
    exitMode: 'gestion_m5',
    target: '50',
    stop: '60',
    hold: '30',
    manageStart: '10',
    commission: '2',
    slippage: '0',
  };

  const fijo = runBacktest(SYM, { ...base, manageMode: 'be' });
  const tf = fijo.trades[0];
  check(
    'escenario 14: BE fijo mueve el stop a la entrada y lo gatilla una M5 posterior',
    fijo.trades.length === 1 &&
      tf?.exitReason === 'gestion' &&
      tf.exitPrice === 99.5 &&
      tf.exitTs === ny(32, 20, 25) &&
      tf.barsHeld === 3 &&
      tf.grossPnl === 0 &&
      tf.netPnl === -2 &&
      tf.ambiguous === false,
    JSON.stringify({ trades: fijo.trades.length, first: tf }),
  );

  const intermedio = runBacktest(SYM, { ...base, manageMode: 'intermedio' });
  const ti = intermedio.trades[0];
  check(
    'escenario 14: BE intermedio deja el stop en la mitad (98,00) y sale ahi',
    intermedio.trades.length === 1 &&
      ti?.exitReason === 'gestion' &&
      ti.exitPrice === 98 &&
      ti.ticks === 6 &&
      ti.grossPnl === 3 &&
      ti.netPnl === 1 &&
      ti.netTicks === 2 &&
      ti.exitTs === ny(32, 20, 25),
    JSON.stringify({ trades: intermedio.trades.length, first: ti }),
  );

  const maximo = runBacktest(SYM, { ...base, manageMode: 'maximo', manageTrail: '4' });
  const tm = maximo.trades[0];
  check(
    'escenario 14: BE del maximo con distancia 4 ticks (97,50) y salida en M5 posterior',
    maximo.trades.length === 1 &&
      tm?.exitReason === 'gestion' &&
      tm.exitPrice === 97.5 &&
      tm.ticks === 8 &&
      tm.grossPnl === 4 &&
      tm.netPnl === 2 &&
      tm.netTicks === 4,
    JSON.stringify({ trades: maximo.trades.length, first: tm }),
  );

  const alExtremo = runBacktest(SYM, { ...base, manageMode: 'maximo', manageTrail: '0' });
  const te = alExtremo.trades[0];
  check(
    'escenario 14: BE del maximo sin distancia (96,50) sale a la apertura con hueco de la M5 siguiente (97,00)',
    alExtremo.trades.length === 1 &&
      te?.exitReason === 'gestion' &&
      te.exitPrice === 97 &&
      te.grossPnl === 5 &&
      te.exitTs === ny(32, 20, 25),
    JSON.stringify({ trades: alExtremo.trades.length, first: te }),
  );

  const sinActivar = runBacktest(SYM, { ...base, manageMode: 'be', manageStart: '20' });
  const ts = sinActivar.trades[0];
  check(
    'escenario 14: si no se alcanza el umbral de activacion el stop no se mueve',
    sinActivar.trades.length === 1 &&
      ts?.exitReason === 'fin_de_datos' &&
      ts.exitPrice === 97.2 &&
      ts.barsHeld === 3,
    JSON.stringify({ trades: sinActivar.trades.length, first: ts }),
  );
}

// --- Escenario 15: POC causal al entrar, sin velas posteriores ---------------
{
  // Tres velas previas con volumen repartido por su rango: el POC de los ticks
  // cerrados antes de las 20:15 debe quedar en 100,25.
  bucket(SYM, ny(34, 20, 0), 101, 101.25, 100.25, 100.5, null, 100);
  bucket(SYM, ny(34, 20, 5), 100.5, 100.75, 99.75, 100, null, 300);
  bucket(SYM, ny(34, 20, 10), 100, 100.25, 99.25, 99.5, null, 600);
  const pivot = ny(34, 20, 15);
  // Vela de entrada con rango y volumen enormes: ocurre DESPUES de entrar y no
  // puede alterar el POC, el rango ni el area de valor de la jornada ni de Asia.
  bucket(SYM, pivot, 99.5, 200, 50, 180, null, 999999);

  const r = backtestCandles(SYM, {
    around: pivot,
    before: 0,
    after: 0,
    exitTs: pivot + 5 * 60_000,
  });
  const jornada = r.zones.jornada;
  const sesion = r.zones.sesion;
  check(
    'escenario 15: jornada y sesion calculan POC/rango solo con velas cerradas antes de entrar',
    jornada?.bars === 15 &&
      jornada.volumeBars === 15 &&
      jornada.high === 101.25 &&
      jornada.low === 99.25 &&
      jornada.poc === 100.25 &&
      jornada.vah === 100.25 &&
      jornada.val === 99.25 &&
      jornada.label.includes('al entrar') &&
      sesion?.bars === 15 &&
      sesion.volumeBars === 15 &&
      sesion.poc === 100.25 &&
      sesion.high === 101.25 &&
      sesion.low === 99.25,
    JSON.stringify({ jornada, sesion }),
  );
  const respaldo = r.zones.ventana;
  check(
    'escenario 15: sin velas visibles previas, la zona ventana cae a la sesion como respaldo',
    respaldo?.bars === 15 &&
      respaldo.poc === 100.25 &&
      respaldo.label.includes('respaldo'),
    JSON.stringify(respaldo),
  );

  const visible = backtestCandles(SYM, {
    around: pivot,
    before: 1,
    after: 0,
    exitTs: pivot + 5 * 60_000,
  });
  const ventana = visible.zones.ventana;
  check(
    'escenario 15: la zona ventana arranca en la primera vela visible y no incluye las anteriores',
    ventana?.bars === 5 &&
      ventana.volumeBars === 5 &&
      ventana.high === 100.25 &&
      ventana.low === 99.25 &&
      ventana.poc === 99.75 &&
      ventana.from === ny(34, 20, 10) &&
      ventana.to === pivot &&
      ventana.label.includes('1.ª vela'),
    JSON.stringify({ ventana, ventanaAnterior: respaldo }),
  );

  const operacion = r.zones.operacion;
  check(
    'escenario 15: la zona operacion si resume el tramo entrada-salida, sin incluir velas ajenas a la jornada',
    operacion?.bars === 5 &&
      operacion.volumeBars === 5 &&
      operacion.high === 200 &&
      operacion.low === 50 &&
      operacion.poc !== null &&
      operacion.label.includes('entrada→salida'),
    JSON.stringify(operacion),
  );
}

if (fallos === 0) console.log('Todo correcto.');
