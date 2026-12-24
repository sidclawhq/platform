'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, type ApprovalDetailResponse } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { usePermissions } from '@/lib/permissions';

interface ApprovalReviewerActionProps {
  request: ApprovalDetailResponse;
  onComplete: () => void;
}

export function ApprovalReviewerAction({
  request,
  onComplete,
}: ApprovalReviewerActionProps) {
  const { id: approvalId, status } = request;
  const { user } = useAuth();
  const { canApprove } = usePermissions();
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState<'approve' | 'deny' | null>(null);

  if (status !== 'pending') {
    return null;
  }

  if (!canApprove) {
    return (
      <section className="border-t border-border px-6 py-5">
        <p className="text-sm text-text-muted">
          You don&apos;t have permission to approve or deny requests. Contact an admin to change your role.
        </p>
      </section>
    );
  }

  // The only member of a workspace may confirm. The API decides and records it.
  const solo = request.review_mode === 'solo';
  const parties = [
    request.owner_user_id_at_request,
    request.registrant_user_id_at_request,
    request.policy_author_user_id_at_request,
  ];
  let blocked: string | null = null;
  if (!request.expires_at || Date.parse(request.expires_at) <= Date.now()) {
    blocked = 'The review deadline is missing or has passed. Evaluate the action again.';
  } else if (request.policy_version_at_request !== request.policy_rule.policy_version) {
    blocked = 'The policy changed or its original version is unknown. Evaluate the action again.';
  } else if (!solo && parties.some(id => !id)) {
    blocked = 'Identity records are incomplete. Ask an admin to confirm the owner and policy, then evaluate the action again.';
  } else if (!solo && (!user || parties.includes(user.id) || request.initiator_user_id === user.id)) {
    blocked = 'You are involved in this action. Ask an independent reviewer or admin to review it.';
  }

  const handleAction = async (action: 'approve' | 'deny') => {
    setLoading(action);
    try {
      const body = note.trim() ? { decision_note: note.trim() } : {};

      if (action === 'approve') {
        await api.approveRequest(approvalId, body);
        toast.success(solo ? 'Confirmed' : 'Approved');
      } else {
        await api.denyRequest(approvalId, body);
        toast.success('Denied');
      }

      onComplete();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 409) {
          toast.error('This request has changed or expired. Check its latest status.');
          onComplete();
        } else if (err.status === 403) {
          toast.error(err.message || 'Your account is ineligible for this decision. Ask an independent reviewer or admin.');
        } else {
          toast.error(err.message);
        }
      } else {
        toast.error('An unexpected error occurred');
      }
    } finally {
      setLoading(null);
    }
  };

  return (
    <section className="border-t border-border px-6 py-5">
      <h3 className="text-xs font-medium uppercase tracking-wider text-text-muted">
        Reviewer Action
      </h3>

      <p role="status" className="mt-2 text-sm text-text-secondary">
        {blocked ?? (solo
          ? 'You are the only member of this workspace, so you can confirm this action yourself. It is recorded as your own confirmation, not as an independent review.'
          : 'Only an independent reviewer or admin can approve. Owners, registrants, policy authors and initiators cannot approve their own work.')}
        {!solo && ' Without an eligible reviewer, the request can be denied or left to expire.'}
      </p>

      <textarea
        data-testid="reviewer-note"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Add a note (optional)"
        rows={3}
        className="mt-3 w-full resize-none rounded border border-border bg-surface-1 px-3 py-2 text-sm text-foreground placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-ring"
      />

      <div className="mt-3 flex gap-3">
        <button
          type="button"
          data-testid="approve-button"
          onClick={() => handleAction('approve')}
          disabled={loading !== null || !!blocked}
          className="rounded bg-accent-green/80 px-6 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-green disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {loading === 'approve' ? 'Approving...' : solo ? 'Approve as owner' : 'Approve'}
        </button>
        <button
          type="button"
          data-testid="deny-button"
          onClick={() => handleAction('deny')}
          disabled={loading !== null}
          className="rounded bg-accent-red/80 px-6 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-red disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {loading === 'deny' ? 'Denying...' : 'Deny'}
        </button>
      </div>
    </section>
  );
}
