import { useCallback, useMemo, useRef } from 'react';
import { slopeDegToHex } from '../engine/colors';
import type { ProfilePoint } from '../types/resort';

interface ProfileChartProps {
  profile: ProfilePoint[];
  activeIndex: number | null;
  onChangeIndex: (index: number | null) => void;
}

export function ProfileChart({ profile, activeIndex, onChangeIndex }: ProfileChartProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);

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

    // Slope-colored gradient stops along distance axis
    const stops = coords.map((c) => ({
      offset: `${((c.dist / maxDist) * 100).toFixed(1)}%`,
      color: slopeDegToHex(c.slope),
    }));

    return { width, height, padL, padR, padT, padB, innerW, innerH, maxDist, minE, maxE, coords, linePath, areaPath, stops };
  }, [profile]);

  const updateFromClientX = useCallback(
    (clientX: number) => {
      if (!chart || !svgRef.current) return;
      const rect = svgRef.current.getBoundingClientRect();
      const relX = ((clientX - rect.left) / rect.width) * chart.width;
      const ratio = Math.max(0, Math.min(1, (relX - chart.padL) / chart.innerW));
      const targetDist = ratio * chart.maxDist;

      let bestIdx = 0;
      let bestDiff = Infinity;
      for (let i = 0; i < profile.length; i++) {
        const diff = Math.abs(profile[i][0] - targetDist);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestIdx = i;
        }
      }
      onChangeIndex(bestIdx);
    },
    [chart, profile, onChangeIndex]
  );

  if (!chart) return null;

  const activeCoord =
    activeIndex !== null && chart.coords[activeIndex] ? chart.coords[activeIndex] : null;
  const activePct = activeCoord ? Math.round(Math.tan((activeCoord.slope * Math.PI) / 180) * 100) : 0;

  return (
    <div className="profile-section">
      <div className="profile-header">
        <span className="profile-title">海拔与坡度剖面（拖动联动 3D 位置）</span>
        {activeCoord ? (
          <span className="profile-readout">
            {Math.round(activeCoord.dist)}m · {Math.round(activeCoord.elev)}m ·{' '}
            <strong style={{ color: slopeDegToHex(activeCoord.slope) }}>
              {activeCoord.slope.toFixed(1)}° ({activePct}%)
            </strong>
          </span>
        ) : (
          <span className="profile-hint">左右滑动查看各段坡度</span>
        )}
      </div>

      <svg
        ref={svgRef}
        className="profile-svg"
        viewBox={`0 0 ${chart.width} ${chart.height}`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          updateFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (e.buttons > 0 || e.pointerType === 'touch') {
            updateFromClientX(e.clientX);
          }
        }}
        onPointerLeave={() => {
          // Keep last tapped point on touch; clear only on mouse leave without drag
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

        {/* Interactive scrubber needle */}
        {activeCoord && (
          <g>
            <line
              x1={activeCoord.x}
              y1={chart.padT - 2}
              x2={activeCoord.x}
              y2={chart.padT + chart.innerH}
              stroke="#38bdf8"
              strokeWidth="1.5"
              strokeDasharray="3 2"
            />
            <circle
              cx={activeCoord.x}
              cy={activeCoord.y}
              r="5"
              fill="#ffffff"
              stroke={slopeDegToHex(activeCoord.slope)}
              strokeWidth="2.5"
            />
          </g>
        )}
      </svg>
    </div>
  );
}
