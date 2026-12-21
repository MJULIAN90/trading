import type Database from 'better-sqlite3';
import { canonicalSymbol, parseContract } from './instruments.js';

/**
 * Catalogo de contratos y alias de simbolo.
 *
 * Un mismo contrato llega con nombres distintos segun la fuente: Quantower en
 * una cuenta escribe `F.US.MNQZ26`, en otra `/MNQZ26:XCME`, y el indicador
 * guarda las velas como `MNQZ26` o `/MNQZ26:XCME`. El contrato canonico es
 * `MNQZ26`; los demas nombres son alias que apuntan a el.
 *
 * En la base todo se guarda ya con el nombre canonico (ver
 * `canonicalizeStoredSymbols`). El catalogo conserva ademas los nombres
 * originales como alias para reconocer cualquier simbolo viejo o nuevo que
 * llegue por API, sin mezclar raices distintas: MNQ y NQ son contratos
 * separados aunque compartan vencimiento.
 */

interface ContractUpsert {
  contractId: string;
  root: string;
  expiry: string;
  now: number;
}

export function registerContractSymbols(
  target: Database.Database,
  symbols: Iterable<string>,
  now = Date.now(),
): number {
  const upsertContract = target.prepare(
    `INSERT INTO contracts (contract_id, root, expiry, updated_at)
     VALUES (@contractId, @root, @expiry, @now)
     ON CONFLICT (contract_id) DO UPDATE SET
       root = excluded.root,
       expiry = excluded.expiry,
       updated_at = excluded.updated_at`,
  );
  const upsertAlias = target.prepare(
    `INSERT INTO contract_symbols (symbol, contract_id, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT (symbol) DO UPDATE SET
       contract_id = excluded.contract_id,
       updated_at = excluded.updated_at`,
  );

  let count = 0;
  const run = target.transaction(() => {
    for (const symbol of new Set(symbols)) {
      if (!symbol) continue;
      const parsed = parseContract(symbol);
      if (!parsed) continue;

      const contract: ContractUpsert = {
        contractId: parsed.contractId,
        root: parsed.root,
        expiry: parsed.expiry,
        now,
      };
      upsertContract.run(contract);
      upsertAlias.run(symbol, parsed.contractId, now);
      count++;
    }
  });

  run();
  return count;
}

/**
 * Recorre los simbolos que ya existen en la base y actualiza el catalogo.
 * Es una operacion barata: hay una decena de series, no una fila por vela.
 */
export function syncContractCatalog(target: Database.Database): number {
  const symbols = new Set<string>();

  for (const table of ['bars', 'operations', 'fills', 'context_snapshots']) {
    const rows = target
      .prepare(`SELECT DISTINCT symbol FROM ${table}`)
      .all() as Array<{ symbol: string | null }>;
    for (const row of rows) {
      if (row.symbol) symbols.add(row.symbol);
    }
  }

  return registerContractSymbols(target, symbols);
}

/**
 * Pasa los simbolos ya guardados al nombre canonico del contrato.
 *
 * La migracion es idempotente y no pisa datos ya escritos:
 * - `fills`, `operations` y `context_snapshots`: los alias pasan al canonico.
 * - `bars` y `context_snapshots` tienen clave unica por instante: si el
 *   canonico ya tiene esa fecha, la fila existente manda y el alias duplicado
 *   se descarta; si no, la fila del alias se conserva y pasa al canonico.
 *   Asi `MNQZ26` y `/MNQZ26:XCME` se unen sin perder ningun tramo y sin
 *   sobrescribir velas que ya estaban.
 * - Los nombres originales quedan registrados como alias en el catalogo.
 *
 * Devuelve cuantas filas cambiaron o se descartaron por duplicado.
 */
export function canonicalizeStoredSymbols(target: Database.Database): number {
  const symbols = new Set<string>();
  for (const table of ['bars', 'operations', 'fills', 'context_snapshots']) {
    const rows = target
      .prepare(`SELECT DISTINCT symbol FROM ${table}`)
      .all() as Array<{ symbol: string | null }>;
    for (const row of rows) {
      if (row.symbol) symbols.add(row.symbol);
    }
  }

  // Primero el catalogo: despues de reescribir, el nombre original solo vive
  // aqui y sigue sirviendo para reconocerlo si vuelve a entrar.
  registerContractSymbols(target, symbols);

  const porCanonico = new Map<string, string[]>();
  for (const symbol of symbols) {
    const canonical = canonicalSymbol(symbol);
    if (canonical === symbol) continue;
    const list = porCanonico.get(canonical);
    if (list) list.push(symbol);
    else porCanonico.set(canonical, [symbol]);
  }

  if (porCanonico.size === 0) return 0;

  let cambios = 0;
  const run = target.transaction(() => {
    const updateSimple = (table: string, alias: string, canonical: string) => {
      cambios += target.prepare(`UPDATE ${table} SET symbol = ? WHERE symbol = ?`).run(canonical, alias).changes;
    };
    const mergeUnique = (table: string, alias: string, canonical: string) => {
      const a = target.prepare(`UPDATE OR IGNORE ${table} SET symbol = ? WHERE symbol = ?`).run(canonical, alias);
      const d = target.prepare(`DELETE FROM ${table} WHERE symbol = ?`).run(alias);
      cambios += a.changes + d.changes;
    };

    for (const [canonical, aliasList] of [...porCanonico.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      for (const alias of aliasList.sort()) {
        updateSimple('fills', alias, canonical);
        updateSimple('operations', alias, canonical);
        mergeUnique('context_snapshots', alias, canonical);
        mergeUnique('bars', alias, canonical);
      }
    }

    if (cambios > 0) {
      const row = target.prepare("SELECT value FROM meta WHERE key = 'bars_version'").get() as
        | { value: string }
        | undefined;
      const next = Number(row?.value ?? '0') + 1;
      target
        .prepare(
          "INSERT INTO meta (key, value) VALUES ('bars_version', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        )
        .run(String(next));
    }
  });

  run();
  return cambios;
}
