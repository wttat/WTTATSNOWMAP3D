import * as THREE from 'three';
import { getRunDisplayNames } from '../displayNames';
import { getLiftStatusLabel } from '../liftStatus';
import type { DifficultyFilter, ResortData } from '../types/resort';
import { DIFFICULTY_META, getLiftMeta, matchesDifficultyFilter } from './colors';
import type { SightBlocker } from './terrainDrape';

interface ManagedLabel {
  id: string;
  kind: 'run' | 'lift' | 'spot' | 'mid-station' | 'glade';
  ownerLiftId?: string;
  anchor: THREE.Vector3;
  basePriority: number;
  minLength: number;
  isMagicCarpet: boolean;
  el: HTMLButtonElement;
  estWidth: number;
  visible: boolean;
}

/**
 * Zero-React 60fps screen-space label projector.
 * Pre-creates DOM pill buttons once per resort and updates only CSS `transform`
 * inside `requestAnimationFrame` so labels lock tightly onto 3D runs/lifts with
 * zero React reconciliation overhead during camera rotation.
 */
export class LabelOverlayManager {
  private container: HTMLElement;
  private onSelectRun: (id: string) => void;
  private onSelectLift: (id: string) => void;
  private onSelectGlade?: (id: string) => void;

  private items: ManagedLabel[] = [];
  private sightBlocker: SightBlocker | null = null;
  private showLabels = true;
  private filter: DifficultyFilter = 'all';
  private selectedRunId: string | null = null;
  private selectedLiftId: string | null = null;
  private selectedGladeId: string | null = null;
  private cullCooldown = 0;

  private readonly tmpVec = new THREE.Vector3();

  constructor(
    container: HTMLElement,
    onSelectRun: (id: string) => void,
    onSelectLift: (id: string) => void,
    onSelectGlade?: (id: string) => void
  ) {
    this.container = container;
    this.onSelectRun = onSelectRun;
    this.onSelectLift = onSelectLift;
    this.onSelectGlade = onSelectGlade;
  }

  /** `sightBlocker` hides labels whose anchor is behind terrain (selected labels stay). */
  public setResort(resort: ResortData, sightBlocker: SightBlocker | null = null): void {
    this.clear();
    this.sightBlocker = sightBlocker;

    const frag = document.createDocumentFragment();

    for (const lift of resort.lifts) {
      const midIdx = Math.floor(lift.cableUp.length / 2);
      const anchorArr = lift.cableUp[midIdx] ?? lift.topStation.pos;
      const shortName = lift.nameZh.replace(/（.*）/, '');
      const liftMeta = getLiftMeta(lift.type);
      const statusLabel = getLiftStatusLabel(lift);
      const el = this.createPill(
        shortName,
        statusLabel ?? liftMeta.short,
        statusLabel ? '#94a3b8' : liftMeta.badgeBg,
        'lift',
        () => this.onSelectLift(lift.id),
        lift.type
      );
      if (statusLabel) el.classList.add('is-idle');
      frag.appendChild(el);
      this.items.push({
        id: lift.id,
        kind: 'lift',
        anchor: new THREE.Vector3(anchorArr[0], anchorArr[1] + 34, anchorArr[2]),
        // Lifts nobody can ride yet yield to working lifts when labels compete for space.
        basePriority: (statusLabel ? 120 : 220) + lift.metrics.length3dM / 100,
        minLength: lift.metrics.length3dM,
        isMagicCarpet: lift.type === 'magic_carpet',
        el,
        estWidth: Math.min(156, 56 + shortName.length * 10),
        visible: false,
      });

      // Add intermediate mid-station 3D labels
      if (!statusLabel && lift.midStations && lift.midStations.length > 0) {
        lift.midStations.forEach((mid, idx) => {
          const midLabel = mid.name || `${shortName}中转站`;
          const elMid = this.createPill(midLabel, `${mid.elevM}m`, '#d97706', 'mid-station', () =>
            this.onSelectLift(lift.id)
          );
          frag.appendChild(elMid);
          this.items.push({
            id: `${lift.id}-mid-${idx}`,
            kind: 'mid-station',
            ownerLiftId: lift.id,
            anchor: new THREE.Vector3(mid.pos[0], mid.pos[1] + 28, mid.pos[2]),
            basePriority: 175,
            minLength: 900,
            isMagicCarpet: false,
            el: elMid,
            estWidth: Math.min(138, 48 + midLabel.length * 10),
            visible: false,
          });
        });
      }
    }

    // Add 3D freestyle halfpipe spot pills
    if (resort.spots) {
      for (const spot of resort.spots) {
        const elSpot = this.createPill(spot.nameZh, `${spot.elevM}m`, '#ea580c', 'spot', () => {
          // Focus spot visually without clearing scene
        });
        frag.appendChild(elSpot);
        this.items.push({
          id: spot.id,
          kind: 'spot',
          anchor: new THREE.Vector3(spot.pos[0], spot.pos[1] + 28, spot.pos[2]),
          basePriority: 215,
          minLength: 9999,
          isMagicCarpet: false,
          el: elSpot,
          estWidth: Math.min(126, 48 + spot.nameZh.length * 10),
          visible: false,
        });
      }
    }

    // Add 3D gladed tree-skiing zone pills (小树林)
    if (resort.gladeZones) {
      for (const gz of resort.gladeZones) {
        const elGlade = this.createPill(
          `🌲 ${gz.nameZh}`,
          `${gz.areaHa}公顷`,
          '#10b981',
          'glade',
          () => this.onSelectGlade?.(gz.id)
        );
        frag.appendChild(elGlade);
        this.items.push({
          id: gz.id,
          kind: 'glade',
          anchor: new THREE.Vector3(gz.centroid[0], gz.centroid[1] + 26, gz.centroid[2]),
          basePriority: 195 + gz.areaHa,
          minLength: 9999,
          isMagicCarpet: false,
          el: elGlade,
          estWidth: Math.min(168, 62 + gz.nameZh.length * 10),
          visible: false,
        });
      }
    }

    for (const run of resort.runs) {
      const seg = run.segments[0];
      if (!seg || seg.points.length === 0) continue;
      const midPt = seg.points[Math.floor(seg.points.length * 0.45)];
      const meta = DIFFICULTY_META[run.difficulty] ?? DIFFICULTY_META.intermediate;
      const tagPrefix = run.isPark
        ? '公园 '
        : run.grooming === 'mogul'
          ? '蘑菇 '
          : run.grooming === 'backcountry'
            ? '野雪 '
            : run.grooming === 'ungroomed'
              ? '不压雪 '
              : '';
      const subtext = `${tagPrefix}${run.metrics.maxSlopeDeg}°`;
      const dotColor = run.isPark ? '#f97316' : meta.hex;
      const { title } = getRunDisplayNames(run, resort.id);
      const el = this.createPill(title, subtext, dotColor, 'run', () => this.onSelectRun(run.id));
      frag.appendChild(el);
      this.items.push({
        id: run.id,
        kind: 'run',
        anchor: new THREE.Vector3(midPt[0], midPt[1] + 24, midPt[2]),
        basePriority: (run.isPark || run.grooming === 'mogul' ? 145 : 100) + run.metrics.length3dM / 30,
        minLength: run.metrics.length3dM,
        isMagicCarpet: false,
        el,
        estWidth: Math.min(164, 48 + title.length * 10 + tagPrefix.length * 9),
        visible: false,
      });
    }

    this.container.appendChild(frag);
    this.cullCooldown = 0;
  }

  public setShowLabels(show: boolean): void {
    this.showLabels = show;
    this.container.style.display = show ? 'block' : 'none';
    if (show) this.cullCooldown = 0;
  }

  public setFilter(filter: DifficultyFilter): void {
    this.filter = filter;
    this.cullCooldown = 0;
  }

  public setSelection(runId: string | null, liftId: string | null, gladeId: string | null = null): void {
    this.selectedRunId = runId;
    this.selectedLiftId = liftId;
    this.selectedGladeId = gladeId;
    for (const item of this.items) {
      const sel =
        (item.kind === 'run' && item.id === runId) ||
        (item.kind === 'lift' && item.id === liftId) ||
        (item.kind === 'glade' && item.id === gladeId);
      item.el.classList.toggle('is-selected', sel);
    }
    this.cullCooldown = 0;
  }

  /**
   * Called every animation frame (60fps):
   * - Updates CSS transforms of all currently visible pills at full 60fps so labels stick like glue
   * - Runs AABB overlap culling only when forced or every ~220ms (paused while dragging so labels don't flicker)
   */
  public update(
    camera: THREE.Camera,
    target: THREE.Vector3,
    width: number,
    height: number,
    resort: ResortData | null,
    dtSec: number,
    isUserDragging: boolean
  ): void {
    if (!this.showLabels || !resort || width <= 0 || height <= 0) return;

    this.cullCooldown -= dtSec;
    const shouldReCull = this.cullCooldown <= 0 && !isUserDragging;

    if (shouldReCull) {
      this.cullCooldown = 0.22;
      const camDist = camera.position.distanceTo(target);
      const minLenForLod = camDist > 4200 ? 1100 : camDist > 2600 ? 650 : 200;

      const runMap = new Map(resort.runs.map((r) => [r.id, r]));
      const candidates: { item: ManagedLabel; sx: number; sy: number; priority: number; selected: boolean }[] = [];

      for (const item of this.items) {
        const selected =
          (item.kind === 'run' && item.id === this.selectedRunId) ||
          (item.kind === 'lift' && item.id === this.selectedLiftId) ||
          (item.kind === 'glade' && item.id === this.selectedGladeId) ||
          (item.kind === 'mid-station' && item.ownerLiftId === this.selectedLiftId);

        if (item.kind === 'lift' && item.isMagicCarpet && !selected) {
          this.setItemVisible(item, false);
          continue;
        }
        if (item.kind === 'mid-station' && !selected && camDist > 3400) {
          this.setItemVisible(item, false);
          continue;
        }
        if (item.kind === 'run') {
          const run = runMap.get(item.id);
          if (!run || !matchesDifficultyFilter(run, this.filter)) {
            this.setItemVisible(item, false);
            continue;
          }
          if (!selected && item.minLength < minLenForLod) {
            this.setItemVisible(item, false);
            continue;
          }
        }

        this.tmpVec.copy(item.anchor).project(camera);
        if (this.tmpVec.z < -1 || this.tmpVec.z > 1) {
          this.setItemVisible(item, false);
          continue;
        }
        const sx = (this.tmpVec.x * 0.5 + 0.5) * width;
        const sy = (-this.tmpVec.y * 0.5 + 0.5) * height;
        if (sx < 34 || sx > width - 34 || sy < 104 || sy > height - 156) {
          this.setItemVisible(item, false);
          continue;
        }

        candidates.push({
          item,
          sx,
          sy,
          priority: selected ? 1200 : item.basePriority,
          selected,
        });
      }

      candidates.sort((a, b) => b.priority - a.priority);
      const placed: { x: number; y: number; w: number; h: number }[] = [];
      const maxLabels = width < 520 ? 12 : 20;
      let shownCount = 0;

      for (const c of candidates) {
        const h = 24;
        const overlaps = placed.some(
          (p) => Math.abs(p.x - c.sx) < (p.w + c.item.estWidth) * 0.5 + 8 && Math.abs(p.y - c.sy) < (p.h + h) * 0.5 + 6
        );
        // Sight test last, so it runs only for the dozen labels that would be shown
        const keep =
          c.selected ||
          (shownCount < maxLabels && !overlaps && !this.sightBlocker?.(camera.position, c.item.anchor));
        if (keep) {
          placed.push({ x: c.sx, y: c.sy, w: c.item.estWidth, h });
          shownCount++;
          this.setItemVisible(c.item, true);
          c.item.el.style.transform = `translate3d(${c.sx.toFixed(1)}px,${c.sy.toFixed(1)}px,0) translate(-50%,-100%)`;
        } else {
          this.setItemVisible(c.item, false);
        }
      }
      return;
    }

    // Fast 60fps transform-only update for already-visible labels (zero DOM/layout thrashing!)
    for (const item of this.items) {
      if (!item.visible) continue;
      this.tmpVec.copy(item.anchor).project(camera);
      if (this.tmpVec.z < -1 || this.tmpVec.z > 1) {
        item.el.style.opacity = '0';
        continue;
      }
      const sx = (this.tmpVec.x * 0.5 + 0.5) * width;
      const sy = (-this.tmpVec.y * 0.5 + 0.5) * height;
      if (sx < -40 || sx > width + 40 || sy < 70 || sy > height + 20) {
        item.el.style.opacity = '0';
        continue;
      }
      item.el.style.opacity = '1';
      item.el.style.transform = `translate3d(${sx.toFixed(1)}px,${sy.toFixed(1)}px,0) translate(-50%,-100%)`;
    }
  }

  private setItemVisible(item: ManagedLabel, visible: boolean): void {
    if (item.visible === visible) return;
    item.visible = visible;
    item.el.style.display = visible ? 'inline-flex' : 'none';
    if (visible) item.el.style.opacity = '1';
  }

  private createPill(
    text: string,
    subtext: string | undefined,
    badgeColor: string,
    kind: 'run' | 'lift' | 'spot' | 'mid-station' | 'glade',
    onClick: () => void,
    liftType?: string
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    const liftClass = liftType ? ` lift-${liftType.replace(/[^a-z0-9_-]/gi, '')}` : '';
    btn.className = `map-label ${kind}${liftClass}`;
    btn.style.display = 'none';

    const dot = document.createElement('span');
    dot.className = 'label-dot';
    dot.style.backgroundColor = badgeColor;
    btn.appendChild(dot);

    const lbl = document.createElement('span');
    lbl.className = 'label-text';
    lbl.textContent = text;
    btn.appendChild(lbl);

    if (subtext) {
      const sub = document.createElement('span');
      sub.className = 'label-sub';
      sub.textContent = subtext;
      btn.appendChild(sub);
    }

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  public clear(): void {
    this.container.innerHTML = '';
    this.items = [];
    this.sightBlocker = null;
  }

  public dispose(): void {
    this.clear();
  }
}
