import { useEffect, useRef, useState } from 'react';
import cytoscape, { Core } from 'cytoscape';
import { Maximize2, RefreshCw, ZoomIn, ZoomOut } from 'lucide-react';
import type { GraphEdgeData, GraphNodeData, GraphNodeRole } from '../types';

interface CytoscapeGraphProps {
  nodes: GraphNodeData[];
  edges: GraphEdgeData[];
  layout?: 'breadthfirst' | 'cose' | 'circle';
  heightClass?: string;
  emptyMessage?: string;
  legendRoles?: GraphNodeRole[];
}

const ROLE_COLORS: Record<GraphNodeRole, { bg: string; border: string; shape: string; label: string }> = {
  skill: { bg: '#0284c7', border: '#38bdf8', shape: 'round-rectangle', label: 'Skill' },
  step: { bg: '#059669', border: '#34d399', shape: 'ellipse', label: 'Step' },
  tool: { bg: '#4f46e5', border: '#818cf8', shape: 'round-hexagon', label: 'Tool' },
  flag: { bg: '#d97706', border: '#fbbf24', shape: 'diamond', label: 'Flag' },
  example: { bg: '#0d9488', border: '#2dd4bf', shape: 'round-tag', label: 'Example' },
  claim: { bg: '#2563eb', border: '#60a5fa', shape: 'round-rectangle', label: 'Claim' },
  trace: { bg: '#475569', border: '#94a3b8', shape: 'rectangle', label: 'TraceRun' },
  alert_red: { bg: '#dc2626', border: '#f87171', shape: 'ellipse', label: 'Fail / Direct Patch' },
  alert_amber: { bg: '#d97706', border: '#fcd34d', shape: 'ellipse', label: 'Drift / Transitive' },
  alert_purple: { bg: '#9333ea', border: '#c084fc', shape: 'diamond', label: 'Undocumented / Conflict' },
};

const EDGE_COLORS: Record<string, string> = {
  depends: '#38bdf8',
  tool: '#818cf8',
  flag: '#fbbf24',
  example: '#2dd4bf',
  conflict: '#f43f5e',
  trace: '#ef4444',
  claim: '#60a5fa',
  skill: '#475569',
};

export function CytoscapeGraph({
  nodes,
  edges,
  layout = 'breadthfirst',
  heightClass = 'h-[430px]',
  emptyMessage = 'Run a query to populate the graph view.',
  legendRoles = ['skill', 'step', 'tool', 'flag', 'example'],
}: CytoscapeGraphProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cyRef = useRef<Core | null>(null);
  const [selectedNode, setSelectedNode] = useState<GraphNodeData | null>(null);

  useEffect(() => {
    setSelectedNode(null);
    const el = containerRef.current;
    if (!el) return;

    if (cyRef.current) {
      cyRef.current.destroy();
      cyRef.current = null;
    }

    if (nodes.length === 0) return;

    const validNodeIds = new Set(nodes.map((n) => n.id));
    const safeEdges = edges.filter((e) => validNodeIds.has(e.source) && validNodeIds.has(e.target));

    const cy = cytoscape({
      container: el,
      elements: [
        ...nodes.map((n) => {
          const style = ROLE_COLORS[n.role] ?? ROLE_COLORS.step;
          return {
            data: {
              id: n.id,
              label: n.label,
              role: n.role,
              bg: style.bg,
              border: style.border,
              shape: style.shape,
              raw: n,
            },
          };
        }),
        ...safeEdges.map((e) => ({
          data: {
            id: e.id,
            source: e.source,
            target: e.target,
            label: e.label,
            color: EDGE_COLORS[e.kind ?? 'depends'] ?? '#64748b',
            isConflict: e.kind === 'conflict' || e.kind === 'trace',
          },
        })),
      ],
      style: [
        {
          selector: 'node',
          style: {
            label: 'data(label)',
            'background-color': 'data(bg)',
            'border-color': 'data(border)',
            'border-width': 2,
            shape: 'data(shape)' as never,
            color: '#f8fafc',
            'font-size': '10px',
            'font-family': '"IBM Plex Mono", monospace',
            'text-valign': 'bottom',
            'text-margin-y': 5,
            'text-wrap': 'wrap',
            'text-max-width': '115px',
            'text-background-color': '#0b101b',
            'text-background-opacity': 0.85,
            'text-background-padding': '2px',
            width: 30,
            height: 30,
          },
        },
        {
          selector: 'node:selected',
          style: {
            'border-width': 4,
            'border-color': '#ffffff',
            width: 36,
            height: 36,
          },
        },
        {
          selector: 'edge',
          style: {
            width: 1.8,
            'line-color': 'data(color)',
            'target-arrow-color': 'data(color)',
            'target-arrow-shape': 'triangle',
            'curve-style': 'bezier',
            label: 'data(label)',
            'font-size': '8px',
            'font-family': '"IBM Plex Mono", monospace',
            color: '#cbd5e1',
            'text-rotation': 'autorotate',
            'text-background-color': '#0b101b',
            'text-background-opacity': 0.85,
            'text-background-padding': '1px',
          },
        },
        {
          selector: 'edge[?isConflict]',
          style: {
            width: 2.6,
            'line-style': 'dashed',
          },
        },
      ],
      layout:
        layout === 'cose'
          ? {
              name: 'cose',
              animate: false,
              nodeRepulsion: () => 8500,
              idealEdgeLength: () => 95,
              padding: 28,
            }
          : layout === 'circle'
          ? {
              name: 'circle',
              animate: false,
              padding: 28,
            }
          : {
              name: 'breadthfirst',
              directed: true,
              spacingFactor: 1.3,
              padding: 28,
              animate: false,
            },
      minZoom: 0.25,
      maxZoom: 2.5,
    });

    cy.on('tap', 'node', (evt) => {
      const raw = evt.target.data('raw') as GraphNodeData | undefined;
      setSelectedNode(raw ?? null);
    });

    cy.on('tap', (evt) => {
      if (evt.target === cy) setSelectedNode(null);
    });

    cyRef.current = cy;

    return () => {
      cy.destroy();
      cyRef.current = null;
    };
  }, [nodes, edges, layout]);

  const runRelayout = () => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.layout(
      layout === 'cose'
        ? { name: 'cose', animate: true, padding: 28 }
        : layout === 'circle'
        ? { name: 'circle', animate: true, padding: 28 }
        : { name: 'breadthfirst', directed: true, spacingFactor: 1.3, animate: true, padding: 28 }
    ).run();
  };

  return (
    <div className="relative flex flex-col rounded-lg border border-slate-800 bg-slate-950/90 overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70 px-3 py-2">
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300">
          {legendRoles.map((role) => {
            const info = ROLE_COLORS[role];
            return (
              <span key={role} className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full border"
                  style={{ backgroundColor: info.bg, borderColor: info.border }}
                />
                <span>{info.label}</span>
              </span>
            );
          })}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => cyRef.current?.zoom((cyRef.current?.zoom() ?? 1) * 1.2)}
            title="Zoom in"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => cyRef.current?.zoom((cyRef.current?.zoom() ?? 1) * 0.8)}
            title="Zoom out"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => cyRef.current?.fit(undefined, 28)}
            title="Fit graph"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={runRelayout}
            title="Re-run layout"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className={`relative w-full ${heightClass}`}>
        <div ref={containerRef} className="h-full w-full" />
        {nodes.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-slate-400">
            {emptyMessage}
          </div>
        )}
        {selectedNode && (
          <div className="absolute right-3 top-3 z-10 max-w-xs rounded-md border border-slate-700 bg-slate-900/95 p-3 text-xs shadow-xl backdrop-blur">
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="mono text-[11px] font-semibold text-sky-400">
                  {ROLE_COLORS[selectedNode.role]?.label ?? selectedNode.role}
                </span>
                <div className="mt-0.5 font-semibold text-slate-100">{selectedNode.label}</div>
                <div className="mono text-[11px] text-slate-400">{selectedNode.id}</div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedNode(null)}
                className="rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                ×
              </button>
            </div>
            {selectedNode.subtitle && (
              <p className="mt-1.5 text-slate-300 leading-relaxed">{selectedNode.subtitle}</p>
            )}
            {selectedNode.meta && Object.keys(selectedNode.meta).length > 0 && (
              <div className="mt-2 max-h-36 overflow-auto rounded border border-slate-800 bg-slate-950/80 p-2 mono text-[10px] text-slate-300">
                {Object.entries(selectedNode.meta).map(([k, v]) => (
                  <div key={k} className="truncate">
                    <span className="text-slate-500">{k}:</span>{' '}
                    <span>{typeof v === 'string' ? v : JSON.stringify(v)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
