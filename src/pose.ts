// XuShuxi — GAN sample's MIT-licensed coordinate transform and basis order.
import { Quaternion } from 'three';

export type RawPose = { x: number; y: number; z: number; w: number };
export const poseFreshMs = 4500;
const whiteBottom = new Quaternion(0, 0, 1, 0); // z2; inverse is the same spatial rotation
export function ganQuaternion(raw: RawPose): Quaternion | null {
  const q = new Quaternion(raw.x, raw.z, -raw.y, raw.w);
  const norm = q.lengthSq();
  if (!Number.isFinite(norm) || norm < 0.5 || norm > 1.5) return null;
  return q.normalize();
}

export function electMajorityPose(samples: readonly Quaternion[], thresholdRad = Math.PI / 5) {
  // angleTo uses the absolute dot product, so q and -q support the same hold.
  const angles = samples.map((a, i) => samples.map((b, j) => i === j ? 0 : a.angleTo(b)));
  let members: number[] = [];
  let reference = samples[0];
  let spread = Infinity;
  for (const [i, distances] of angles.entries()) {
    const cluster = distances.flatMap((angle, j) => angle <= thresholdRad ? [j] : []);
    if (cluster.length < members.length) continue;
    // With equal support, the sum of pairwise angles ranks the cluster means.
    let sum = 0;
    for (let a = 0; a < cluster.length; a++) {
      for (let b = 0; b < a; b++) sum += angles[cluster[a]][cluster[b]];
    }
    if (cluster.length > members.length || sum <= spread) {
      members = cluster;
      spread = sum;
      reference = samples[i];
    }
  }
  let x = 0, y = 0, z = 0, w = 0;
  for (const index of members) {
    const sample = samples[index];
    const sign = reference.dot(sample) < 0 ? -1 : 1;
    x += sign * sample.x;
    y += sign * sample.y;
    z += sign * sample.z;
    w += sign * sample.w;
  }
  return { consensus: new Quaternion(x, y, z, w).normalize(), votes: members.length, total: samples.length };
}

export class Pose {
  readonly orientation = new Quaternion();
  basis = 0;
  latest: Quaternion | null = null;
  lastAt = -Infinity;
  private sensorToScreen: Quaternion | null = null;

  get aligned() { return this.sensorToScreen !== null; }

  ingest(raw: RawPose, at: number) {
    const q = ganQuaternion(raw);
    if (!q) return false;
    this.latest = q;
    this.lastAt = at;
    this.updateOrientation(q);
    return true;
  }

  private updateOrientation(sample: Quaternion) {
    if (this.sensorToScreen) {
      // Convert model-local axes first, then orient the result in screen space.
      this.orientation.copy(this.sensorToScreen).multiply(sample).multiply(whiteBottom).normalize();
    }
  }

  align(at: number, displayed?: Quaternion | 'whiteTop', referenceSample?: Quaternion, bumpBasis = true) {
    // Manual alignment starts with a fresh sample. A cube held still while
    // dragging may stop sending samples, so use the latest pose in this session.
    const manual = displayed instanceof Quaternion;
    if (!this.latest || (!manual && !referenceSample && at - this.lastAt > poseFreshMs)) return false;
    if (manual) this.orientation.copy(displayed).normalize();
    else if (displayed === 'whiteTop') this.orientation.copy(whiteBottom);
    else this.orientation.identity();
    // displayed = sensorToScreen * sample * whiteBottom at confirmation.
    this.sensorToScreen = this.orientation.clone().multiply(whiteBottom).multiply((referenceSample ?? this.latest).clone().invert());
    if (referenceSample) this.updateOrientation(this.latest);
    if (bumpBasis) this.basis++;
    return true;
  }

  reset() {
    this.latest = null;
    this.lastAt = -Infinity;
    this.sensorToScreen = null;
    this.orientation.identity();
  }
}
