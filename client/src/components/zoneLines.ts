import type { IPriceLine, ISeriesApi } from 'lightweight-charts';
import type { ChartZone } from '../api';

/**
 * Pinta los niveles de una zona sobre las velas.
 *
 * Se usan lineas de precio horizontales porque el grafico no tiene rectangulos
 * por tiempo/por precio. Las etiquetas del eje quedan solo en maximo, minimo y
 * POC: el resto se lee en la leyenda para no tapar la entrada/salida.
 */
export function drawZoneLines(
  candles: ISeriesApi<'Candlestick'>,
  zone: ChartZone | null,
  opts: { range: boolean; profile: boolean },
): IPriceLine[] {
  if (!zone) return [];
  const lines: IPriceLine[] = [];

  const add = (
    price: number,
    title: string,
    color: string,
    lineStyle: 0 | 1 | 2 | 3 = 2,
    lineWidth: 1 | 2 | 3 | 4 = 1,
    axisLabelVisible = false,
  ) => {
    lines.push(
      candles.createPriceLine({
        price,
        color,
        lineWidth,
        lineStyle,
        axisLabelVisible,
        title,
      }),
    );
  };

  if (opts.range) {
    add(zone.high, `${zone.label} · máx`, '#f39c12', 2, 1, true);
    add(zone.low, `${zone.label} · mín`, '#f39c12', 2, 1, true);
    add(zone.mid, `${zone.label} · 50%`, '#7f8c8d', 3);
  }

  if (opts.profile && zone.poc !== null) {
    add(zone.poc, `${zone.label} · POC`, '#f1c40f', 0, 2, true);
    if (zone.vah !== null) add(zone.vah, 'VAH', '#9b59b6', 2);
    if (zone.val !== null) add(zone.val, 'VAL', '#9b59b6', 2);
  }

  return lines;
}
