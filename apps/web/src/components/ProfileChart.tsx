import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { sampleProfileAtDistance } from '../engine/cameraMath';
import { getSlopeAccentColor, slopeDegToHex } from '../engine/colors';
import {
  scrubProfileDistance,
  startProfileFlythrough,
  stopProfileFlythrough,
} from '../engine/profileFlythroughBridge';
import type { ProfilePoint } from '../types/resort';

interface ProfileChartProps {
  profile: ProfilePoint[];
  activeIndex: number | null;
  onChangeIndex: (index: number | null) => void;
}

export function ProfileChart({ profile }: ProfileChartProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const needleGroupRef = useRef<SVGGElement | null>(null);
  const needleLineRef = useRef<SVGLineElement | null>(null);
  const needleCircleRef = useRef<SVGCircleElement | null>(null);
  const readoutRef = useRef<HTMLSpanElement | null>(null);
  const hintRef = useRef<HTMLSpanElement | null>(null);

  const [playing, setPlaying] = useState(false);
  const activeDistRef = useRef<number | null>(null);

  const chart = useMemo(() => {
    if (profile.length < 2) return null;
    const width = 340;
    const height = 108;
    const padL = 34;
    const padR = 10;
    const padT = 12;
    const padB = 22;
    const innerW = width - padL - padR;
    const innerH = height - padT - padB;

    const maxDist = Math.max(1, profile[profile.length - 1][0]);
    const elevs = profile.map((p) => p[1]);
    const minE = Math.min(...elevs);
    const maxE = Math.max(...elevs);
    const eSpan = Math.max(20, maxE - minE);

    const coords = profile.map((p) => {
      const x = padL + (p[0] / maxDist) * innerW;
      const y = padT + (1 - (p[1] - minE) / eSpan) * innerH;
      return { x, y, dist: p[0], elev: p[1], slope: p[2] };
    });

    const linePath = coords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
      .join(' ');
    const areaPath = `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(padT + innerH).toFixed(1)} L${coords[0].x.toFixed(1)},${(padT + innerH).toFixed(1)} Z`;

    const stops = coords.map((c) => ({
      offset: `${((c.dist / maxDist) * 100).toFixed(1)}%`,
      color: slopeDegToHex(c.slope),
    }));

    return {
      width,
      height,
      padL,
      padR,
      padT,
      padB,
      innerW,
      innerH,
      maxDist,
      minE,
      maxE,
      eSpan,
      coords,
      linePath,
      areaPath,
      stops,
    };
  }, [profile]);

  // Direct-DOM needle + readout sync (runs cleanly at 60fps with zero React re-renders)
  const syncNeedleDom = useCallback(
    (distM: number | null) => {
      activeDistRef.current = distM;
      const g = needleGroupRef.current;
      const line = needleLineRef.current;
      const circle = needleCircleRef.current;
      const readout = readoutRef.current;
      const hint = hintRef.current;

      if (!chart || distM === null) {
        if (g) g.style.display = 'none';
        if (readout) readout.style.display = 'none';
        if (hint) hint.style.display = '';
        return;
      }

      const sample = sampleProfileAtDistance(profile, distM);
      if (!sample) return;

      const x = chart.padL + (sample.distM / chart.maxDist) * chart.innerW;
      const y = chart.padT + (1 - (sample.elevM - chart.minE) / chart.eSpan) * chart.innerH;
      const color = slopeDegToHex(sample.slopeDeg);
      const pct = Math.round(Math.tan((sample.slopeDeg * Math.PI) / 180) * 100);

      if (g) g.style.display = '';
      if (line) {
        line.setAttribute('x1', x.toFixed(1));
        line.setAttribute('x2', x.toFixed(1));
      }
      if (circle) {
        circle.setAttribute('cx', x.toFixed(1));
        circle.setAttribute('cy', y.toFixed(1));
        circle.setAttribute('stroke', color);
      }
      if (hint) hint.style.display = 'none';
      if (readout) {
        readout.style.display = '';
        readout.innerHTML = `${Math.round(sample.distM)}m · ${Math.round(sample.elevM)}m · <strong style="color:${getSlopeAccentColor(color)}">${sample.slopeDeg.toFixed(1)}° (${pct}%)</strong>`;
      }
    },
    [chart, profile]
  );

  // Stop flythrough & reset cursor cleanly when switching runs or unmounting
  useEffect(() => {
    setPlaying(false);
    syncNeedleDom(null);
    stopProfileFlythrough();
    return () => {
      stopProfileFlythrough();
    };
  }, [profile, syncNeedleDom]);

  const updateFromClientX = useCallback(
    (clientX: number) => {
      if (!chart || !svgRef.current) return;
      const rect = svgRef.current.getBoundingClientRect();
      const relX = ((clientX - rect.left) / rect.width) * chart.width;
      const ratio = Math.max(0, Math.min(1, (relX - chart.padL) / chart.innerW));
      const targetDist = ratio * chart.maxDist;

      syncNeedleDom(targetDist);
      scrubProfileDistance(profile, targetDist);
    },
    [chart, profile, syncNeedleDom]
  );

  const handleTogglePlay = useCallback(() => {
    if (!chart) return;
    if (playing) {
      stopProfileFlythrough();
      setPlaying(false);
      return;
    }
    const startDist =
      activeDistRef.current === null || activeDistRef.current >= chart.maxDist - 5
        ? 0
        : activeDistRef.current;
    setPlaying(true);
    startProfileFlythrough(
      profile,
      startDist,
      (distM) => syncNeedleDom(distM),
      () => setPlaying(false)
    );
  }, [chart, playing, profile, syncNeedleDom]);

  if (!chart) return null;

  return (
    <div className="profile-section">
      <div className="profile-header">
        <div className="profile-title-group">
          <button
            type="button"
            className={`profile-play-btn ${playing ? 'is-playing' : ''}`}
            onClick={handleTogglePlay}
            aria-label={playing ? '暂停顺坡漫游' : '自动播放顺坡视角'}
            title={playing ? '暂停' : '自动播放顺坡 3D 滑行视角'}
          >
            {playing ? <Pause size={11} /> : <Play size={11} />}
          </button>
          <span className="profile-title">海拔与坡度剖面</span>
        </div>
        <span ref={readoutRef} className="profile-readout" style={{ display: 'none' }} />
        <span ref={hintRef} className="profile-hint">
          拖动或播放顺坡 3D 视角
        </span>
      </div>

      <svg
        ref={svgRef}
        className="profile-svg"
        viewBox={`0 0 ${chart.width} ${chart.height}`}
        onPointerDown={(e) => {
          if (playing) {
            stopProfileFlythrough();
            setPlaying(false);
          }
          e.currentTarget.setPointerCapture(e.pointerId);
          updateFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (e.buttons > 0 || e.pointerType === 'touch') {
            updateFromClientX(e.clientX);
          }
        }}
      >
        <defs>
          <linearGradient id="slopeLineGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            {chart.stops.map((st, idx) => (
              <stop key={idx} offset={st.offset} stopColor={st.color} />
            ))}
          </linearGradient>
          <linearGradient id="slopeAreaGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            {chart.stops.map((st, idx) => (
              <stop key={idx} offset={st.offset} stopColor={st.color} stopOpacity="0.28" />
            ))}
          </linearGradient>
        </defs>

        {/* Horizontal elevation guide lines */}
        <line
          x1={chart.padL}
          y1={chart.padT}
          x2={chart.width - chart.padR}
          y2={chart.padT}
          className="grid-line"
        />
        <line
          x1={chart.padL}
          y1={chart.padT + chart.innerH / 2}
          x2={chart.width - chart.padR}
          y2={chart.padT + chart.innerH / 2}
          className="grid-line"
        />
        <line
          x1={chart.padL}
          y1={chart.padT + chart.innerH}
          x2={chart.width - chart.padR}
          y2={chart.padT + chart.innerH}
          className="grid-line"
        />

        {/* Y axis labels */}
        <text x={chart.padL - 4} y={chart.padT + 4} textAnchor="end" className="axis-text">
          {Math.round(chart.maxE)}m
        </text>
        <text x={chart.padL - 4} y={chart.padT + chart.innerH + 3} textAnchor="end" className="axis-text">
          {Math.round(chart.minE)}m
        </text>

        {/* X axis labels */}
        <text x={chart.padL} y={chart.height - 4} textAnchor="start" className="axis-text">
          起点 0m
        </text>
        <text x={chart.width - chart.padR} y={chart.height - 4} textAnchor="end" className="axis-text">
          终点 {(chart.maxDist / 1000).toFixed(2)}km
        </text>

        {/* Area & slope-colored elevation stroke */}
        <path d={chart.areaPath} fill="url(#slopeAreaGrad)" />
        <path d={chart.linePath} fill="none" stroke="url(#slopeLineGrad)" strokeWidth="3" strokeLinecap="round" />

        {/* Interactive 60fps direct-DOM scrubber needle */}
        <g ref={needleGroupRef} style={{ display: 'none' }}>
          <line
            ref={needleLineRef}
            x1={chart.padL}
            y1={chart.padT - 2}
            x2={chart.padL}
            y2={chart.padT + chart.innerH}
            stroke="#38bdf8"
            strokeWidth="1.5"
            strokeDasharray="3 2"
          />
          <circle
            ref={needleCircleRef}
            cx={chart.padL}
            cy={chart.padT}
            r="5"
            fill="#ffffff"
            stroke="#38bdf8"
            strokeWidth="2.5"
          />
        </g>
      </svg>
    </div>
  );
}
