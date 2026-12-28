import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import publishedJikepulin from '../../public/resorts/jikepulin/resort.json?raw';
import type { ResortData } from '../types/resort';
import { createDashedTubeGeometry, LiftLayer } from './LiftLayer';

const jikepulin: ResortData = JSON.parse(publishedJikepulin);

describe('lifts that are not operating', () => {
  it('are drawn as one translucent dashed line, without stations, towers or cabins', () => {
    const planned = jikepulin.lifts.find((l) => l.status === 'proposed');
    const built = jikepulin.lifts.find((l) => l.status === undefined && l.type === 'gondola');
    if (!planned || !built) throw new Error('fixture lifts missing');

    const layer = new LiftLayer();
    layer.setLifts([planned, built]);
    const plannedGroup = layer.group.getObjectByName(`lift_${planned.id}`)!;
    expect(plannedGroup.children).toHaveLength(1);
    const dash = plannedGroup.children[0] as THREE.Mesh;
    const mat = dash.material as THREE.MeshStandardMaterial;
    expect(mat.transparent).toBe(true);
    expect(mat.opacity).toBeLessThan(0.7);
    expect(layer.group.getObjectByName(`lift_${built.id}`)!.children.length).toBeGreaterThan(1);

    // Towers are instanced for every lift together: only the built lift contributes.
    const towers = layer.group.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[];
    expect(towers.length).toBeGreaterThan(0);
    expect(towers[0].count).toBe(built.pylons.length);
    layer.dispose();
  });

  it('breaks the route into dashes', () => {
    // A straight 680 m route sampled every 10 m, like a lift polyline.
    const straight = Array.from({ length: 69 }, (_, i) => [0, 0, i * 10] as [number, number, number]);
    const geo = createDashedTubeGeometry(straight, 1.5, 40, 28)!;
    const z = Array.from({ length: geo.getAttribute('position').count }, (_, i) => geo.getAttribute('position').getZ(i));
    // 40 m dashes every 68 m: drawn at 0-40 and 68-108 m, nothing in the gap between them.
    expect(z.some((v) => v < 40)).toBe(true);
    expect(z.some((v) => v > 68 && v < 108)).toBe(true);
    expect(z.filter((v) => v > 43 && v < 65)).toEqual([]);
    // The tenth dash ends at 652 m; the remaining 28 m is a gap.
    expect(Math.max(...z)).toBeCloseTo(652, -1);
  });
});

describe('published lift data', () => {
  it('keeps Jikepulin proposed chairlifts out of the counts and out of every run', () => {
    const proposed = jikepulin.lifts.filter((l) => l.status === 'proposed').map((l) => l.id);
    expect(proposed).toHaveLength(9);
    expect(jikepulin.summary.liftCount).toBe(11);
    expect(jikepulin.summary.aerialLiftCount).toBe(7);
    for (const run of jikepulin.runs) {
      expect(run.servedByLiftIds.filter((id) => proposed.includes(id))).toEqual([]);
    }
  });
});
