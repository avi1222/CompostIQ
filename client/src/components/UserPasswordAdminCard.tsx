import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../api/client';

interface ManagedUser {
  id: string;
  name: string;
  email: string;
  role: string;
  society_id: string | null;
  flat_number: string | null;
}

export function UserPasswordAdminCard() {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ users: ManagedUser[] }>('/api/admin/users');
      setUsers(res.users);
      if (res.users.length > 0 && !selectedUserId) {
        setSelectedUserId(res.users[0].id);
      }
    } catch {
      // ignore if user doesn't have permission
    }
  }, [selectedUserId]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleReset(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedUserId) return;
    setMsg(null);
    try {
      const res = await apiFetch<{ email: string }>(`/api/admin/users/${selectedUserId}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword }),
      });
      setNewPassword('');
      setMsg({ ok: true, text: `Password reset for ${res.email}.` });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Reset failed' });
    }
  }

  return (
    <div className="surface-card p-4 space-y-3">
      <div className="flex items-center gap-2 border-b border-[#8FA68C] pb-2">
        <ShieldCheck className="h-4 w-4 text-[#1F3D2F]" />
        <h2 className="font-display text-base font-bold text-[#1F3D2F]">
          User Access &amp; Admin Password Reset
        </h2>
      </div>
      <p className="text-xs text-[#5A4632]">
        Reset passwords directly for accounts within your authorized scope (no email reset links required).
      </p>

      <form onSubmit={handleReset} className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end text-xs">
        <label className="font-semibold text-[#5A4632]">
          Select User
          <select
            value={selectedUserId}
            onChange={(e) => setSelectedUserId(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
          >
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} ({u.role}) — {u.email}
              </option>
            ))}
          </select>
        </label>

        <label className="font-semibold text-[#5A4632]">
          New Password (min 8 chars)
          <input
            type="password"
            minLength={8}
            required
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="Enter new password"
            className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
          />
        </label>

        <button type="submit" className="btn-forest flex items-center justify-center gap-1.5 py-2 px-3 text-xs">
          <KeyRound className="h-3.5 w-3.5" /> Reset Password
        </button>
      </form>

      {msg && (
        <div
          className={`rounded-lg px-3 py-2 text-xs font-semibold ${
            msg.ok ? 'border border-[#1F3D2F] bg-[#A9BBA3]/45 text-[#1F3D2F]' : 'bg-[#A4543A] text-[#EFEBDD]'
          }`}
        >
          {msg.text}
        </div>
      )}
    </div>
  );
}
