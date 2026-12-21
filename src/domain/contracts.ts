import { db } from '../db/index.js';
import { normalizeSymbol } from './bars.js';
import { syncContractCatalog } from './contractCatalog.js';
import { parseContract } from './instruments.js';

/**
 * Resolucion de simbolos para el HISTORIAL DE OPERACIONES.
 *
 * Regla: primero se usa el simbolo exacto de la operacion; si esa serie no
 * tiene velas en la ventana pedida, se buscan otros alias del MISMO contrato.
 * No se mezclan series: se elige una, la que cubra el tramo, para que el
 * grafico y las metricas salgan de una unica fuente.
 */

export function contractIdOf(symbol: string): string | null {
  return parseContract(symbol)?.contractId ?? null;
}

function countBars(symbol: string, from?: number, to?: number): number {
  const target = db();

  if (from !== undefined && to !== undefined) {
    const row = target
      .prepare('SELECT COUNT(*) AS n FROM bars WHERE symbol = ? AND ts BETWEEN ? AND ?')
      .get(symbol, from, to) as { n: number };
    return row.n;
  }

  const row = target.prepare('SELECT COUNT(*) AS n FROM bars WHERE symbol = ?').get(symbol) as { n: number };
  return row.n;
}

/**
 * Solo interesa si hay AL MENOS una vela en la ventana, no cuantas.
 *
 * `COUNT(*)` sobre el tramo recorre todas las filas del rango: con ventanas de
 * 14 dias son miles de entradas por operacion. Un `LIMIT 1` usa el indice
 * `(symbol, ts)` y se detiene en la primera coincidencia, que es lo unico que
 * decide si el simbolo exacto sirve.
 */
function hasBars(symbol: string, from?: number, to?: number): boolean {
  const target = db();
  if (from !== undefined && to !== undefined) {
    return (
      target
        .prepare('SELECT 1 AS ok FROM bars WHERE symbol = ? AND ts BETWEEN ? AND ? LIMIT 1')
        .get(symbol, from, to) !== undefined
    );
  }
  return target.prepare('SELECT 1 AS ok FROM bars WHERE symbol = ? LIMIT 1').get(symbol) !== undefined;
}

/**
 * Devuelve el simbolo de `bars` que debe usarse para un simbolo de operacion.
 *
 * `from`/`to` son opcionales: cuando se pasan, la cobertura se mide solo en
 * esa ventana. Eso importa porque dos fuentes del mismo contrato pueden
 * solaparse a medias: la exacta manda si tiene velas ahi; si no, se elige el
 * alias con mejor cobertura en la ventana.
 */
export function resolveBarsSymbol(symbol: string, from?: number, to?: number): string {
  const exact = normalizeSymbol(symbol);
  if (hasBars(exact, from, to)) return exact;

  const parsed = parseContract(symbol);
  if (!parsed) return exact;

  // Primero se miran los alias que ya conoce el catalogo. Solo si ninguno
  // cubre la ventana se recorre la base para descubrir simbolos nuevos: la
  // ingesta ya sincroniza al escribir, esto es la red de seguridad para bases
  // importadas o modificadas por fuera.
  const findAlias = (): { symbol: string; count: number } | null => {
    const aliases = db()
      .prepare('SELECT symbol FROM contract_symbols WHERE contract_id = ? AND symbol <> ? ORDER BY symbol')
      .all(parsed.contractId, exact) as Array<{ symbol: string }>;

    let best: { symbol: string; count: number } | null = null;
    for (const { symbol: candidate } of aliases) {
      const n = countBars(candidate, from, to);
      if (n > 0 && (best === null || n > best.count)) {
        best = { symbol: candidate, count: n };
      }
    }
    return best;
  };

  const conocido = findAlias();
  if (conocido) return conocido.symbol;

  syncContractCatalog(db());
  return findAlias()?.symbol ?? exact;
}

/**
 * Simbolo de un contrato en un instante concreto. Se usa para lecturas que no
 * tienen una ventana de operacion (tendencia, patron, alineacion): si la serie
 * exacta tiene velas cerca de ese instante, se usa ella; si no, su alias.
 */
export function resolveBarsSymbolAround(symbol: string, ts: number): string {
  const MARGIN_MS = 14 * 86_400_000;
  return resolveBarsSymbol(symbol, ts - MARGIN_MS, ts + 60 * 60_000);
}
