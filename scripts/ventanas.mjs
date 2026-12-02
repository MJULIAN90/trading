/**
 * ¿Cuantas sesiones conviene mirar? Medido, no opinado.
 *
 *   node ventanas.mjs
 *
 * CONTESTA UNA PREGUNTA CONCRETA: cuando KillZones dice "la sesion tipica de
 * ASIA mide 230,9", ese numero sale de las ultimas N sesiones. ¿Que N acierta
 * mas sobre la sesion que viene?
 *
 * Y es una pregunta de verdad, no retorica, porque hay DOS fuerzas tirando en
 * sentidos contrarios:
 *
 *   MAS sesiones  -> menos error de muestreo. Una mediana de 20 datos baila;
 *                    una de 200, no.
 *   MENOS sesiones-> menos rancio. La volatilidad se agrupa: despues de una
 *                    semana ancha vienen dias anchos. Una media de un ano
 *                    incluye un regimen que ya no existe.
 *
 * La primera dice "sube el tope". La segunda dice "bajalo". Cual gana no se
 * deduce, se mide, y depende del instrumento.
 *
 * COMO SE MIDE: walk-forward. Para cada sesion historica, se estima su rango
 * con las N anteriores -- solo con lo que se sabia ANTES -- y se compara con
 * lo que de verdad hizo. Nunca se evalua sobre los mismos datos con los que se
 * estimo, que es la forma clasica de que todo parezca funcionar.
 *
 * Los datos salen de Yahoo (NQ=F). NQ y MNQ son el mismo subyacente: el rango
 * en PUNTOS es identico, solo cambia lo que vale cada punto.
 *
 * Escribe el informe en C:\Quantower\Logs\ventanas.txt
 */

// Las sesiones de KillZones, en hora de Nueva York. Si las cambia en el
// indicador, cambielas aqui tambien o el informe mide otra cosa.
const SESIONES = [
  { nombre: 'ASIA', inicio: [20, 0], fin: [0, 0] },
  { nombre: 'LONDON', inicio: [2, 0], fin: [5, 0] },
  { nombre: 'NY AM', inicio: [9, 30], fin: [11, 0] },
  { nombre: 'NY LUNCH', inicio: [12, 0], fin: [13, 0] },
  { nombre: 'NY PM', inicio: [13, 30], fin: [16, 0] },
];

const VENTANAS = [5, 10, 20, 40, 80, 160];

// --- hora de Nueva York, con su horario de verano ------------------------
// `Intl` conoce las reglas de DST; sumar -5 a mano se equivoca media parte
// del ano, y justo en las sesiones que cruzan la medianoche.
const NY = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false,
});

function enNuevaYork(ms) {
  const p = {};
  for (const { type, value } of NY.formatToParts(new Date(ms))) p[type] = value;
  // `hour` puede venir como "24" a medianoche segun la version de Node.
  const h = Number(p.hour) % 24;
  return { y: +p.year, m: +p.month, d: +p.day, h, min: +p.minute };
}

/** Minutos desde medianoche, y la fecha como numero AAAAMMDD. */
const minutos = (t) => t.h * 60 + t.min;
const fecha = (t) => t.y * 10000 + t.m * 100 + t.d;

/** El dia anterior a un AAAAMMDD, pasando por Date para no pelearse con los meses. */
function diaAnterior(f) {
  const y = Math.floor(f / 10000), m = Math.floor((f % 10000) / 100), d = f % 100;
  const x = new Date(Date.UTC(y, m - 1, d - 1));
  return x.getUTCFullYear() * 10000 + (x.getUTCMonth() + 1) * 100 + x.getUTCDate();
}

/**
 * A que sesion pertenece esta vela, o null.
 *
 * Replica `GetKey` de KillZones, incluido el cruce de medianoche: una vela de
 * las 23:00 pertenece a la ASIA que arranco a las 20:00 de ESE dia, y una de
 * las 00:00 (fin exacto) tambien, porque el final es inclusivo alli.
 */
function claveSesion(s, t) {
  const ini = s.inicio[0] * 60 + s.inicio[1];
  const fin = s.fin[0] * 60 + s.fin[1];
  const cruza = fin <= ini;
  const m = minutos(t);
  const hoy = fecha(t);

  if (cruza) {
    if (m >= ini) return hoy;            // la parte antes de medianoche
    if (m <= fin) return diaAnterior(hoy); // la parte de despues, es de ayer
    return null;
  }

  return m >= ini && m <= fin ? hoy : null;
}

/** Construye el rango (max-min) de cada sesion, como hace ProcessBar. */
export function construirSesiones(barras) {
  const fuera = {};

  for (const s of SESIONES) {
    const cajas = new Map();

    for (const b of barras) {
      const t = enNuevaYork(b.ms);
      const k = claveSesion(s, t);
      if (k === null) continue;

      const c = cajas.get(k);
      if (!c) cajas.set(k, { alto: b.alto, bajo: b.bajo, barras: 1 });
      else {
        if (b.alto > c.alto) c.alto = b.alto;
        if (b.bajo < c.bajo) c.bajo = b.bajo;
        c.barras++;
      }
    }

    // Se descartan las sesiones con una sola vela: son festivos a medias o
    // huecos del proveedor, y su "rango" no es el rango de nada.
    fuera[s.nombre] = [...cajas.entries()]
      .filter(([, c]) => c.barras >= 2)
      .sort((a, b) => a[0] - b[0])
      .map(([k, c]) => ({ dia: k, rango: c.alto - c.bajo }));
  }

  return fuera;
}

/** La misma interpolacion que Percentile() en KillZones. */
export function percentil(xs, p) {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 1) return s[0];
  const pos = (s.length - 1) * p;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

const mediana = (xs) => percentil(xs, 0.5);
const promedio = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * Walk-forward: estima con las N anteriores, acierta o no sobre la siguiente.
 *
 * Se mide con el error absoluto MEDIANO y no con el medio: un dia de noticias
 * mete un error enorme que arrastraria la media y haria ganar siempre a la
 * ventana que mas suaviza. La mediana del error dice como va un dia normal,
 * que es cuando se mira la tabla.
 */
export function walkForward(rangos, n, estimador = mediana) {
  const errores = [];
  for (let i = n; i < rangos.length; i++) {
    const previas = rangos.slice(i - n, i).map((r) => r.rango);
    const est = estimador(previas);
    if (est > 0) errores.push(Math.abs(rangos[i].rango - est) / rangos[i].rango);
  }

  if (errores.length === 0) return { casos: 0, errorMediano: null, errorP90: null, malas: null };

  // TRES cifras y no una, porque una sola engana.
  //
  // La mediana del error dice como va un dia normal. Pero es CIEGA a la cola:
  // una ventana que acierta 19 de cada 20 veces y falla por el triple en la
  // vigesima saca mediana cero, y esa vigesima es el dia de noticias en el que
  // uno mira la tabla. El P90 y el porcentaje de estimaciones muy desviadas
  // son los que ven ese dia.
  return {
    casos: errores.length,
    errorMediano: mediana(errores) * 100,
    errorP90: percentil(errores, 0.9) * 100,
    malas: (errores.filter((e) => e > 0.5).length / errores.length) * 100,
  };
}

// --- descarga -------------------------------------------------------------

async function traer(intervalo, rango) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/NQ%3DF?interval=${intervalo}&range=${rango}`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const j = await res.json();
  const r = j?.chart?.result?.[0];
  if (!r) throw new Error(j?.chart?.error?.description ?? 'sin resultado');

  const ts = r.timestamp ?? [];
  const q = r.indicators?.quote?.[0] ?? {};
  const barras = [];

  for (let i = 0; i < ts.length; i++) {
    const alto = q.high?.[i], bajo = q.low?.[i];
    // Yahoo deja huecos como null. `Number(null)` es 0 y un 0 aqui fabrica
    // un rango gigante, asi que se descartan en vez de convertirlos.
    if (typeof alto !== 'number' || typeof bajo !== 'number') continue;
    barras.push({ ms: ts[i] * 1000, alto, bajo });
  }

  return barras;
}

// --- informe --------------------------------------------------------------

async function main() {
  const lineas = [];
  const di = (s) => { console.log(s); lineas.push(s); };

  di('Que ventana acierta mas sobre la sesion siguiente');
  di('NQ=F · ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC');
  di('');

  for (const [intervalo, rango, etiqueta] of [['15m', '60d', '15 min, 60 dias'], ['1h', '2y', '1 hora, 2 anos']]) {
    let barras;
    try {
      barras = await traer(intervalo, rango);
    } catch (e) {
      di(`${etiqueta}: no se pudo descargar (${e.message})`);
      continue;
    }

    di('='.repeat(64));
    di(`${etiqueta} · ${barras.length} velas`);
    di('='.repeat(64));

    const sesiones = construirSesiones(barras);

    for (const s of SESIONES) {
      const rangos = sesiones[s.nombre];
      if (rangos.length < 15) {
        di(`\n${s.nombre}: solo ${rangos.length} sesiones, no alcanza`);
        continue;
      }

      di(`\n${s.nombre} · ${rangos.length} sesiones · mediana global ${mediana(rangos.map((r) => r.rango)).toFixed(1)} pts`);
      di('  ventana  casos   dia normal   dia malo(P90)   muy desviadas   promedio');

      let mejor = null;
      for (const n of VENTANAS) {
        if (rangos.length < n + 10) continue;
        const med = walkForward(rangos, n, mediana);
        const pro = walkForward(rangos, n, promedio);
        if (med.errorMediano === null) continue;
        if (mejor === null || med.errorMediano < mejor.err) mejor = { n, err: med.errorMediano };
        di(
          `  ${String(n).padStart(5)}  ${String(med.casos).padStart(5)}      ${med.errorMediano.toFixed(1)}%` +
          `          ${med.errorP90.toFixed(1)}%           ${med.malas.toFixed(0)}%` +
          `          ${pro.errorMediano.toFixed(1)}%`,
        );
      }

      if (mejor) di(`  -> en un dia normal, la que menos se equivoca: ${mejor.n} sesiones (${mejor.err.toFixed(1)}%)`);
    }

    di('');
  }

  di('='.repeat(64));
  di('Como leerlo. Cada cifra es cuanto se desvio la estimacion del rango que');
  di('la sesion hizo DE VERDAD, estimando solo con lo anterior.');
  di('  dia normal ...... el error de la mitad de las sesiones. Mas bajo, mejor.');
  di('  dia malo (P90) .. el error en las peores. Aqui es donde se nota si una');
  di('                    ventana larga arrastra un regimen que ya paso.');
  di('  muy desviadas ... % de sesiones donde fallo por mas de la mitad.');
  di('  promedio ........ lo mismo usando media en vez de mediana. Si la');
  di('                    mediana gana, KillZones acierta al usarla.');

  const salida = 'C:\\Quantower\\Logs\\ventanas.txt';
  try {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(salida, lineas.join('\r\n'), 'utf8');
    console.log('\nEscrito en ' + salida);
  } catch (e) {
    console.log('\nNo se pudo escribir el fichero: ' + e.message);
  }
}

// Solo cuando se ejecuta ESTE fichero. Comparar el final de la ruta no vale:
// "prueba-ventanas.mjs" tambien acaba en "ventanas.mjs", y el informe salia
// disparado en mitad de las pruebas.
import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
