/**
 * Magnetic declination from the World Magnetic Model WMM2025 (NOAA NCEI / BGS), the model behind
 * phone compasses. iOS reports compass headings relative to magnetic north; adding the declination
 * gives the heading relative to true north.
 *
 * Coefficients from WMM2025.COF (epoch 2025.0, released 2024-12-17). NOAA: "The WMM source code is in
 * the public domain and not licensed or under copyright." The model is valid until 2029-12-31;
 * replace the coefficients with WMM2030 after that. https://www.ncei.noaa.gov/products/world-magnetic-model
 */

const EPOCH = 2025.0;
const N_MAX = 12;

// [n, m, g, h, dg/dt, dh/dt] in nT and nT/year
// prettier-ignore
const WMM2025: readonly (readonly [number, number, number, number, number, number])[] = [
  [1, 0, -29351.8, 0, 12, 0], [1, 1, -1410.8, 4545.4, 9.7, -21.5], [2, 0, -2556.6, 0, -11.6, 0],
  [2, 1, 2951.1, -3133.6, -5.2, -27.7], [2, 2, 1649.3, -815.1, -8, -12.1], [3, 0, 1361, 0, -1.3, 0],
  [3, 1, -2404.1, -56.6, -4.2, 4], [3, 2, 1243.8, 237.5, 0.4, -0.3], [3, 3, 453.6, -549.5, -15.6, -4.1],
  [4, 0, 895, 0, -1.6, 0], [4, 1, 799.5, 278.6, -2.4, -1.1], [4, 2, 55.7, -133.9, -6, 4.1],
  [4, 3, -281.1, 212, 5.6, 1.6], [4, 4, 12.1, -375.6, -7, -4.4], [5, 0, -233.2, 0, 0.6, 0],
  [5, 1, 368.9, 45.4, 1.4, -0.5], [5, 2, 187.2, 220.2, 0, 2.2], [5, 3, -138.7, -122.9, 0.6, 0.4],
  [5, 4, -142, 43, 2.2, 1.7], [5, 5, 20.9, 106.1, 0.9, 1.9], [6, 0, 64.4, 0, -0.2, 0],
  [6, 1, 63.8, -18.4, -0.4, 0.3], [6, 2, 76.9, 16.8, 0.9, -1.6], [6, 3, -115.7, 48.8, 1.2, -0.4],
  [6, 4, -40.9, -59.8, -0.9, 0.9], [6, 5, 14.9, 10.9, 0.3, 0.7], [6, 6, -60.7, 72.7, 0.9, 0.9],
  [7, 0, 79.5, 0, 0, 0], [7, 1, -77, -48.9, -0.1, 0.6], [7, 2, -8.8, -14.4, -0.1, 0.5],
  [7, 3, 59.3, -1, 0.5, -0.8], [7, 4, 15.8, 23.4, -0.1, 0], [7, 5, 2.5, -7.4, -0.8, -1],
  [7, 6, -11.1, -25.1, -0.8, 0.6], [7, 7, 14.2, -2.3, 0.8, -0.2], [8, 0, 23.2, 0, -0.1, 0],
  [8, 1, 10.8, 7.1, 0.2, -0.2], [8, 2, -17.5, -12.6, 0, 0.5], [8, 3, 2, 11.4, 0.5, -0.4],
  [8, 4, -21.7, -9.7, -0.1, 0.4], [8, 5, 16.9, 12.7, 0.3, -0.5], [8, 6, 15, 0.7, 0.2, -0.6],
  [8, 7, -16.8, -5.2, 0, 0.3], [8, 8, 0.9, 3.9, 0.2, 0.2], [9, 0, 4.6, 0, 0, 0],
  [9, 1, 7.8, -24.8, -0.1, -0.3], [9, 2, 3, 12.2, 0.1, 0.3], [9, 3, -0.2, 8.3, 0.3, -0.3],
  [9, 4, -2.5, -3.3, -0.3, 0.3], [9, 5, -13.1, -5.2, 0, 0.2], [9, 6, 2.4, 7.2, 0.3, -0.1],
  [9, 7, 8.6, -0.6, -0.1, -0.2], [9, 8, -8.7, 0.8, 0.1, 0.4], [9, 9, -12.9, 10, -0.1, 0.1],
  [10, 0, -1.3, 0, 0.1, 0], [10, 1, -6.4, 3.3, 0, 0], [10, 2, 0.2, 0, 0.1, 0],
  [10, 3, 2, 2.4, 0.1, -0.2], [10, 4, -1, 5.3, 0, 0.1], [10, 5, -0.6, -9.1, -0.3, -0.1],
  [10, 6, -0.9, 0.4, 0, 0.1], [10, 7, 1.5, -4.2, -0.1, 0], [10, 8, 0.9, -3.8, -0.1, -0.1],
  [10, 9, -2.7, 0.9, 0, 0.2], [10, 10, -3.9, -9.1, 0, 0], [11, 0, 2.9, 0, 0, 0],
  [11, 1, -1.5, 0, 0, 0], [11, 2, -2.5, 2.9, 0, 0.1], [11, 3, 2.4, -0.6, 0, 0],
  [11, 4, -0.6, 0.2, 0, 0.1], [11, 5, -0.1, 0.5, -0.1, 0], [11, 6, -0.6, -0.3, 0, 0],
  [11, 7, -0.1, -1.2, 0, 0.1], [11, 8, 1.1, -1.7, -0.1, 0], [11, 9, -1, -2.9, -0.1, 0],
  [11, 10, -0.2, -1.8, -0.1, 0], [11, 11, 2.6, -2.3, -0.1, 0], [12, 0, -2, 0, 0, 0],
  [12, 1, -0.2, -1.3, 0, 0], [12, 2, 0.3, 0.7, 0, 0], [12, 3, 1.2, 1, 0, -0.1],
  [12, 4, -1.3, -1.4, 0, 0.1], [12, 5, 0.6, 0, 0, 0], [12, 6, 0.6, 0.6, 0.1, 0],
  [12, 7, 0.5, -0.1, 0, 0], [12, 8, -0.1, 0.8, 0, 0], [12, 9, -0.4, 0.1, 0, 0],
  [12, 10, -0.2, -1, -0.1, 0], [12, 11, -1.3, 0.1, 0, 0], [12, 12, -0.7, 0.2, -0.1, -0.1],
];

const G: number[][] = [];
const H: number[][] = [];
const DG: number[][] = [];
const DH: number[][] = [];
for (let n = 0; n <= N_MAX; n++) {
  G.push(new Array(n + 1).fill(0));
  H.push(new Array(n + 1).fill(0));
  DG.push(new Array(n + 1).fill(0));
  DH.push(new Array(n + 1).fill(0));
}
for (const [n, m, g, h, dg, dh] of WMM2025) {
  G[n][m] = g;
  H[n][m] = h;
  DG[n][m] = dg;
  DH[n][m] = dh;
}

const WGS84_A_KM = 6378.137;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = WGS84_F * (2 - WGS84_F);
const GEOMAGNETIC_REFERENCE_RADIUS_KM = 6371.2;
const RAD = Math.PI / 180;

/** Decimal year used by the model, e.g. 2027.0 for the start of 2027. */
export function decimalYear(date: Date): number {
  const year = date.getUTCFullYear();
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  return year + (date.getTime() - start) / (end - start);
}

/**
 * Declination in degrees, positive when magnetic north lies east of true north.
 * altitudeKm is the height above the WGS-84 ellipsoid.
 */
export function magneticDeclinationDeg(latDeg: number, lonDeg: number, altitudeKm: number, year: number): number {
  const dt = year - EPOCH;
  const phi = latDeg * RAD;
  const lambda = lonDeg * RAD;

  // Geodetic -> geocentric spherical coordinates
  const sinPhi = Math.sin(phi);
  const rc = WGS84_A_KM / Math.sqrt(1 - WGS84_E2 * sinPhi * sinPhi);
  const p = (rc + altitudeKm) * Math.cos(phi);
  const z = (rc * (1 - WGS84_E2) + altitudeKm) * sinPhi;
  const r = Math.hypot(p, z);
  const phiC = Math.asin(z / r);
  const x = Math.sin(phiC);
  const cosPhiC = Math.cos(phiC);
  if (cosPhiC < 1e-9) return 0; // Undefined at the geographic poles

  // Schmidt semi-normalized associated Legendre functions and their derivatives in latitude
  const P: number[][] = [];
  const dP: number[][] = [];
  for (let n = 0; n <= N_MAX; n++) {
    P.push(new Array(n + 1).fill(0));
    dP.push(new Array(n + 1).fill(0));
  }
  P[0][0] = 1;
  for (let n = 1; n <= N_MAX; n++) {
    for (let m = 0; m <= n; m++) {
      if (n === m) {
        const k = n > 1 ? Math.sqrt(1 - 1 / (2 * n)) : 1;
        P[n][m] = k * cosPhiC * P[n - 1][m - 1];
        dP[n][m] = k * (cosPhiC * dP[n - 1][m - 1] - x * P[n - 1][m - 1]);
      } else {
        const k1 = (2 * n - 1) / Math.sqrt(n * n - m * m);
        const k2 = n > 1 && m <= n - 2 ? Math.sqrt(((n - 1) * (n - 1) - m * m) / (n * n - m * m)) : 0;
        const p2 = k2 ? P[n - 2][m] : 0;
        const dp2 = k2 ? dP[n - 2][m] : 0;
        P[n][m] = k1 * x * P[n - 1][m] - k2 * p2;
        dP[n][m] = k1 * (x * dP[n - 1][m] + cosPhiC * P[n - 1][m]) - k2 * dp2;
      }
    }
  }

  let bNorth = 0;
  let bEast = 0;
  let bDown = 0;
  for (let n = 1; n <= N_MAX; n++) {
    const ratio = Math.pow(GEOMAGNETIC_REFERENCE_RADIUS_KM / r, n + 2);
    for (let m = 0; m <= n; m++) {
      const g = G[n][m] + dt * DG[n][m];
      const h = H[n][m] + dt * DH[n][m];
      const cosM = Math.cos(m * lambda);
      const sinM = Math.sin(m * lambda);
      bNorth -= ratio * (g * cosM + h * sinM) * dP[n][m];
      bEast += (ratio * m * (g * sinM - h * cosM) * P[n][m]) / cosPhiC;
      bDown -= (n + 1) * ratio * (g * cosM + h * sinM) * P[n][m];
    }
  }

  // Rotate the north component from geocentric to geodetic; east is unchanged
  const psi = phiC - phi;
  const north = bNorth * Math.cos(psi) - bDown * Math.sin(psi);
  return Math.atan2(bEast, north) / RAD;
}
