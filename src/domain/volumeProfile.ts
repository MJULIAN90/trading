/**
 * Perfil de volumen aproximado por precio a partir de velas.
 *
 * El historico guarda volumen comprado y vendido por vela, no cuantas unidades
 * se negociaron en cada nivel. La aproximacion reparte el volumen total de una
 * vela por igual entre todos los ticks de su minimo a su maximo. No es un
 * perfil nativo por precio ni un footprint; sirve para comparar si el precio
 * quedo por encima o debajo del POC o del area de valor, siempre que se sepa
 * que la distribucion interna es supuesta.
 *
 * Lo usan tanto el filtro del backtest como las zonas que se pintan en los
 * graficos, para que los dos hablen del mismo calculo.
 */

export interface VolumeProfileStats {
  poc: number;
  vah: number;
  val: number;
}

export interface VolumeProfileAcc {
  tickSize: number;
  bins: Map<number, number>;
  total: number;
}

export interface VolumeBarLike {
  ts: number;
  h: number;
  l: number;
  c: number;
  /** Volumen total de la vela (comprado + vendido). Null si no habia dato. */
  volume: number | null;
}

export function newVolumeProfile(tickSize: number): VolumeProfileAcc {
  return { tickSize, bins: new Map(), total: 0 };
}

/** Reparte `volume` por igual entre los ticks que cubre [low, high]. */
export function addVolumeRange(
  acc: VolumeProfileAcc,
  low: number,
  high: number,
  volume: number | null,
): boolean {
  if (!(volume !== null && volume > 0) || !(acc.tickSize > 0)) return false;

  const lo = Math.round(low / acc.tickSize);
  const hi = Math.round(high / acc.tickSize);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return false;

  const n = hi - lo + 1;
  const each = volume / n;
  for (let k = lo; k <= hi; k++) {
    acc.bins.set(k, (acc.bins.get(k) ?? 0) + each);
  }
  acc.total += volume;
  return true;
}

/**
 * Anade una vela M5 completa. `complete` evita que una vela a medias meta un
 * rango que todavia no es el de la vela final.
 */
export function addBarToVolumeProfile(
  acc: VolumeProfileAcc,
  bar: VolumeBarLike & { complete: boolean },
): boolean {
  if (!bar.complete) return false;
  return addVolumeRange(acc, bar.l, bar.h, bar.volume);
}

/** POC y area de valor (70% del volumen, expandiendo desde el POC). */
export function volumeProfileStats(acc: VolumeProfileAcc): VolumeProfileStats | null {
  if (!(acc.total > 0) || acc.bins.size === 0 || !(acc.tickSize > 0)) return null;

  const entries = [...acc.bins.entries()].sort((a, b) => a[0] - b[0]);
  let maxVol = 0;
  let weighted = 0;
  for (const [tick, vol] of entries) {
    if (vol > maxVol) maxVol = vol;
    weighted += tick * vol;
  }
  const meanTick = weighted / acc.total;

  let pocPos = 0;
  let bestDist = Infinity;
  const tol = maxVol * 1e-9;
  for (let i = 0; i < entries.length; i++) {
    const [tick, vol] = entries[i]!;
    if (Math.abs(vol - maxVol) > tol) continue;
    const dist = Math.abs(tick - meanTick);
    if (dist < bestDist) {
      bestDist = dist;
      pocPos = i;
    }
  }

  const target = acc.total * 0.7;
  let lo = pocPos;
  let hi = pocPos;
  let included = entries[pocPos]![1];
  while (included < target - acc.total * 1e-9 && (lo > 0 || hi < entries.length - 1)) {
    const above = hi + 1 < entries.length ? entries[hi + 1]![1] : -1;
    const below = lo - 1 >= 0 ? entries[lo - 1]![1] : -1;
    if (above < 0 && below < 0) break;
    if (above >= below) {
      hi++;
      included += above;
    } else {
      lo--;
      included += below;
    }
  }

  const price = (tick: number) => Number((tick * acc.tickSize).toFixed(6));
  return {
    poc: price(entries[pocPos]![0]),
    vah: price(entries[hi]![0]),
    val: price(entries[lo]![0]),
  };
}
