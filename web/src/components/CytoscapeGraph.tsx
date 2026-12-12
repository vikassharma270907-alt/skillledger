import { useEffect, useMemo, useRef, useState } from 'react';
import cytoscape, { type Core, type LayoutOptions, type StylesheetJson } from 'cytoscape';
import { ListTree, Maximize2, RefreshCw, Tag, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { GraphEdgeData, GraphNodeData, GraphNodeRole } from '../types';

export type GraphLayoutMode = 'breadthfirst' | 'cose' | 'circle';

interface CytoscapeGraphProps {
  nodes: GraphNodeData[];
  edges: GraphEdgeData[];
  layout?: GraphLayoutMode;
  heightClass?: string;
  emptyMessage?: string;
  legendRoles?: GraphNodeRole[];
  focusedNodeId?: string | null;
  onSelectNode?: (node: GraphNodeData | null) => void;
  title?: string;
}

const ROLE_STYLES: Record<
  GraphNodeRole,
  { bg: string; border: string; shape: string; label: string }
> = {
  skill: { bg: '#27272a', border: '#f4f4f5', shape: 'round-rectangle', label: 'Skill' },
  step: { bg: '#18181b', border: '#d4d4d8', shape: 'round-rectangle', label: 'Step' },
  tool: { bg: '#141417', border: '#a1a1aa', shape: 'round-hexagon', label: 'Tool' },
  flag: { bg: '#242014', border: '#fbbf24', shape: 'diamond', label: 'Flag' },
  example: { bg: '#161b18', border: '#4ade80', shape: 'round-tag', label: 'Example' },
  claim: { bg: '#1c1c21', border: '#e4e4e7', shape: 'round-rectangle', label: 'Claim' },
  trace: { bg: '#202026', border: '#71717a', shape: 'rectangle', label: 'TraceRun' },
  alert_red: { bg: '#2c1517', border: '#f87171', shape: 'ellipse', label: 'Fail / Direct Patch' },
  alert_amber: { bg: '#272011', border: '#fbbf24', shape: 'ellipse', label: 'Drift / Transitive' },
  alert_purple: {
    bg: '#242429',
    border: '#d4d4d8',
    shape: 'diamond',
    label: 'Undocumented / Conflict',
  },
};

const EDGE_COLORS: Record<string, string> = {
  depends: '#e4e4e7',
  tool: '#a1a1aa',
  flag: '#fbbf24',
  example: '#4ade80',
  conflict: '#f87171',
  trace: '#f87171',
  claim: '#d4d4d8',
  skill: '#71717a',
};

function truncateGraphLabel(raw: string, maxLen = 22): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function buildLayoutOptions(mode: GraphLayoutMode, animate: boolean): LayoutOptions {
  if (mode === 'cose') {
    return {
      name: 'cose',
      animate,
      animationDuration: animate ? 260 : 0,
      nodeRepulsion: () => 12500,
      idealEdgeLength: () => 115,
      edgeElasticity: () => 120,
      gravity: 0.4,
      padding: 36,
    } as LayoutOptions;
  }
  if (mode === 'circle') {
    return {
      name: 'circle',
      animate,
      animationDuration: animate ? 260 : 0,
      padding: 36,
      avoidOverlap: true,
    } as LayoutOptions;
  }
  return {
    name: 'breadthfirst',
    directed: true,
    spacingFactor: 1.5,
    padding: 36,
    avoidOverlap: true,
    animate,
    animationDuration: animate ? 260 : 0,
  } as LayoutOptions;
}

const GRAPH_STYLES: StylesheetJson = [
  {
    selector: 'node',
    style: {
      label: 'data(shortLabel)',
      'background-color': 'data(bg)',
      'border-color': 'data(border)',
      'border-width': 2,
      shape: 'data(shape)' as never,
      color: '#f4f4f5',
      'font-size': '10px',
      'font-family': '"IBM Plex Mono", monospace',
      'text-valign': 'bottom',
      'text-margin-y': 6,
      'text-wrap': 'wrap',
      'text-max-width': '118px',
      'text-background-color': '#060607',
      'text-background-opacity': 0.92,
      'text-background-padding': '2px',
      width: 30,
      height: 30,
      'transition-property': 'opacity, border-width',
      'transition-duration': 140,
    },
  },
  {
    selector: 'node:selected, node.focused',
    style: {
      'border-width': 3.5,
      'border-color': '#f8fafc',
      width: 36,
      height: 36,
      'z-index': 20,
    },
  },
  {
    selector: 'node.dimmed',
    style: {
      opacity: 0.22,
    },
  },
  {
    selector: 'edge',
    style: {
      width: 1.6,
      'line-color': 'data(color)',
      'target-arrow-color': 'data(color)',
      'target-arrow-shape': 'triangle',
      'arrow-scale': 0.85,
      'curve-style': 'bezier',
      label: '',
      'font-size': '8px',
      'font-family': '"IBM Plex Mono", monospace',
      color: '#d4d4d8',
      'text-rotation': 'autorotate',
      'text-background-color': '#060607',
      'text-background-opacity': 0.94,
      'text-background-padding': '2px',
      opacity: 0.72,
      'transition-property': 'opacity, width',
      'transition-duration': 140,
    },
  },
  {
    selector: 'edge[?isConflict]',
    style: {
      width: 2.2,
      'line-style': 'dashed',
      opacity: 0.88,
    },
  },
  {
    selector: 'edge.show-labels',
    style: {
      label: 'data(label)',
    },
  },
  {
    selector: 'edge.focused',
    style: {
      label: 'data(label)',
      width: 2.5,
      opacity: 1,
      'z-index': 15,
    },
  },
  {
    selector: 'edge.dimmed',
    style: {
      opacity: 0.12,
    },
  },
];

export function CytoscapeGraph({
  nodes,
  edges,
  layout: defaultLayout = 'breadthfirst',
  heightClass = 'h-[420px] lg:h-[520px]',
  emptyMessage = 'Run a query to populate the graph view.',
  legendRoles = ['skill', 'step', 'tool', 'flag', 'example'],
  focusedNodeId = null,
  onSelectNode,
  title = 'Knowledge Graph',
}: CytoscapeGraphProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cyRef = useRef<Core | null>(null);
  const onSelectRef = useRef(onSelectNode);
  const canvasPickedIdRef = useRef<string | null>(null);
  const prevFocusedRef = useRef<string | null>(focusedNodeId);
  const showEdgeLabelsRef = useRef(false);

  const [layoutMode, setLayoutMode] = useState<GraphLayoutMode>(defaultLayout);
  const [selectedNode, setSelectedNode] = useState<GraphNodeData | null>(null);
  const [hiddenRoles, setHiddenRoles] = useState<Set<GraphNodeRole>>(() => new Set());
  const [showEdgeLabels, setShowEdgeLabels] = useState(false);

  useEffect(() => {
    showEdgeLabelsRef.current = showEdgeLabels;
    const cy = cyRef.current;
    if (!cy) return;
    cy.batch(() => {
      if (showEdgeLabels) {
        cy.edges().addClass('show-labels');
      } else {
        cy.edges().removeClass('show-labels');
      }
    });
  }, [showEdgeLabels]);

  useEffect(() => {
    onSelectRef.current = onSelectNode;
  }, [onSelectNode]);

  useEffect(() => {
    setLayoutMode(defaultLayout);
  }, [defaultLayout]);

  const roleCounts = useMemo(() => {
    const counts = new Map<GraphNodeRole, number>();
    for (const n of nodes) {
      counts.set(n.role, (counts.get(n.role) ?? 0) + 1);
    }
    return counts;
  }, [nodes]);

  const visibleNodes = useMemo(
    () => nodes.filter((n) => !hiddenRoles.has(n.role)),
    [nodes, hiddenRoles]
  );

  const visibleEdges = useMemo(() => {
    const idSet = new Set(visibleNodes.map((n) => n.id));
    return edges.filter((e) => idSet.has(e.source) && idSet.has(e.target));
  }, [edges, visibleNodes]);

  // Initialize Cytoscape once on mount + attach ResizeObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const cy = cytoscape({
      container: el,
      elements: [],
      style: GRAPH_STYLES,
      minZoom: 0.25,
      maxZoom: 2.5,
    });

    const applyHighlight = (nodeId: string | null) => {
      cy.batch(() => {
        cy.elements().removeClass('dimmed focused');
        if (!nodeId) return;
        const target = cy.$id(nodeId);
        if (target.empty()) return;
        const neighborhood = target.closedNeighborhood();
        cy.elements().not(neighborhood).addClass('dimmed');
        target.addClass('focused');
        target.connectedEdges().addClass('focused');
      });
    };

    cy.on('tap', 'node', (evt) => {
      const raw = evt.target.data('raw') as GraphNodeData | undefined;
      canvasPickedIdRef.current = raw?.id ?? null;
      setSelectedNode(raw ?? null);
      onSelectRef.current?.(raw ?? null);
      applyHighlight(raw?.id ?? null);
    });

    cy.on('tap', (evt) => {
      if (evt.target === cy) {
        canvasPickedIdRef.current = null;
        setSelectedNode(null);
        onSelectRef.current?.(null);
        applyHighlight(null);
      }
    });

    cy.on('mouseover', 'node', (evt) => {
      if (cy.$('node:selected').length > 0) return;
      applyHighlight(evt.target.id());
    });

    cy.on('mouseout', 'node', () => {
      const selected = cy.$('node:selected');
      if (selected.length > 0) {
        applyHighlight(selected[0].id());
      } else {
        applyHighlight(null);
      }
    });

    cyRef.current = cy;

    const ro = new ResizeObserver(() => {
      cy.resize();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      cy.destroy();
      cyRef.current = null;
    };
  }, []);

  // Sync elements incrementally without destroying Cytoscape instance
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;

    if (canvasPickedIdRef.current && !visibleNodes.some((n) => n.id === canvasPickedIdRef.current)) {
      canvasPickedIdRef.current = null;
    }

    setSelectedNode((prev) =>
      prev && visibleNodes.some((n) => n.id === prev.id) ? prev : null
    );

    cy.batch(() => {
      cy.elements().remove();
      if (visibleNodes.length > 0) {
        cy.add([
          ...visibleNodes.map((n) => {
            const st = ROLE_STYLES[n.role] ?? ROLE_STYLES.step;
            return {
              group: 'nodes' as const,
              data: {
                id: n.id,
                label: n.label,
                shortLabel: truncateGraphLabel(n.label),
                role: n.role,
                bg: st.bg,
                border: st.border,
                shape: st.shape,
                raw: n,
              },
            };
          }),
          ...visibleEdges.map((e) => ({
            group: 'edges' as const,
            classes: showEdgeLabelsRef.current ? 'show-labels' : undefined,
            data: {
              id: e.id,
              source: e.source,
              target: e.target,
              label: e.label,
              color: EDGE_COLORS[e.kind ?? 'depends'] ?? '#64748b',
              isConflict: e.kind === 'conflict' || e.kind === 'trace',
            },
          })),
        ]);
      }
    });

    if (visibleNodes.length > 0) {
      cy.layout(buildLayoutOptions(layoutMode, false)).run();
    }
  }, [visibleNodes, visibleEdges, layoutMode]);

  // Bidirectional sync when parent focuses or clears a node ID
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;

    const prevFocused = prevFocusedRef.current;
    prevFocusedRef.current = focusedNodeId;

    if (!focusedNodeId) {
      if (prevFocused && !canvasPickedIdRef.current) {
        setSelectedNode(null);
        cy.batch(() => {
          cy.$('node').unselect();
          cy.elements().removeClass('dimmed focused');
        });
      }
      return;
    }

    canvasPickedIdRef.current = null;
    const node = cy.$id(focusedNodeId);
    if (node.empty()) return;

    const raw = node.data('raw') as GraphNodeData | undefined;
    setSelectedNode(raw ?? null);

    cy.batch(() => {
      cy.elements().removeClass('dimmed focused');
      cy.$('node').unselect();
      node.select();
      const neighborhood = node.closedNeighborhood();
      cy.elements().not(neighborhood).addClass('dimmed');
      node.addClass('focused');
      node.connectedEdges().addClass('focused');
    });

    if (!prefersReducedMotion()) {
      cy.animate({ center: { eles: node } }, { duration: 180 });
    } else {
      cy.center(node);
    }
  }, [focusedNodeId, visibleNodes, layoutMode]);

  const clearSelection = () => {
    canvasPickedIdRef.current = null;
    setSelectedNode(null);
    onSelectRef.current?.(null);
    const cy = cyRef.current;
    if (!cy) return;
    cy.batch(() => {
      cy.$('node').unselect();
      cy.elements().removeClass('dimmed focused');
    });
  };

  const runRelayout = () => {
    const cy = cyRef.current;
    if (!cy || visibleNodes.length === 0) return;
    cy.layout(buildLayoutOptions(layoutMode, !prefersReducedMotion())).run();
  };

  const toggleRole = (role: GraphNodeRole) => {
    setHiddenRoles((prev) => {
      const next = new Set(prev);
      if (next.has(role)) next.delete(role);
      else next.add(role);
      return next;
    });
  };

  const handleInspectorKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      clearSelection();
    }
  };

  const activeLegendRoles = legendRoles.filter((r) => (roleCounts.get(r) ?? 0) > 0 || nodes.length === 0);

  return (
    <section
      aria-label={title}
      onKeyDown={handleInspectorKeyDown}
      className="flex flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)]"
    >
      {/* Toolbar & Interactive Role Legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--surface-2)]/70 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter graph node types">
          {activeLegendRoles.map((role) => {
            const info = ROLE_STYLES[role];
            const count = roleCounts.get(role) ?? 0;
            const hidden = hiddenRoles.has(role);
            return (
              <button
                key={role}
                type="button"
                aria-pressed={!hidden}
                onClick={() => toggleRole(role)}
                className={`inline-flex min-h-6 items-center gap-1.5 rounded-[var(--radius-input)] border px-2 py-0.5 text-[11px] transition-colors duration-[var(--duration-fast)] ${
                  hidden
                    ? 'border-dashed border-[var(--line)] bg-transparent text-[var(--text-2)] line-through decoration-[var(--text-3)]'
                    : 'border-[var(--line-strong)] bg-[var(--surface-1)] text-[var(--text-2)] hover:text-[var(--text-1)]'
                }`}
              >
                <span
                  className="inline-block h-2 w-2 rounded-full border"
                  style={{ backgroundColor: info.bg, borderColor: info.border }}
                  aria-hidden="true"
                />
                <span>{info.label}</span>
                {count > 0 && <span className="mono text-[10px] text-[var(--text-3)]">{count}</span>}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="group"
            aria-label="Graph layout mode"
            className="flex items-center rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-1)] p-0.5 text-[11px]"
          >
            {(
              [
                { id: 'breadthfirst', label: 'DAG' },
                { id: 'cose', label: 'Force' },
                { id: 'circle', label: 'Ring' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={layoutMode === opt.id}
                onClick={() => setLayoutMode(opt.id)}
                className={`min-h-6 rounded-[4px] px-2 py-0.5 font-medium transition-colors duration-[var(--duration-fast)] ${
                  layoutMode === opt.id
                    ? 'bg-[var(--accent-tint)] text-[var(--accent)]'
                    : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-pressed={showEdgeLabels}
              onClick={() => setShowEdgeLabels((prev) => !prev)}
              aria-label="Toggle edge labels"
              title="Toggle all edge labels"
              className={`inline-flex min-h-7 items-center gap-1 rounded-[var(--radius-input)] border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                showEdgeLabels
                  ? 'border-[var(--accent-border)] bg-[var(--accent-tint)] text-[var(--accent)]'
                  : 'border-[var(--line)] bg-[var(--surface-1)] text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)]'
              }`}
            >
              <Tag className="h-3 w-3" aria-hidden="true" />
              <span>Labels</span>
            </button>
            <button
              type="button"
              onClick={() => cyRef.current?.zoom((cyRef.current?.zoom() ?? 1) * 1.2)}
              aria-label="Zoom in graph"
              title="Zoom in"
              className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-1)] text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)]"
            >
              <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => cyRef.current?.zoom((cyRef.current?.zoom() ?? 1) * 0.8)}
              aria-label="Zoom out graph"
              title="Zoom out"
              className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-1)] text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)]"
            >
              <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => cyRef.current?.fit(undefined, 32)}
              aria-label="Fit graph to view"
              title="Fit graph"
              className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-1)] text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)]"
            >
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={runRelayout}
              aria-label="Re-run graph layout"
              title="Re-run layout"
              className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-1)] text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Canvas Container */}
      <div className={`noir-grid-bg relative w-full ${heightClass}`}>
        <div ref={containerRef} className="h-full w-full" aria-hidden="true" />

        {nodes.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-[var(--text-3)]">
            {emptyMessage}
          </div>
        )}

        {nodes.length > 0 && visibleNodes.length === 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center text-sm text-[var(--text-2)]">
            <span>All node types are hidden by filters.</span>
            <button
              type="button"
              onClick={() => setHiddenRoles(new Set())}
              className="min-h-6 rounded-[var(--radius-input)] px-2 py-1 text-xs font-medium text-[var(--accent)] hover:underline"
            >
              Reset node filters
            </button>
          </div>
        )}

        {nodes.length > 0 && !selectedNode && (
          <div className="pointer-events-none absolute bottom-2.5 left-3 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-1)]/90 px-2.5 py-1 text-[11px] text-[var(--text-3)]">
            Hover or click any node to isolate its neighborhood and edge labels
          </div>
        )}

        {selectedNode && (
          <div
            role="region"
            aria-label={`Selected node details: ${selectedNode.label}`}
            onKeyDown={handleInspectorKeyDown}
            className="absolute right-3 top-3 z-10 max-h-[calc(100%-1.5rem)] w-80 max-w-[calc(100%-1.5rem)] overflow-y-auto rounded-[var(--radius-card)] border border-[var(--line-strong)] bg-[var(--surface-2)]/95 p-3 text-xs shadow-xl backdrop-blur"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <span className="mono text-[11px] font-medium text-[var(--accent)]">
                  {ROLE_STYLES[selectedNode.role]?.label ?? selectedNode.role}
                </span>
                <div className="mt-0.5 font-semibold text-[var(--text-1)]">{selectedNode.label}</div>
                <div className="truncate mono text-[11px] text-[var(--text-3)]">
                  {selectedNode.id}
                </div>
              </div>
              <button
                type="button"
                onClick={clearSelection}
                aria-label="Close node details"
                className="inline-flex min-h-7 min-w-7 shrink-0 items-center justify-center rounded-[var(--radius-input)] text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            {selectedNode.subtitle && (
              <p className="mt-2 leading-relaxed text-[var(--text-2)]">{selectedNode.subtitle}</p>
            )}
            {selectedNode.meta && Object.keys(selectedNode.meta).length > 0 && (
              <div
                tabIndex={0}
                role="region"
                aria-label="Selected node metadata properties"
                className="mt-2.5 max-h-40 overflow-auto rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-2 mono text-[11px] text-[var(--text-2)]"
              >
                {Object.entries(selectedNode.meta).map(([k, v]) => (
                  <div key={k} className="truncate">
                    <span className="text-[var(--text-3)]">{k}:</span>{' '}
                    <span className="text-[var(--text-1)]">
                      {typeof v === 'string' ? v : JSON.stringify(v)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Keyboard-Accessible DOM Graph Index */}
      {visibleNodes.length > 0 && (
        <details className="border-t border-[var(--line)] bg-[var(--surface-1)]">
          <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs text-[var(--text-2)] hover:bg-[var(--surface-2)]/50">
            <span className="inline-flex items-center gap-1.5">
              <ListTree className="h-3.5 w-3.5 text-[var(--text-3)]" aria-hidden="true" />
              <span>Accessible Graph Node Index</span>
            </span>
            <span className="mono text-[11px] text-[var(--text-3)]">
              {visibleNodes.length} nodes · {visibleEdges.length} edges
            </span>
          </summary>
          <div className="max-h-56 space-y-3 overflow-y-auto border-t border-[var(--line)] p-2.5 scroll-stable">
            <div className="flex flex-wrap gap-1.5">
              {visibleNodes.map((node) => {
                const isSel = selectedNode?.id === node.id;
                const roleInfo = ROLE_STYLES[node.role];
                return (
                  <button
                    key={node.id}
                    type="button"
                    aria-pressed={isSel}
                    onClick={() => {
                      canvasPickedIdRef.current = node.id;
                      setSelectedNode(node);
                      onSelectRef.current?.(node);
                      const cy = cyRef.current;
                      if (cy) {
                        const target = cy.$id(node.id);
                        if (!target.empty()) {
                          cy.batch(() => {
                            cy.$('node').unselect();
                            target.select();
                            cy.elements().removeClass('dimmed focused');
                            cy.elements().not(target.closedNeighborhood()).addClass('dimmed');
                            target.addClass('focused');
                            target.connectedEdges().addClass('focused');
                          });
                          cy.center(target);
                        }
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-[var(--radius-input)] border px-2 py-1 text-left text-[11px] transition-colors ${
                      isSel
                        ? 'border-[var(--accent-border)] bg-[var(--accent-tint)] text-[var(--text-1)]'
                        : 'border-[var(--line)] bg-[var(--surface-0)] text-[var(--text-2)] hover:bg-[var(--surface-2)]'
                    }`}
                  >
                    <span
                      className="inline-block h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: roleInfo?.border ?? 'var(--text-3)' }}
                      aria-hidden="true"
                    />
                    <span className="max-w-[180px] truncate">{node.label}</span>
                  </button>
                );
              })}
            </div>
            {visibleEdges.length > 0 && (
              <div className="border-t border-[var(--line)] pt-2">
                <div className="mb-1.5 text-[11px] font-medium text-[var(--text-3)]">
                  Edges ({visibleEdges.length})
                </div>
                <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                  {visibleEdges.map((edge) => (
                    <li
                      key={edge.id}
                      className="truncate rounded border border-[var(--line)] bg-[var(--surface-0)] px-2 py-1 mono text-[10px] text-[var(--text-2)]"
                    >
                      <span className="text-[var(--text-1)]">{edge.source}</span>{' '}
                      <span className="text-[var(--accent)]">—[{edge.label}]→</span>{' '}
                      <span className="text-[var(--text-1)]">{edge.target}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </details>
      )}
    </section>
  );
}
