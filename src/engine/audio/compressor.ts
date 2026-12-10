/**
 * Web Audio's DynamicsCompressorNode adds its own makeup gain: the inverse of its curve's
 * output for a 0 dBFS input, raised to the power 0.6 (Web Audio spec, "makeup gain";
 * Chromium's DynamicsCompressorKernel). A limiter at -24 dB with ratio 20 would come out
 * 14 dB louder. These functions compute that gain the same way so the graph can cancel it,
 * leaving only the makeup the user sets.
 */
const toDb = (x: number) => 20 * Math.log10(x);
const toLin = (db: number) => Math.pow(10, db / 20);

/** Automatic makeup gain, in dB, that a compressor node applies for these settings. */
export function nodeMakeupDb(thresholdDb: number, kneeDb: number, ratio: number): number {
  const linThreshold = toLin(thresholdDb);
  const kneeCurve = (x: number, k: number) => (x < linThreshold ? x : linThreshold + (1 - Math.exp(-k * (x - linThreshold))) / k);
  const slopeAt = (x: number, k: number) => {
    if (x < linThreshold) return 1;
    const x2 = x * 1.001;
    return (toDb(kneeCurve(x2, k)) - toDb(kneeCurve(x, k))) / (toDb(x2) - toDb(x));
  };
  // The knee's curvature: slope 1/ratio where the knee ends (geometric bisection, 15 steps).
  const kneeEnd = toLin(thresholdDb + kneeDb);
  let minK = 0.1;
  let maxK = 10000;
  let k = 5;
  for (let i = 0; i < 15; i++) {
    if (slopeAt(kneeEnd, k) < 1 / ratio) maxK = k;
    else minK = k;
    k = Math.sqrt(minK * maxK);
  }
  const kneeEndDb = toDb(kneeEnd);
  const yKneeEndDb = toDb(kneeCurve(kneeEnd, k));
  // Curve output for a full-scale input.
  const full = 1 < kneeEnd ? kneeCurve(1, k) : toLin(yKneeEndDb + (0 - kneeEndDb) / ratio);
  return 0.6 * -toDb(full);
}
