/**
 * Especificacion de cada contrato: cuanto vale un punto y cuanto mide un tick.
 *
 * Sin esto no se puede hablar de ticks, y los ticks son la unidad en la que de
 * verdad se mide una operacion: 87 puntos no significa nada si no sabes si el
 * contrato mueve 2 $ o 20 $ por punto. Los dolares dependen del tamano de la
 * posicion; los ticks son la decision en si.
 */

export interface Instrument {
  root: string;
  name: string;
  tickSize: number;
  /** Dolares por punto y contrato. */
  pointValue: number;
}

/**
 * CQG nombra el Nasdaq grande como ENQ, no NQ. El micro es MNQ. Verificado
 * contra las operaciones reales: MNQ sale exactamente a 2,00 $ por punto.
 */
const TABLE: Record<string, Instrument> = {
  MNQ: { root: 'MNQ', name: 'Micro Nasdaq', tickSize: 0.25, pointValue: 2 },
  ENQ: { root: 'ENQ', name: 'E-mini Nasdaq', tickSize: 0.25, pointValue: 20 },
  NQ: { root: 'NQ', name: 'E-mini Nasdaq', tickSize: 0.25, pointValue: 20 },
  MES: { root: 'MES', name: 'Micro S&P 500', tickSize: 0.25, pointValue: 5 },
  EP: { root: 'EP', name: 'E-mini S&P 500', tickSize: 0.25, pointValue: 50 },
  ES: { root: 'ES', name: 'E-mini S&P 500', tickSize: 0.25, pointValue: 50 },
  MYM: { root: 'MYM', name: 'Micro Dow', tickSize: 1, pointValue: 0.5 },
  YM: { root: 'YM', name: 'E-mini Dow', tickSize: 1, pointValue: 5 },
  M2K: { root: 'M2K', name: 'Micro Russell', tickSize: 0.1, pointValue: 0.5 },
  RTY: { root: 'RTY', name: 'E-mini Russell', tickSize: 0.1, pointValue: 5 },
  MGC: { root: 'MGC', name: 'Micro Oro', tickSize: 0.1, pointValue: 10 },
  GC: { root: 'GC', name: 'Oro', tickSize: 0.1, pointValue: 100 },
};

export interface ParsedContract {
  /** Identidad canonica sin fuente ni exchange: MNQH27, MNQZ26. */
  contractId: string;
  /** Raiz del instrumento: MNQ, MES, NQ. */
  root: string;
  /** Codigo de mes CME: F, G, H, J, K, M, N, Q, U, V, X, Z. */
  monthCode: string;
  /** Ano con los digitos que traiga el simbolo: 26, 27. */
  year: string;
  /** Vencimiento corto: H27. */
  expiry: string;
}

/**
 * Parte un simbolo en (raiz, mes, ano) ignorando la fuente.
 *
 * Acepta los formatos que ya hay en la base y los que puedan aparecer:
 * `/MNQH27:XCME`, `F.US.MNQH27`, `MNQH27`. El contrato canonico conserva el
 * codigo corto completo (`MNQH27`) y no se confunde con la raiz (`MNQ`).
 */
export function shortContractSymbol(symbol: string): string {
  const withoutExchange = symbol.split(':')[0] ?? symbol;
  const parts = withoutExchange.split('.');
  return (parts[parts.length - 1] ?? withoutExchange)
    .trim()
    .toUpperCase()
    .replace(/^\/+/, '');
}

/**
 * `null` si el simbolo no tiene forma de contrato con vencimiento. Un simbolo
 * como `MNQ` o `AAPL` no se inventa un vencimiento: se queda sin contrato.
 */
export function parseContract(symbol: string): ParsedContract | null {
  const short = shortContractSymbol(symbol);
  const match = /^([A-Z][A-Z0-9]*?)([FGHJKMNQUVXZ])(\d{1,2})$/.exec(short);
  if (!match) return null;

  const [, root, monthCode, year] = match;
  if (!root || !monthCode || !year) return null;

  return {
    contractId: short,
    root,
    monthCode,
    year,
    expiry: `${monthCode}${year}`,
  };
}

/**
 * Nombre canonico con el que se guarda un simbolo en la base.
 *
 * Si tiene forma de contrato (`/MNQZ26:XCME`, `F.US.MNQZ26`, `MNQZ26`), el
 * canonico es el contrato completo sin fuente ni exchange: `MNQZ26`. Conserva
 * la raiz, asi que `MNQZ26` y `NQZ26` -micro y mini- nunca se mezclan. Para
 * simbolos sin vencimiento se quita igualmente la fuente y el exchange.
 */
export function canonicalSymbol(symbol: string): string {
  return parseContract(symbol)?.contractId ?? shortContractSymbol(symbol);
}

/**
 * Quita el codigo de vencimiento del final: MNQZ26 -> MNQ, F.US.ENQZ26 -> ENQ.
 * El vencimiento son siempre una letra de mes mas uno o dos digitos de ano.
 */
export function instrumentRoot(symbol: string): string {
  const parsed = parseContract(symbol);
  if (parsed) return parsed.root;

  // Quantower no siempre usa el mismo nombre. La cuenta de AMP llega como
  // `F.US.MNQZ26`; la de MyFundedFutures, como `/MNQZ26:XCME`. Si no se quita
  // el sufijo de exchange, el root sale `/MNQZ26:XCME` y no coincide con
  // ninguna especificacion: ticks, valor del punto y PnL se quedan a null.
  return shortContractSymbol(symbol);
}

/**
 * Especificacion del contrato. Si no esta en la tabla devuelve null, y entonces
 * quien llame debe deducirla de los datos en vez de inventarse un numero: una
 * tabla de ticks equivocada falsea todas las metricas en silencio.
 */
export function instrumentOf(symbol: string): Instrument | null {
  return TABLE[instrumentRoot(symbol)] ?? null;
}

/**
 * Valor del punto deducido de la propia operacion.
 *
 * Es la red de seguridad para un contrato que no este en la tabla: el PnL que da
 * el broker es la verdad, asi que dividiendo entre puntos y contratos sale el
 * multiplicador real. Solo sirve si la operacion movio precio y no tuvo
 * entradas parciales, por eso se usa como respaldo y no como fuente principal.
 */
export function inferPointValue(
  entry: number,
  exit: number,
  direction: string,
  quantity: number,
  grossPnl: number,
): number | null {
  const points = (exit - entry) * (direction === 'LONG' ? 1 : -1);
  if (!points || !quantity) return null;

  const value = grossPnl / (points * quantity);
  return Number.isFinite(value) && value > 0 ? value : null;
}
