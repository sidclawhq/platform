'use client';

import { useEffect, useState, useCallback } from 'react';
import { toast } from 'sonner';
import { api, ApiError, type WorkspaceMember } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { usePermissions } from '@/lib/permissions';

function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'Never';
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export default function UsersPage() {
  const { user: currentUser } = useAuth();
  const { isAdmin } = usePermissions();
  const [users, setUsers] = useState<WorkspaceMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const fetchUsers = useCallback(async () => {
    try {
      setUsers(await api.listWorkspaceMembers());
    } catch {
      toast.error('Failed to load users');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isAdmin) fetchUsers();
    else setLoading(false);
  }, [isAdmin, fetchUsers]);

  if (!isAdmin) {
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <p className="text-sm text-text-secondary">Admin access required</p>
        <p className="mt-1 text-xs text-text-muted">
          Contact an admin to access user management.
        </p>
      </div>
    );
  }

  const handleRoleChange = async (userId: string, newRole: string) => {
    setUpdatingId(userId);
    try {
      await api.patch(`/api/v1/users/${userId}`, { role: newRole });
      toast.success('Role updated');
      fetchUsers();
    } catch (err) {
      if (err instanceof ApiError) {
        toast.error(err.message);
      } else {
        toast.error('Failed to update role');
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const verifyIdentity = async (target: WorkspaceMember, choice: string) => {
    if (!choice || !currentUser || target.id === currentUser.id || target.person_id) return;
    const existing = users.find(member => member.id === choice && member.person_id);
    if (choice !== 'distinct' && !existing) return;
    const claim = existing
      ? `${target.email} and ${existing.email} belong to the same person`
      : `${target.email} belongs to a distinct human with no other verified account in this workspace`;
    if (!window.confirm(`Confirm that you independently verified that ${claim}. This affects live approval eligibility.`)) return;
    setUpdatingId(target.id);
    try {
      await api.patch(`/api/v1/users/${target.id}/identity`, existing ? { same_person_as: existing.id } : {});
      toast.success('Identity verified');
      await fetchUsers();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not verify identity');
    } finally {
      setUpdatingId(null);
    }
  };

  const handleDelete = async (userId: string) => {
    setUpdatingId(userId);
    try {
      await api.delete(`/api/v1/users/${userId}`);
      toast.success('User removed');
      setConfirmDeleteId(null);
      fetchUsers();
    } catch (err) {
      if (err instanceof ApiError) {
        toast.error(err.message);
      } else {
        toast.error('Failed to remove user');
      }
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-medium text-foreground">Users</h1>
          <p className="mt-1 text-sm text-text-secondary">
            Verify each human against your organization’s records before live review. Link alternate accounts to the same person.
            Ask another admin to verify your own identity. Never verify a bot or shared account.
          </p>
        </div>
      </div>

      <div className="mt-6 overflow-x-auto rounded-lg border border-border bg-surface-1">
        <table className="w-full">
          <thead>
            <tr className="border-b border-border text-left">
              <th className="px-4 py-3 text-xs font-medium uppercase tracking-wider text-text-muted">
                Name
              </th>
              <th className="px-4 py-3 text-xs font-medium uppercase tracking-wider text-text-muted">
                Email
              </th>
              <th className="px-4 py-3 text-xs font-medium uppercase tracking-wider text-text-muted">
                Role
              </th>
              <th className="px-4 py-3 text-xs font-medium uppercase tracking-wider text-text-muted">
                Review identity
              </th>
              <th className="px-4 py-3 text-xs font-medium uppercase tracking-wider text-text-muted">
                Last Login
              </th>
              <th className="px-4 py-3 text-xs font-medium uppercase tracking-wider text-text-muted">
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-sm text-text-muted">
                  Loading...
                </td>
              </tr>
            ) : users.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-sm text-text-muted">
                  No users found
                </td>
              </tr>
            ) : (
              users.map((u) => {
                const isCurrentUser = u.id === currentUser?.id;
                return (
                  <tr key={u.id} className="border-b border-border last:border-b-0">
                    <td className="px-4 py-3 text-sm text-foreground">
                      {u.name}
                      {isCurrentUser && (
                        <span className="ml-2 text-xs text-text-muted">(you)</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm text-text-secondary">{u.email}</td>
                    <td className="px-4 py-3">
                      {isCurrentUser ? (
                        <span className="text-sm text-text-secondary capitalize">{u.role}</span>
                      ) : (
                        <select
                          value={u.role}
                          onChange={(e) => handleRoleChange(u.id, e.target.value)}
                          disabled={updatingId === u.id}
                          className="rounded border border-border bg-surface-0 px-2 py-1 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
                        >
                          <option value="viewer">Viewer</option>
                          <option value="reviewer">Reviewer</option>
                          <option value="admin">Admin</option>
                        </select>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-text-secondary">
                      {u.person_id ? (
                        <span>Verified{users.some(m => m.id !== u.id && m.person_id === u.person_id) && ' · linked accounts'}</span>
                      ) : isCurrentUser ? 'Ask another admin to verify' : (
                        <form className="flex items-center gap-2" onSubmit={event => {
                          event.preventDefault();
                          void verifyIdentity(u, String(new FormData(event.currentTarget).get('identity') ?? ''));
                        }}>
                          <select name="identity" required defaultValue="" aria-label={`Review identity for ${u.email}`}
                            className="max-w-48 rounded border border-border bg-surface-0 p-1">
                            <option value="">Unverified</option>
                            <option value="distinct">Distinct human</option>
                            {users.filter(m => m.person_id).map(m => (
                              <option key={m.id} value={m.id}>Same person as {m.email}</option>
                            ))}
                          </select>
                          <button type="submit" disabled={!!updatingId} className="text-accent-blue hover:underline disabled:opacity-50">Verify</button>
                        </form>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm text-text-muted font-mono">
                      {formatRelativeTime(u.last_login_at)}
                    </td>
                    <td className="px-4 py-3">
                      {isCurrentUser ? (
                        <span className="text-xs text-text-muted">&mdash;</span>
                      ) : confirmDeleteId === u.id ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleDelete(u.id)}
                            disabled={updatingId === u.id}
                            className="text-xs text-accent-red hover:underline disabled:opacity-50"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="text-xs text-text-muted hover:text-foreground"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(u.id)}
                          className="text-xs text-accent-red hover:underline"
                        >
                          Remove
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
