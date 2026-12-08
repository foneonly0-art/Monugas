import React, { useEffect, useMemo, useState } from 'react';
import { KeyRound, Lock, ShieldCheck, UserCheck } from 'lucide-react';
import type { AuthBootstrapStatus } from '../lib/apiContracts';
import type { UserAccount } from '../types/bqqu';
import { getRoleProfile } from '../lib/permissions';
import {
  clearDurableAuthLockout,
  getDurableAuthLockout,
  getLocalInstallationBinding,
  recordFailedAuthAttempt,
  syncNativeAuthLockout,
  syncNativeInstallationBinding,
} from '../lib/offlineStorage';
import {
  Button,
  Card,
  FormField,
  InlineAlert,
  StandardInput,
  StandardSelect,
  StatusBadge,
} from './ui';

export interface AuthGateScreenProps {
  organizationName: string;
  users: UserAccount[];
  suggestedUserId?: string;
  lockReason?: string | null;
  serverAuthStatus?: AuthBootstrapStatus | null;
  onAuthenticate: (userId: string, passcode: string) => Promise<{ ok: boolean; error?: string }>;
  onClaimFirstRunAccount: (
    userId: string,
    passcode: string
  ) => Promise<{ ok: boolean; error?: string }>;
}

export const AuthGateScreen: React.FC<AuthGateScreenProps> = ({
  organizationName,
  users,
  suggestedUserId,
  lockReason,
  serverAuthStatus,
  onAuthenticate,
  onClaimFirstRunAccount,
}) => {
  const activeUsers = useMemo(() => {
    const base = users.filter((u) => u.active);
    if (!serverAuthStatus?.activeUsers?.length) return base;
    const byId = new Map<string, UserAccount>(base.map((u) => [u.id, u]));
    for (const su of serverAuthStatus.activeUsers) {
      if (!byId.has(su.id)) {
        byId.set(su.id, {
          id: su.id,
          name: su.name,
          email: su.email,
          roleCode: su.roleCode,
          assignedLocationId: su.assignedLocationId,
          organizationUnitId: base[0]?.organizationUnitId || 'org-bqqu-hq',
          active: true,
          lastActiveAt: Date.now(),
        });
      }
    }
    return Array.from(byId.values());
  }, [users, serverAuthStatus]);

  const localConfiguredUsers = useMemo(
    () => activeUsers.filter((u) => Boolean(u.passcodeHash && u.passcodeSalt)),
    [activeUsers]
  );

  const isFirstRunSetup = serverAuthStatus
    ? serverAuthStatus.requiresFirstRunClaim
    : localConfiguredUsers.length === 0;

  const configuredUsers = useMemo(() => {
    if (!serverAuthStatus) return localConfiguredUsers;
    if (serverAuthStatus.requiresFirstRunClaim) return [];
    const serverHasPassIds = new Set(
      serverAuthStatus.activeUsers.filter((u) => u.hasPasscode).map((u) => u.id)
    );
    const serverMatched = activeUsers.filter((u) => serverHasPassIds.has(u.id));
    if (serverMatched.length > 0) return serverMatched;
    return localConfiguredUsers.length > 0 ? localConfiguredUsers : activeUsers;
  }, [activeUsers, localConfiguredUsers, serverAuthStatus]);

  const defaultUserId = useMemo(() => {
    if (isFirstRunSetup) {
      return (
        activeUsers.find((u) => u.roleCode === 'ADMIN')?.id ||
        activeUsers[0]?.id ||
        ''
      );
    }
    if (suggestedUserId && configuredUsers.some((u) => u.id === suggestedUserId)) {
      return suggestedUserId;
    }
    return (
      configuredUsers.find((u) => u.roleCode === 'ADMIN')?.id ||
      configuredUsers[0]?.id ||
      ''
    );
  }, [activeUsers, configuredUsers, isFirstRunSetup, suggestedUserId]);

  const [selectedUserId, setSelectedUserId] = useState<string>(defaultUserId);
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(() =>
    defaultUserId ? getDurableAuthLockout(defaultUserId).failedAttempts : 0
  );
  const [cooldownUntil, setCooldownUntil] = useState<number>(() =>
    defaultUserId ? getDurableAuthLockout(defaultUserId).cooldownUntil : 0
  );
  const [nowTs, setNowTs] = useState<number>(() => Date.now());
  const [installationId, setInstallationId] = useState<string>(
    () => getLocalInstallationBinding().installationId
  );

  useEffect(() => {
    let active = true;
    syncNativeInstallationBinding()
      .then((binding) => {
        if (active && binding.installationId) {
          setInstallationId(binding.installationId);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    setSelectedUserId((prev) => {
      const list = isFirstRunSetup ? activeUsers : configuredUsers;
      if (prev && list.some((u) => u.id === prev)) return prev;
      return defaultUserId;
    });
  }, [activeUsers, configuredUsers, defaultUserId, isFirstRunSetup]);

  useEffect(() => {
    setError(null);
    setPasscode('');
    setConfirmPasscode('');
    if (!selectedUserId) return;
    const durable = getDurableAuthLockout(selectedUserId);
    setFailedAttempts(durable.failedAttempts);
    setCooldownUntil(durable.cooldownUntil);
    let active = true;
    syncNativeAuthLockout(selectedUserId)
      .then((synced) => {
        if (!active) return;
        setFailedAttempts(synced.failedAttempts);
        setCooldownUntil(synced.cooldownUntil);
        setNowTs(Date.now());
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isFirstRunSetup, selectedUserId]);

  useEffect(() => {
    if (cooldownUntil <= Date.now()) return;
    const id = setInterval(() => setNowTs(Date.now()), 500);
    return () => clearInterval(id);
  }, [cooldownUntil]);

  const cooldownRemainingSec = Math.max(0, Math.ceil((cooldownUntil - nowTs) / 1000));
  const isLockedOut = cooldownRemainingSec > 0;

  const selectedAccount = activeUsers.find((u) => u.id === selectedUserId);
  const selectedRole = selectedAccount ? getRoleProfile(selectedAccount.roleCode) : null;
  const hasServerCacheMismatchNotice = Boolean(
    serverAuthStatus?.requiresFirstRunClaim && localConfiguredUsers.length > 0
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!selectedUserId) {
      setError('Select an active operator account.');
      return;
    }

    if (isFirstRunSetup) {
      if (passcode.trim().length < 6) {
        setError('Passcode must be at least 6 characters.');
        return;
      }
      if (passcode !== confirmPasscode) {
        setError('Passcodes do not match.');
        return;
      }
      setBusy(true);
      try {
        const res = await onClaimFirstRunAccount(selectedUserId, passcode);
        if (!res.ok) {
          setError(res.error || 'Failed to initialize operator passcode.');
        } else {
          setPasscode('');
          setConfirmPasscode('');
        }
      } finally {
        setBusy(false);
      }
      return;
    }

    if (isLockedOut) {
      setError(`Too many failed attempts. Try again in ${cooldownRemainingSec}s.`);
      return;
    }
    if (!passcode.trim()) {
      setError('Enter your operator passcode.');
      return;
    }

    setBusy(true);
    try {
      const res = await onAuthenticate(selectedUserId, passcode);
      if (!res.ok) {
        const { entry, triggeredLockoutSec } = await recordFailedAuthAttempt(selectedUserId);
        setFailedAttempts(entry.failedAttempts);
        setCooldownUntil(entry.cooldownUntil);
        setNowTs(Date.now());
        if (triggeredLockoutSec > 0) {
          setError(
            `${entry.failedAttempts} consecutive failed attempts. Sign-in locked for ${triggeredLockoutSec} seconds (persisted across restart).`
          );
        } else {
          const remaining = 5 - (entry.failedAttempts % 5);
          setError(
            `${res.error || 'Invalid operator passcode.'} (${remaining} attempt${remaining === 1 ? '' : 's'} before lockout).`
          );
        }
        setPasscode('');
      } else {
        await clearDurableAuthLockout(selectedUserId);
        setFailedAttempts(0);
        setCooldownUntil(0);
        setPasscode('');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center px-4 py-8">
      <div className="w-full max-w-md space-y-5">
        <div className="text-center space-y-2">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#0F2942] text-base font-bold tracking-tight text-white shadow-sm">
            BQ
          </div>
          <div className="text-xs font-semibold uppercase tracking-wider text-[#15803D]">
            {organizationName}
          </div>
          <h1 className="text-xl font-bold tracking-tight text-[#0F2942]">
            {isFirstRunSetup
              ? 'First-Run Institutional Security Setup'
              : 'BQQU Smart Institutional Access'}
          </h1>
          <p className="text-xs text-slate-600">
            {isFirstRunSetup
              ? 'No operator passcodes are initialized on this offline device yet. Set an initial passcode to protect sensitive M15 & HR records.'
              : 'Authenticate locally with your assigned operator passcode (PBKDF2-SHA256) to unlock your offline session.'}
          </p>
        </div>

        {lockReason && (
          <InlineAlert tone="warning" title="Session Locked">
            {lockReason}
          </InlineAlert>
        )}

        {hasServerCacheMismatchNotice && !error && (
          <InlineAlert tone="info" title="Server Setup Required">
            This browser held older cached credentials while the current server requires initial security setup. Create an operator passcode below to initialize and unlock.
          </InlineAlert>
        )}

        {error && (
          <InlineAlert tone="danger" title="Authentication Required">
            {error}
          </InlineAlert>
        )}

        <Card padding="lg" className="space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2 text-xs font-bold text-[#0F2942]">
              {isFirstRunSetup ? (
                <ShieldCheck className="h-4 w-4 text-[#15803D]" aria-hidden="true" />
              ) : (
                <Lock className="h-4 w-4 text-[#0F2942]" aria-hidden="true" />
              )}
              <span>
                {serverAuthStatus
                  ? isFirstRunSetup
                    ? 'Claim Primary Operator Account'
                    : 'Operator Passcode Sign-In'
                  : isFirstRunSetup
                    ? 'Claim Single Local Owner Account'
                    : 'Local Owner Passcode Sign-In'}
              </span>
            </div>
            <StatusBadge
              status={isFirstRunSetup ? 'WARNING' : 'ACTIVE'}
              label={isFirstRunSetup ? 'Setup Required' : 'AES-GCM Protected'}
            />
          </div>

          {!serverAuthStatus && (
            <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-600">
              <span className="font-medium text-[#0F2942]">Offline Single-Device Mode</span>
              <span className="font-mono text-[10px] text-slate-500">
                ID: {installationId.slice(0, 18)}
              </span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <FormField
              label="Operator Account"
              htmlFor="auth-user-select"
              helperText={
                selectedRole
                  ? `${selectedRole.label} — ${selectedRole.description}`
                  : undefined
              }
            >
              <StandardSelect
                id="auth-user-select"
                value={selectedUserId}
                onChange={(e) => {
                  setSelectedUserId(e.target.value);
                  setError(null);
                }}
              >
                {(isFirstRunSetup ? activeUsers : configuredUsers).map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} — {u.roleCode} ({u.email})
                  </option>
                ))}
              </StandardSelect>
            </FormField>

            <FormField
              label={isFirstRunSetup ? 'Create Passcode (min 6 characters)' : 'Operator Passcode'}
              htmlFor="auth-passcode"
              required
            >
              <StandardInput
                id="auth-passcode"
                type="password"
                autoComplete={isFirstRunSetup ? 'new-password' : 'current-password'}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder={isFirstRunSetup ? 'Enter new passcode (≥6 chars)' : 'Enter passcode'}
                disabled={busy || isLockedOut}
              />
            </FormField>

            {isFirstRunSetup && (
              <FormField label="Confirm Passcode" htmlFor="auth-passcode-confirm" required>
                <StandardInput
                  id="auth-passcode-confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPasscode}
                  onChange={(e) => setConfirmPasscode(e.target.value)}
                  placeholder="Re-enter passcode"
                  disabled={busy}
                />
              </FormField>
            )}

            <Button
              type="submit"
              variant="primary"
              className="w-full"
              disabled={busy || (!isFirstRunSetup && isLockedOut)}
              icon={
                isFirstRunSetup ? (
                  <UserCheck className="h-4 w-4" />
                ) : (
                  <KeyRound className="h-4 w-4" />
                )
              }
            >
              {busy
                ? 'Verifying Credentials...'
                : isFirstRunSetup
                  ? 'Initialize Security & Unlock'
                  : isLockedOut
                    ? `Paused (${cooldownRemainingSec}s)`
                    : 'Unlock Workspace'}
            </Button>
          </form>

          {!isFirstRunSetup && serverAuthStatus?.envAdminConfigured && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-[11px] text-blue-900">
              Administrator sign-in uses the configured server <strong>BQQU_ADMIN_PASSCODE</strong> secret or provisioned account passcode.
            </div>
          )}

          {!isFirstRunSetup && activeUsers.length > configuredUsers.length && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
              Other institutional role accounts ({activeUsers.length - configuredUsers.length}) await passcode provisioning by an Administrator in <strong>Users &amp; Roles</strong>.
            </div>
          )}
        </Card>
      </div>
    </div>
  );
};
