import { useState } from 'react';
import type { SkillDiffPayload, SkillXRayPayload } from '../types';
import { SkillGraphDiffPanel, SkillXRayMatrixPanel } from './SkillXRayAndDiffPanels';

interface Tab5GraphDiffXRayProps {
  xrayLoading: boolean;
  xrayData: SkillXRayPayload | null;
  diffLoading: boolean;
  diffResult: SkillDiffPayload | null;
  onRefreshXRay: () => void;
  onRunDiff: (filename: string, markdown: string) => void;
}

export function Tab5GraphDiffXRay({
  xrayLoading,
  xrayData,
  diffLoading,
  diffResult,
  onRefreshXRay,
  onRunDiff,
}: Tab5GraphDiffXRayProps) {
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <SkillXRayMatrixPanel
        xrayLoading={xrayLoading}
        xrayData={xrayData}
        selectedSkillId={selectedSkillId}
        onSelectSkillId={setSelectedSkillId}
        onRefreshXRay={onRefreshXRay}
      />
      <SkillGraphDiffPanel
        diffLoading={diffLoading}
        diffResult={diffResult}
        onRunDiff={onRunDiff}
      />
    </div>
  );
}
