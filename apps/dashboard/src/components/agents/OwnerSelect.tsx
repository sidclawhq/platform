'use client';

import { useAuth } from '@/lib/auth-context';
import { useEffect, useState } from 'react';
import { api, type WorkspaceMember } from '@/lib/api-client';

export type Owner = { id: string; name: string; email: string; role: string };

export function OwnerSelect({ value, onChange, registrantUserId }: {
  registrantUserId?: string | null;
  value: Owner | null;
  onChange: (owner: Owner | null) => void;
}) {
  const { user } = useAuth();
  const [members, setMembers] = useState<WorkspaceMember[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    api.listWorkspaceMembers()
      .then(users => { if (active) setMembers(users); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);

  const personId = members?.find(m => m.id === value?.id)?.person_id;
  const registrantId = members?.find(m => m.id === (registrantUserId ?? user?.id))?.person_id;
  const candidates = members?.filter(m => m.person_id && m.person_id !== personId && m.person_id !== registrantId && ['admin', 'reviewer'].includes(m.role));
  return (
    <div>
      <label htmlFor="owner-name" className="mb-1 block text-xs font-medium text-text-muted">Agent owner</label>
      <select id="owner-name" required value={value?.id ?? ''}
        onChange={event => onChange(members?.find(m => m.id === event.target.value) ?? null)}
        className="w-full rounded border border-border bg-surface-1 px-3 py-2 text-sm text-foreground">
        <option value="">Select a member</option>
        {value && !members?.some(m => m.id === value.id) && <option value={value.id}>{value.name} ({value.email})</option>}
        {members?.map(m => <option key={m.id} value={m.id}>{m.name} ({m.email})</option>)}
      </select>
      <p role="status" className="mt-2 text-xs text-text-secondary">
        {failed ? 'Could not load workspace members. Refresh to retry.' : !members ? 'Loading members…'
          : value && !personId ? 'Verify the owner in Settings → Users before requesting live approval.'
          : !registrantId ? 'Verify the agent registrant in Settings → Users before requesting live approval.'
          : candidates?.length === 0 ? 'Arrange a separate verified reviewer or admin. Without one, approval-required actions stay blocked.'
          : 'Live approval requires another reviewer or admin who did not register the agent, author the policy or initiate the action.'}
      </p>
    </div>
  );
}
