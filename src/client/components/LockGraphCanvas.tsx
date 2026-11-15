import React, { useMemo, useState } from 'react';
import { Maximize2, Network, ZoomIn, ZoomOut } from 'lucide-react';
import type { DeadlockCycle, GraphEdge, GraphNode } from '../../shared/types';

interface LockGraphCanvasProps {
  nodes: GraphNode[];
  edges: GraphEdge[];
  cycles: DeadlockCycle[];
  selectedNodeId: string | null;
  onSelectNode: (id: string | null) => void;
}

interface PositionedNode extends GraphNode {
  x: number;
  y: number;
  /** Half the drawn width: the circle radius for workers, half the box width for locks. */
  halfWidth: number;
  halfHeight: number;
  displayLabel: string;
}

interface Box {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

// Approximate glyph advances for the SVG text classes below (12px JetBrains Mono, 10.5px Inter).
const NODE_CHAR_WIDTH = 7.2;
const EDGE_LABEL_CHAR_WIDTH = 5.6;
const WORKER_RADIUS = { min: 38, max: 66 };
const LOCK_HALF_WIDTH = { min: 62, max: 100 };
const LOCK_HALF_HEIGHT = 27;
const NODE_TEXT_PADDING = 14;
// Distance the deadlock ring is drawn outside the node outline.
const CYCLE_RING_OFFSET = 8;
// Positions along an edge (Bezier parameter t) tried for its label, best first.
const LABEL_POSITIONS = [0.5, 0.4, 0.6, 0.32, 0.68, 0.25, 0.75];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function truncateLabel(label: string, maxChars: number): string {
  return label.length <= maxChars ? label : `${label.slice(0, Math.max(1, maxChars - 1))}…`;
}

/** The label to draw (truncated if it cannot fit at the maximum size) and the half width it needs. */
function measureNode(node: GraphNode): Pick<PositionedNode, 'halfWidth' | 'displayLabel'> {
  const { min, max } = node.type === 'WORKER' ? WORKER_RADIUS : LOCK_HALF_WIDTH;
  const maxChars = Math.floor((2 * max - NODE_TEXT_PADDING) / NODE_CHAR_WIDTH);
  const displayLabel = truncateLabel(node.label, maxChars);
  return {
    displayLabel,
    halfWidth: clamp(Math.ceil((displayLabel.length * NODE_CHAR_WIDTH + NODE_TEXT_PADDING) / 2), min, max),
  };
}

/**
 * Orders nodes around the layout ellipse. Members of each deadlock cycle are placed consecutively in
 * cycle order, so the cycle is drawn as a ring whose edges run between neighbours instead of all
 * crossing the centre. Remaining nodes follow depth-first so connected nodes stay close together.
 */
function layoutOrder(nodes: GraphNode[], edges: GraphEdge[], cycles: DeadlockCycle[]): GraphNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const neighbours = new Map<string, string[]>(nodes.map((node) => [node.id, []]));
  for (const edge of edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
    neighbours.get(edge.from)?.push(edge.to);
    neighbours.get(edge.to)?.push(edge.from);
  }

  const ordered: GraphNode[] = [];
  const seen = new Set<string>();
  const place = (id: string): boolean => {
    const node = byId.get(id);
    if (!node || seen.has(id)) return false;
    seen.add(id);
    ordered.push(node);
    return true;
  };

  for (const cycle of cycles) {
    for (const id of cycle.cycleNodes) place(id);
  }
  for (const start of nodes) {
    const stack = [start.id];
    while (stack.length > 0) {
      const id = stack.pop() as string;
      if (!place(id)) continue;
      const next = neighbours.get(id) ?? [];
      for (let i = next.length - 1; i >= 0; i -= 1) {
        if (!seen.has(next[i])) stack.push(next[i]);
      }
    }
  }
  return ordered;
}

/** Distance from a node's centre to just outside its outline (and cycle ring) along a unit direction. */
function outlineDistance(node: PositionedNode, ux: number, uy: number): number {
  const ring = node.inCycle ? CYCLE_RING_OFFSET : 0;
  const gap = 4;
  if (node.type === 'WORKER') return node.halfWidth + ring + gap;
  const hw = node.halfWidth + ring + gap;
  const hh = node.halfHeight + ring + gap;
  return Math.min(ux === 0 ? Infinity : hw / Math.abs(ux), uy === 0 ? Infinity : hh / Math.abs(uy));
}

function overlapArea(a: Box, b: Box, margin: number): number {
  const ox = (a.w + b.w) / 2 + margin - Math.abs(a.cx - b.cx);
  const oy = (a.h + b.h) / 2 + margin - Math.abs(a.cy - b.cy);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

export const LockGraphCanvas: React.FC<LockGraphCanvasProps> = ({
  nodes,
  edges,
  cycles,
  selectedNodeId,
  onSelectNode,
}) => {
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number>(1);

  const width = 860;
  const height = 520;
  const centerX = width / 2;
  const centerY = height / 2 - 6;

  // Space nodes generously so labels and edges never crowd each other
  const positionedNodes: PositionedNode[] = useMemo(() => {
    const ordered = layoutOrder(nodes, edges, cycles);
    const count = Math.max(ordered.length, 1);
    const measured = ordered.map(measureNode);
    // Every node of a type shares the size its longest label needs, so the graph reads evenly.
    const sharedHalfWidth = { WORKER: 0, RESOURCE: 0 };
    ordered.forEach((node, index) => {
      sharedHalfWidth[node.type] = Math.max(sharedHalfWidth[node.type], measured[index].halfWidth);
    });
    // Keep the top and bottom nodes, including their cycle ring, inside the canvas.
    const tallestHalf = Math.max(sharedHalfWidth.WORKER, LOCK_HALF_HEIGHT) + CYCLE_RING_OFFSET;
    const radiusX = Math.min(285, 165 + count * 22);
    const radiusY = Math.min(175, 115 + count * 14, centerY - tallestHalf - 12);
    return ordered.map((node, index) => {
      const angle = (2 * Math.PI * index) / count - Math.PI / 2;
      const halfWidth = sharedHalfWidth[node.type];
      return {
        ...node,
        displayLabel: measured[index].displayLabel,
        halfWidth,
        halfHeight: node.type === 'WORKER' ? halfWidth : LOCK_HALF_HEIGHT,
        x: Math.round(centerX + radiusX * Math.cos(angle)),
        y: Math.round(centerY + radiusY * Math.sin(angle)),
      };
    });
  }, [nodes, edges, cycles, centerX, centerY]);

  const nodeMap = useMemo(() => {
    const map = new Map<string, PositionedNode>();
    for (const node of positionedNodes) {
      map.set(node.id, node);
    }
    return map;
  }, [positionedNodes]);

  // Edge paths plus label positions. Each label takes the first spot along its edge that does not
  // overlap a label placed before it or any node; if none is free it takes the least-overlapping one.
  const edgeLayouts = useMemo(() => {
    const nodeBoxes: Box[] = positionedNodes.map((node) => {
      const ring = node.inCycle ? CYCLE_RING_OFFSET : 0;
      return { cx: node.x, cy: node.y, w: 2 * (node.halfWidth + ring), h: 2 * (node.halfHeight + ring) };
    });
    const placedLabels: Box[] = [];

    return edges.flatMap((edge, idx) => {
      const source = nodeMap.get(edge.from);
      const target = nodeMap.get(edge.to);
      if (!source || !target) return [];

      const hasReverseEdge = edges.some(
        (other, otherIdx) =>
          otherIdx !== idx && other.from === edge.to && other.to === edge.from,
      );

      const dx = target.x - source.x;
      const dy = target.y - source.y;
      const dist = Math.hypot(dx, dy) || 1;
      const ux = dx / dist;
      const uy = dy / dist;
      const nx = -uy;
      const ny = ux;

      const padStart = outlineDistance(source, ux, uy);
      const padEnd = outlineDistance(target, ux, uy);

      const curveOffset = hasReverseEdge ? 32 : 0;
      const startX = source.x + ux * padStart + nx * (curveOffset * 0.25);
      const startY = source.y + uy * padStart + ny * (curveOffset * 0.25);
      const endX = target.x - ux * padEnd + nx * (curveOffset * 0.25);
      const endY = target.y - uy * padEnd + ny * (curveOffset * 0.25);

      const ctrlX = (startX + endX) / 2 + nx * curveOffset;
      const ctrlY = (startY + endY) / 2 + ny * curveOffset;

      const text = `${edge.relation === 'HOLDS' ? 'holds lock' : 'waiting for'} (L${edge.line})`;
      const labelWidth = Math.round(text.length * EDGE_LABEL_CHAR_WIDTH + 18);
      let label: Box = { cx: 0, cy: 0, w: labelWidth, h: 19 };
      let bestCost = Infinity;
      for (const t of LABEL_POSITIONS) {
        const s = 1 - t;
        const candidate: Box = {
          cx: s * s * startX + 2 * s * t * ctrlX + t * t * endX,
          cy: s * s * startY + 2 * s * t * ctrlY + t * t * endY,
          w: labelWidth,
          h: 19,
        };
        let cost = 0;
        for (const other of placedLabels) cost += overlapArea(candidate, other, 4);
        for (const other of nodeBoxes) cost += overlapArea(candidate, other, 2);
        if (cost < bestCost) {
          label = candidate;
          bestCost = cost;
        }
        if (cost === 0) break;
      }
      placedLabels.push(label);

      return [{
        key: `${edge.from}->${edge.to}:${edge.relation}:${idx}`,
        edge,
        pathData: `M ${startX} ${startY} Q ${ctrlX} ${ctrlY} ${endX} ${endY}`,
        stroke: edge.inCycle ? '#f43f5e' : edge.relation === 'HOLDS' ? '#10b981' : '#f59e0b',
        markerEnd: edge.inCycle
          ? 'url(#arrow-cycle)'
          : edge.relation === 'HOLDS'
            ? 'url(#arrow-holds)'
            : 'url(#arrow-waits)',
        label,
        text,
      }];
    });
  }, [edges, nodeMap, positionedNodes]);

  const activeNode = useMemo(() => {
    const targetId = hoveredNodeId ?? selectedNodeId;
    if (!targetId) return null;
    return nodeMap.get(targetId) ?? null;
  }, [hoveredNodeId, selectedNodeId, nodeMap]);

  const hasDeadlock = cycles.length > 0;

  return (
    <div className="flex flex-col h-full min-h-[520px] bg-slate-900/50 border border-slate-800/60 rounded-2xl shadow-xl overflow-hidden">
      {/* Clean Header Bar */}
      <div className="px-6 py-4 flex items-center justify-between gap-4 border-b border-slate-800/60 bg-slate-950/40">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center shrink-0">
            <Network className="w-4 h-4 text-cyan-400" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-100">
              Visual Lock Map
            </h2>
            <p className="text-xs text-slate-400">
              Click any worker or lock resource to highlight its connections
            </p>
          </div>
        </div>

        {/* Zoom Controls */}
        <div className="flex items-center gap-1.5 bg-slate-950/80 border border-slate-800/60 rounded-xl p-1">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.75, Number((z - 0.12).toFixed(2))))}
            disabled={zoom <= 0.75}
            title="Zoom Out"
            aria-label="Zoom Out"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70 active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none transition-all cursor-pointer"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="px-2 text-xs font-mono tabular-nums text-slate-300">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(1.35, Number((z + 0.12).toFixed(2))))}
            disabled={zoom >= 1.35}
            title="Zoom In"
            aria-label="Zoom In"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70 active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none transition-all cursor-pointer"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              onSelectNode(null);
            }}
            title="Reset View"
            aria-label="Reset View"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70 active:scale-[0.98] transition-all cursor-pointer"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Spacious SVG Viewport */}
      <div className="relative flex-1 min-h-[460px] sre-dot-matrix flex items-center justify-center overflow-hidden">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-full select-none"
          aria-label="Wait-For Graph SVG Canvas"
        >
          <defs>
            <filter id="glow-rose" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="5" result="blur" />
              <feComposite in="SourceGraphic" in2="blur" operator="over" />
            </filter>
            <filter id="glow-cyan" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="4" result="blur" />
              <feComposite in="SourceGraphic" in2="blur" operator="over" />
            </filter>
            <marker
              id="arrow-cycle"
              markerUnits="userSpaceOnUse"
              viewBox="0 0 12 12"
              refX="10"
              refY="6"
              markerWidth="12"
              markerHeight="12"
              orient="auto-start-reverse"
            >
              <path d="M 1 2 L 11 6 L 1 10 z" fill="#f43f5e" fillOpacity="1" />
            </marker>
            <marker
              id="arrow-holds"
              markerUnits="userSpaceOnUse"
              viewBox="0 0 12 12"
              refX="10"
              refY="6"
              markerWidth="11"
              markerHeight="11"
              orient="auto-start-reverse"
            >
              <path d="M 1 2 L 11 6 L 1 10 z" fill="#10b981" fillOpacity="1" />
            </marker>
            <marker
              id="arrow-waits"
              markerUnits="userSpaceOnUse"
              viewBox="0 0 12 12"
              refX="10"
              refY="6"
              markerWidth="11"
              markerHeight="11"
              orient="auto-start-reverse"
            >
              <path d="M 1 2 L 11 6 L 1 10 z" fill="#f59e0b" fillOpacity="1" />
            </marker>
          </defs>

          <g
            style={{
              transform: `scale(${zoom})`,
              transformOrigin: `${centerX}px ${centerY}px`,
              transition: 'transform 300ms cubic-bezier(0.16, 1, 0.3, 1)',
            }}
          >
            {/* Directed Edges */}
            {edgeLayouts.map(({ key, edge, pathData, stroke, markerEnd }) => (
              <g key={key}>
                {edge.inCycle && (
                  <path
                    d={pathData}
                    fill="none"
                    stroke="#f43f5e"
                    strokeWidth={7}
                    strokeOpacity={0.14}
                  />
                )}
                <path
                  d={pathData}
                  fill="none"
                  stroke={stroke}
                  strokeOpacity={1}
                  strokeWidth={edge.inCycle ? 3 : 2.25}
                  className={
                    edge.inCycle
                      ? 'animate-dash-flow'
                      : edge.relation === 'WAITS_FOR'
                        ? 'animate-wait-dash'
                        : undefined
                  }
                  markerEnd={markerEnd}
                />
              </g>
            ))}

            {/* Edge labels go above every edge so no line is drawn across a label */}
            {edgeLayouts.map(({ key, label, stroke, text }) => (
              <g key={`${key}:label`} transform={`translate(${label.cx}, ${label.cy})`} className="pointer-events-none">
                <rect
                  x={-label.w / 2}
                  y={-label.h / 2}
                  width={label.w}
                  height={label.h}
                  rx={6}
                  fill="#090D16"
                  fillOpacity={0.94}
                  stroke={stroke}
                  strokeOpacity={0.45}
                  strokeWidth={1}
                />
                <text
                  y={3.5}
                  textAnchor="middle"
                  className="text-[10.5px] font-sans font-medium fill-slate-200"
                >
                  {text}
                </text>
              </g>
            ))}

            {/* Large, Spacious Worker & Lock Nodes */}
            {positionedNodes.map((node) => {
              const isSelected = selectedNodeId === node.id;
              const isHovered = hoveredNodeId === node.id;
              const isHighlighted = isSelected || isHovered;

              const strokeColor = node.inCycle
                ? '#f43f5e'
                : node.type === 'WORKER'
                  ? '#38bdf8'
                  : '#f59e0b';
              const fillColor = node.inCycle
                ? '#3b0718'
                : node.type === 'WORKER'
                  ? '#082f49'
                  : '#1e293b';

              return (
                <g
                  key={node.id}
                  transform={`translate(${node.x}, ${node.y})`}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  aria-label={`${node.type === 'WORKER' ? 'Worker' : 'Lock'} ${node.label}${node.inCycle ? ', part of a deadlock cycle' : ''}`}
                  onClick={() => onSelectNode(isSelected ? null : node.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onSelectNode(isSelected ? null : node.id);
                    }
                  }}
                  onFocus={() => setHoveredNodeId(node.id)}
                  onBlur={() => setHoveredNodeId((prev) => (prev === node.id ? null : prev))}
                  onMouseEnter={() => setHoveredNodeId(node.id)}
                  onMouseLeave={() => setHoveredNodeId((prev) => (prev === node.id ? null : prev))}
                  className="cursor-pointer transition-opacity duration-200 focus:outline-none"
                >
                  {node.displayLabel !== node.label && <title>{node.label}</title>}
                  {node.inCycle &&
                    (node.type === 'WORKER' ? (
                      <circle
                        r={node.halfWidth + CYCLE_RING_OFFSET}
                        fill="none"
                        stroke="#f43f5e"
                        strokeWidth={2}
                        className="animate-node-ring pointer-events-none"
                      />
                    ) : (
                      <rect
                        x={-(node.halfWidth + CYCLE_RING_OFFSET)}
                        y={-(node.halfHeight + CYCLE_RING_OFFSET)}
                        width={2 * (node.halfWidth + CYCLE_RING_OFFSET)}
                        height={2 * (node.halfHeight + CYCLE_RING_OFFSET)}
                        rx={14}
                        fill="none"
                        stroke="#f43f5e"
                        strokeWidth={2}
                        className="animate-node-ring pointer-events-none"
                      />
                    ))}

                  {node.type === 'WORKER' ? (
                    <circle
                      r={node.halfWidth}
                      fill={fillColor}
                      stroke={strokeColor}
                      strokeWidth={isHighlighted || node.inCycle ? 3 : 2.25}
                      filter={
                        node.inCycle
                          ? 'url(#glow-rose)'
                          : isHighlighted
                            ? 'url(#glow-cyan)'
                            : undefined
                      }
                    />
                  ) : (
                    <rect
                      x={-node.halfWidth}
                      y={-node.halfHeight}
                      width={2 * node.halfWidth}
                      height={2 * node.halfHeight}
                      rx={12}
                      fill={fillColor}
                      stroke={strokeColor}
                      strokeWidth={isHighlighted || node.inCycle ? 3 : 2.25}
                      filter={node.inCycle ? 'url(#glow-rose)' : undefined}
                    />
                  )}

                  <text
                    y={-2}
                    textAnchor="middle"
                    className="text-xs font-mono font-bold fill-slate-100 pointer-events-none"
                  >
                    {node.displayLabel}
                  </text>
                  <text
                    y={13}
                    textAnchor="middle"
                    className="text-[10px] font-sans font-medium fill-slate-400 pointer-events-none"
                  >
                    {node.type === 'WORKER' ? 'Worker' : 'Shared Lock'}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>

        {/* Subtle Hover Pill (Top-Left, non-clipping & pointer-events-none) */}
        {activeNode && (
          <div className="absolute top-4 left-4 z-20 px-3.5 py-2 rounded-xl bg-slate-900/95 border border-slate-700/80 shadow-xl backdrop-blur-md text-xs pointer-events-none flex items-center gap-2.5">
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                activeNode.inCycle
                  ? 'bg-rose-500'
                  : activeNode.type === 'WORKER'
                    ? 'bg-sky-400'
                    : 'bg-amber-400'
              }`}
            />
            <span className="font-mono font-bold text-slate-100">{activeNode.label}</span>
            <span className="text-slate-400">•</span>
            <span className={activeNode.inCycle ? 'text-rose-400 font-semibold' : 'text-emerald-400'}>
              {activeNode.inCycle ? 'Stuck in Deadlock Loop' : 'Healthy / Acyclic'}
            </span>
          </div>
        )}
      </div>

      {/* Legend sits below the canvas rather than over it, so it never covers a node */}
      <div className="px-6 py-3 border-t border-slate-800/60 bg-slate-950/40">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-200">
          <span className="flex items-center gap-2">
            <span className="w-3 h-3 rounded-full bg-sky-400 inline-block" />
            Worker / Service
          </span>
          <span className="flex items-center gap-2">
            <span className="w-3 h-3 rounded-xs bg-amber-400 inline-block" />
            Shared Resource / Lock
          </span>
          <span className="flex items-center gap-2">
            <span
              className={`w-3 h-3 rounded-full inline-block ${
                hasDeadlock ? 'bg-rose-500 animate-pulse' : 'bg-rose-500/70'
              }`}
            />
            Deadlock Loop
          </span>
        </div>
      </div>
    </div>
  );
};

export default LockGraphCanvas;
