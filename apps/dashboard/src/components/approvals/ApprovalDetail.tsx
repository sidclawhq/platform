'use client';

import { useEffect, useState } from 'react';
import { SlideOverPanel } from '@/components/ui/SlideOverPanel';
import { ApprovalDetailSections } from './ApprovalDetailSections';
import { ApprovalReviewerAction } from './ApprovalReviewerAction';
import { api } from '@/lib/api-client';
import type { ApprovalDetailResponse } from '@/lib/api-client';

interface ApprovalDetailProps {
  approvalId: string | null;
  onClose: () => void;
  onActionComplete: () => void;
}

export function ApprovalDetail({
  approvalId,
  onClose,
  onActionComplete,
}: ApprovalDetailProps) {
  const [data, setData] = useState<ApprovalDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!approvalId) {
      setData(null);
      return;
    }

    let current = true;
    setData(null);
    setLoading(true);
    setError(null);

    api
      .getApproval(approvalId)
      .then((result) => {
        if (current) setData(result);
      })
      .catch((err) => {
        if (current) setError(err instanceof Error ? err.message : 'Failed to load approval');
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => { current = false; };
  }, [approvalId]);

  return (
    <SlideOverPanel
      isOpen={approvalId !== null}
      onClose={onClose}
      title="Approval Detail"
      data-testid="approval-detail"
    >
      {loading && (
        <div className="px-6 py-16 text-center">
          <p className="text-sm text-text-muted">Loading approval details...</p>
        </div>
      )}

      {error && (
        <div className="px-6 py-16 text-center">
          <p className="text-sm text-accent-red">{error}</p>
        </div>
      )}

      {data && data.id === approvalId && !loading && (
        <>
          <ApprovalDetailSections data={data} />
          <ApprovalReviewerAction
            key={data.id}
            request={data}
            onComplete={onActionComplete}
          />
        </>
      )}
    </SlideOverPanel>
  );
}
