import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Ban,
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  Lock,
  LogOut,
  RefreshCw,
  Shield,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import {
  CinemaPhoto,
  ModerationReport,
  Photo,
  Profile,
} from '../types';
import { supabase } from '../lib/supabase';
import { formatDate, getInitials } from '../lib/utils';
import { ResilientImage } from './ResilientImage';
import { VerifiedBadge } from './VerifiedBadge';
import { SlidingTabs } from './SlidingTabs';
import { ModalPortal } from './ModalPortal';

interface SubnoctePanelProps {
  subnocteToken: string | null;
  onUnlocked: (token: string) => void;
  onLock: () => void;
  onSignOut: () => void;
  onOpenAdmin: () => void;
  onOpenCinema: (photo: CinemaPhoto) => void;
  supabaseAccessToken: string | null;
  notificationPermission: NotificationPermission | 'unsupported';
  onRequestNotifications: () => Promise<NotificationPermission | 'unsupported'>;
  incomingReportSignal: number;
  isSubnocte?: boolean;
  actorUsername?: string | null;
  onModerationBanned?: () => void;
}

type ReportTab = 'pending' | 'history';
type InspectUserTab = 'posts' | 'followers' | 'following' | 'restricted';

type InspectUserProfile = Pick<
  Profile,
  'id' | 'name' | 'username' | 'avatar_url' | 'is_verified'
>;

interface InspectedUserDetails {
  user: Profile;
  photos: Photo[];
  followers: InspectUserProfile[];
  following: InspectUserProfile[];
  restricted: InspectUserProfile[];
  canViewConnections?: boolean;
}

interface InspectedPostDetails {
  id: string;
  title: string;
  image_url: string;
  privacy?: string;
  tags?: string[];
  photo_date?: string;
  created_at?: string;
  deletedFromDb?: boolean;
  profiles?: Pick<
    Profile,
    'id' | 'name' | 'username' | 'avatar_url' | 'is_verified' | 'banned_until' | 'ban_reason'
  > | null;
}

function formatBanDurationLabel(
  permanent: boolean,
  hours: number | null
): string {
  if (permanent) return 'Permanent ban';
  const h = Number(hours) || 24;
  if (h >= 24 && h % 24 === 0) {
    const days = h / 24;
    return `${days} ${days === 1 ? 'day' : 'days'} ban`;
  }
  return `${h} ${h === 1 ? 'hour' : 'hours'} ban`;
}

async function readJsonSafe(res: Response): Promise<Record<string, any>> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, any>;
  } catch {
    return {
      error: `Server returned HTTP ${res.status}.`,
    };
  }
}

export const SubnoctePanel: React.FC<SubnoctePanelProps> = ({
  subnocteToken,
  onUnlocked,
  onLock,
  onSignOut,
  onOpenAdmin,
  onOpenCinema,
  supabaseAccessToken,
  notificationPermission,
  onRequestNotifications,
  incomingReportSignal,
  isSubnocte = true,
  actorUsername = null,
  onModerationBanned,
}) => {
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [apiIsSubnocte, setApiIsSubnocte] = useState<boolean>(isSubnocte);

  const [activeTab, setActiveTab] = useState<ReportTab>('pending');
  const [reports, setReports] = useState<ModerationReport[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyReportId, setBusyReportId] = useState<string | null>(null);

  const [inspectedPost, setInspectedPost] = useState<InspectedPostDetails | null>(
    null
  );
  const [postLoading, setPostLoading] = useState(false);

  const [inspectedUser, setInspectedUser] =
    useState<InspectedUserDetails | null>(null);
  const [userLoading, setUserLoading] = useState(false);
  const [inspectUserTab, setInspectUserTab] = useState<InspectUserTab>('posts');

  useEffect(() => {
    setApiIsSubnocte(isSubnocte);
  }, [isSubnocte]);

  const effectiveIsSubnocte = apiIsSubnocte && isSubnocte;
  const displayActorHandle =
    actorUsername?.trim().toLowerCase() ||
    (isSubnocte ? 'subnocte' : 'lead_mod');

  const getFreshSupabaseToken = useCallback(async (): Promise<string | null> => {
    try {
      const { data } = await supabase.auth.getSession();
      const active = data.session;
      if (active?.access_token) {
        const expiresAtMs = (active.expires_at || 0) * 1000;
        if (expiresAtMs > 0 && expiresAtMs < Date.now() + 30_000) {
          const { data: refreshed } = await supabase.auth.refreshSession();
          if (refreshed.session?.access_token) {
            return refreshed.session.access_token;
          }
        }
        return active.access_token;
      }
    } catch {
      // ignore
    }
    return supabaseAccessToken || null;
  }, [supabaseAccessToken]);

  const getAuthHeaders = useCallback(
    async (includeJson = false, tokenOverride?: string): Promise<Record<string, string>> => {
      const headers: Record<string, string> = {};
      if (includeJson) {
        headers['Content-Type'] = 'application/json';
      }
      const activeToken = tokenOverride || subnocteToken;
      if (activeToken) {
        headers.Authorization = `Bearer ${activeToken}`;
      }
      const liveJwt = await getFreshSupabaseToken();
      if (liveJwt) {
        headers['X-Supabase-Token'] = liveJwt;
      }
      return headers;
    },
    [subnocteToken, getFreshSupabaseToken]
  );

  const loadReports = useCallback(
    async (silent = false) => {
      if (!subnocteToken) return;
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const headers = await getAuthHeaders();
        const res = await fetch('/api/admin/reports', { headers });
        const data = await readJsonSafe(res);
        if (res.status === 401) {
          onLock();
          setAuthError('Session expired. Enter panel password again.');
          return;
        }
        if (res.status === 403 && data.modBanned) {
          onLock();
          onModerationBanned?.();
          setAuthError(
            data.error || 'Your moderation access has been suspended by @subnocte.'
          );
          return;
        }
        if (!res.ok) {
          setError(data.error || `Failed to load reports (HTTP ${res.status}).`);
          return;
        }
        if (typeof data.isSubnocte === 'boolean') {
          setApiIsSubnocte(data.isSubnocte);
        }
        setReports((data.reports as ModerationReport[]) || []);
      } catch {
        if (!silent) {
          setError('Network error while loading reports.');
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [subnocteToken, getAuthHeaders, onLock, onModerationBanned]
  );

  useEffect(() => {
    if (subnocteToken) {
      loadReports(false);
    }
  }, [subnocteToken, loadReports]);

  useEffect(() => {
    if (subnocteToken && incomingReportSignal > 0) {
      loadReports(true);
    }
  }, [subnocteToken, incomingReportSignal, loadReports]);

  useEffect(() => {
    if (!subnocteToken) return;
    const interval = window.setInterval(() => {
      loadReports(true);
    }, 20000);
    return () => window.clearInterval(interval);
  }, [subnocteToken, loadReports]);

  useEffect(() => {
    if (!inspectedPost && !inspectedUser) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInspectedPost(null);
        setInspectedUser(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectedPost, inspectedUser]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (!password) {
      setAuthError('Enter the panel password.');
      return;
    }

    if (notificationPermission === 'default') {
      onRequestNotifications().catch(() => {});
    }

    setAuthLoading(true);
    try {
      const headers = await getAuthHeaders(true);
      const res = await fetch('/api/admin/subnocte-login', {
        method: 'POST',
        headers,
        body: JSON.stringify({ password }),
      });
      const data = await readJsonSafe(res);
      if (res.status === 403 && data.modBanned) {
        onLock();
        onModerationBanned?.();
        setAuthError(
          data.error || 'Your moderation access has been suspended by @subnocte.'
        );
        return;
      }
      if (!res.ok || !data.token) {
        setAuthError(
          data.error || `Authentication failed (HTTP ${res.status}).`
        );
        return;
      }
      if (typeof data.isSubnocte === 'boolean') {
        setApiIsSubnocte(data.isSubnocte);
      }
      setPassword('');
      onUnlocked(data.token as string);
    } catch {
      setAuthError('Unable to reach server.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleDecision = async (
    report: ModerationReport,
    decision: 'accept' | 'decline'
  ) => {
    if (!subnocteToken) return;
    setBusyReportId(report.id);
    setError(null);
    setNotice(null);

    try {
      const headers = await getAuthHeaders(true);
      const res = await fetch('/api/admin/reports', {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          reportId: report.id,
          decision,
        }),
      });
      const data = await readJsonSafe(res);
      if (res.status === 401) {
        onLock();
        setAuthError('Session expired. Enter panel password again.');
        return;
      }
      if (res.status === 403 && data.modBanned) {
        onLock();
        onModerationBanned?.();
        setAuthError(
          data.error || 'Your moderation access has been suspended by @subnocte.'
        );
        return;
      }
      if (!res.ok) {
        setError(data.error || `Failed to update report (HTTP ${res.status}).`);
        return;
      }

      const updatedRow = data.report as ModerationReport | undefined;
      setReports((prev) =>
        prev.map((item) =>
          item.id === report.id
            ? {
                ...item,
                status: updatedRow?.status || (decision === 'accept' ? 'accepted' : 'declined'),
                resolved_at: updatedRow?.resolved_at || new Date().toISOString(),
                resolved_by: updatedRow?.resolved_by || item.resolved_by,
              }
            : item
        )
      );

      if (decision === 'decline') {
        setNotice('Report declined and ignored.');
      } else if (report.report_type === 'delete_post') {
        setNotice(
          `Accepted report — deleted "${
            report.target_photo?.title || report.photo_snapshot?.title || 'post'
          }".`
        );
      } else if (report.report_type === 'unban_user') {
        setNotice(
          `Accepted request — unbanned @${
            report.target_user?.username || 'user'
          }.`
        );
      } else {
        setNotice(
          `Accepted report — banned @${
            report.target_user?.username || 'user'
          }.`
        );
      }
    } catch {
      setError('Network error while resolving report.');
    } finally {
      setBusyReportId(null);
    }
  };

  const handleInspectPost = async (report: ModerationReport) => {
    if (!subnocteToken) return;
    if (report.photo_restricted && !effectiveIsSubnocte) {
      setError('Private, limited, and followers-only posts can only be viewed by @subnocte.');
      return;
    }

    const fallbackSnapshot = report.target_photo || report.photo_snapshot;
    if (fallbackSnapshot && fallbackSnapshot.image_url) {
      setInspectedPost({
        id: fallbackSnapshot.id,
        title: fallbackSnapshot.title,
        image_url: fallbackSnapshot.image_url,
        privacy: fallbackSnapshot.privacy,
        photo_date: fallbackSnapshot.photo_date,
        created_at: fallbackSnapshot.created_at,
        profiles: report.target_photo?.profiles || report.target_user || null,
      });
    }

    if (!report.target_photo_id) {
      if (fallbackSnapshot && fallbackSnapshot.image_url) {
        setInspectedPost((prev) =>
          prev ? { ...prev, deletedFromDb: true } : prev
        );
      }
      return;
    }

    setPostLoading(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/admin/reports?inspectPhotoId=${encodeURIComponent(
          report.target_photo_id
        )}`,
        { headers }
      );
      const data = await readJsonSafe(res);
      if (res.status === 401) {
        onLock();
        return;
      }
      if (res.status === 403) {
        setInspectedPost(null);
        if (data.modBanned) {
          onLock();
          onModerationBanned?.();
          setAuthError(
            data.error || 'Your moderation access has been suspended by @subnocte.'
          );
        } else {
          setError(
            data.error || 'You do not have permission to view this restricted post.'
          );
        }
        return;
      }
      if (res.status === 404) {
        setInspectedPost((prev) =>
          prev ? { ...prev, deletedFromDb: true } : prev
        );
        return;
      }
      if (res.ok && data.photo) {
        setInspectedPost(data.photo as InspectedPostDetails);
      }
    } catch {
      // keep fallback snapshot
    } finally {
      setPostLoading(false);
    }
  };

  const handleInspectUser = async (userId: string) => {
    if (!subnocteToken || !userId) return;
    setInspectUserTab('posts');
    setUserLoading(true);
    setError(null);

    try {
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/admin/reports?inspectUserId=${encodeURIComponent(userId)}`,
        { headers }
      );
      const data = await readJsonSafe(res);
      if (res.status === 401) {
        onLock();
        return;
      }
      if (res.status === 403 && data.modBanned) {
        onLock();
        onModerationBanned?.();
        setAuthError(
          data.error || 'Your moderation access has been suspended by @subnocte.'
        );
        return;
      }
      if (!res.ok || !data.user) {
        setError(data.error || `Failed to load user (HTTP ${res.status}).`);
        return;
      }
      setInspectedUser({
        user: data.user as Profile,
        photos: (data.photos as Photo[]) || [],
        followers: (data.followers as InspectUserProfile[]) || [],
        following: (data.following as InspectUserProfile[]) || [],
        restricted: (data.restricted as InspectUserProfile[]) || [],
        canViewConnections:
          typeof data.canViewConnections === 'boolean'
            ? data.canViewConnections
            : effectiveIsSubnocte,
      });
    } catch {
      setError('Network error while inspecting user.');
    } finally {
      setUserLoading(false);
    }
  };

  const pendingReports = useMemo(
    () => reports.filter((r) => r.status === 'pending'),
    [reports]
  );

  const historyReports = useMemo(
    () => reports.filter((r) => r.status !== 'pending'),
    [reports]
  );

  const displayedReports =
    activeTab === 'pending' ? pendingReports : historyReports;

  if (!subnocteToken) {
    return (
      <div className="min-h-screen bg-white text-[#0A0A0A] flex flex-col items-center justify-center px-4 py-12">
        <div className="w-full max-w-sm space-y-5">
          <form
            onSubmit={handleUnlock}
            className="bg-white border border-black/[0.08] rounded-3xl p-6 sm:p-8 shadow-sm space-y-5"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[#0A0A0A] text-white flex items-center justify-center shrink-0">
                <Lock className="w-4 h-4" strokeWidth={1.75} />
              </div>
              <div>
                <h1 className="text-lg font-semibold tracking-tight text-[#0A0A0A]">
                  {isSubnocte ? 'Subnocte Panel' : 'Moderation Panel'}
                </h1>
                <p className="text-xs text-[#737373]">
                  Signed in as @{displayActorHandle} · Enter panel passcode
                </p>
              </div>
            </div>

            {notificationPermission !== 'unsupported' && (
              <div className="p-3 rounded-2xl bg-[#F5F5F7] border border-black/[0.06] flex items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  {notificationPermission === 'granted' ? (
                    <Bell className="w-4 h-4 text-[#0A0A0A] shrink-0" />
                  ) : (
                    <BellOff className="w-4 h-4 text-[#737373] shrink-0" />
                  )}
                  <span className="text-xs text-[#0A0A0A] truncate">
                    {notificationPermission === 'granted'
                      ? 'Push notifications active'
                      : notificationPermission === 'denied'
                      ? 'Notifications blocked in browser'
                      : 'Enable report push alerts'}
                  </span>
                </div>
                {notificationPermission === 'default' && (
                  <button
                    type="button"
                    onClick={() => {
                      onRequestNotifications().catch(() => {});
                    }}
                    className="min-h-[32px] px-2.5 py-1 rounded-xl bg-[#0A0A0A] text-white text-[11px] font-medium shrink-0 hover:bg-black/85 transition-colors"
                  >
                    Allow
                  </button>
                )}
              </div>
            )}

            {authError && (
              <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-700">
                {authError}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-[#0A0A0A] mb-1.5">
                Panel Password
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter panel password"
                autoFocus
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0A0A0A] outline-none text-base md:text-sm transition-colors"
              />
            </div>

            <button
              type="submit"
              disabled={authLoading}
              className="w-full min-h-[46px] px-4 py-3 rounded-xl bg-[#0A0A0A] text-white text-sm font-medium hover:bg-black/85 transition-colors disabled:opacity-50"
            >
              {authLoading
                ? 'Verifying...'
                : isSubnocte
                ? 'Unlock Subnocte Panel'
                : 'Unlock Moderation Panel'}
            </button>
          </form>

          <div className="flex items-center justify-between px-1">
            <button
              type="button"
              onClick={onOpenAdmin}
              className="text-xs font-medium text-[#737373] hover:text-[#0A0A0A] transition-colors"
            >
              Open /admin
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="text-xs font-medium text-[#737373] hover:text-[#0A0A0A] inline-flex items-center gap-1.5 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white text-[#0A0A0A]">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-10">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-black/[0.08]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-[#0A0A0A] text-white flex items-center justify-center shrink-0">
              <Shield className="w-4 h-4" strokeWidth={1.75} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-[#0A0A0A]">
                  {effectiveIsSubnocte ? 'Subnocte Reports' : 'Moderation Reports'}
                </h1>
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#0A0A0A] text-white">
                  {effectiveIsSubnocte
                    ? '@subnocte · Owner'
                    : `@${displayActorHandle} · Lead Mod`}
                </span>
              </div>
              <p className="text-xs text-[#737373] tabular-nums mt-0.5">
                {pendingReports.length} pending · {historyReports.length} resolved
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {notificationPermission !== 'unsupported' && (
              <button
                type="button"
                onClick={() => {
                  if (notificationPermission === 'default') {
                    onRequestNotifications().catch(() => {});
                  }
                }}
                className={`min-h-[40px] px-3 py-2 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                  notificationPermission === 'granted'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : notificationPermission === 'denied'
                    ? 'border-red-200 bg-red-50 text-red-700'
                    : 'border-black/[0.1] bg-[#F5F5F7] hover:bg-black/[0.08] text-[#0A0A0A]'
                }`}
              >
                {notificationPermission === 'granted' ? (
                  <Bell className="w-3.5 h-3.5" />
                ) : (
                  <BellOff className="w-3.5 h-3.5" />
                )}
                <span>
                  {notificationPermission === 'granted'
                    ? 'Push On'
                    : notificationPermission === 'denied'
                    ? 'Push Blocked'
                    : 'Enable Push'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => loadReports(false)}
              aria-label="Refresh reports"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] transition-colors"
            >
              <RefreshCw
                className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
                strokeWidth={1.75}
              />
            </button>

            <button
              type="button"
              onClick={onOpenAdmin}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] text-xs font-medium text-[#0A0A0A] inline-flex items-center gap-1.5 transition-colors"
            >
              <Shield className="w-3.5 h-3.5" />
              <span>Full Admin</span>
            </button>

            <button
              type="button"
              onClick={onLock}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-black/[0.12] bg-white hover:bg-[#F5F5F7] text-xs font-medium text-[#0A0A0A] inline-flex items-center gap-1.5 transition-colors"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Lock</span>
            </button>

            <button
              type="button"
              onClick={onSignOut}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-black/[0.12] bg-white hover:bg-[#F5F5F7] text-xs font-medium text-[#0A0A0A] inline-flex items-center gap-1.5 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>

        <div className="mt-6 mb-5">
          <SlidingTabs
            value={activeTab}
            onChange={setActiveTab}
            items={[
              { id: 'pending', label: `Pending (${pendingReports.length})` },
              { id: 'history', label: `History (${historyReports.length})` },
            ]}
          />
        </div>

        {notice && (
          <div className="mb-5 p-3.5 rounded-2xl bg-[#F5F5F7] border border-black/[0.08] text-xs font-medium text-[#0A0A0A]">
            {notice}
          </div>
        )}

        {error && (
          <div className="mb-5 p-3.5 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}

        <div key={activeTab} className="animate-tab-panel">
          {loading && reports.length === 0 ? (
            <div className="space-y-3 animate-pulse">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-36 rounded-3xl bg-[#F5F5F7]" />
              ))}
            </div>
          ) : displayedReports.length === 0 ? (
            <div className="py-16 text-center rounded-3xl border border-black/[0.06] bg-[#FAFAFA] space-y-1.5">
              <p className="text-sm font-medium text-[#0A0A0A]">
                {activeTab === 'pending'
                  ? 'No pending reports'
                  : 'No report history yet'}
              </p>
              <p className="text-xs text-[#737373]">
                {activeTab === 'pending'
                  ? 'Moderator requests to delete posts, ban users, or unban users will appear here.'
                  : 'Accepted and declined reports appear here.'}
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {displayedReports.map((report) => {
                const isDeletePost = report.report_type === 'delete_post';
                const isBanUser = report.report_type === 'ban_user';
                const isUnbanUser = report.report_type === 'unban_user';
                const isPending = report.status === 'pending';
                const busy = busyReportId === report.id;
                const photoPreview = report.target_photo || report.photo_snapshot;
                const isPhotoRestricted = Boolean(
                  report.photo_restricted && !effectiveIsSubnocte
                );
                const targetUser = report.target_user;

                return (
                  <div
                    key={report.id}
                    className="border border-black/[0.08] rounded-3xl bg-white p-5 space-y-4 shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border ${
                            isDeletePost
                              ? 'bg-red-50 border-red-200 text-red-700'
                              : isUnbanUser
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                              : 'bg-amber-50 border-amber-200 text-amber-800'
                          }`}
                        >
                          {isDeletePost ? (
                            <Trash2 className="w-3 h-3" />
                          ) : isUnbanUser ? (
                            <CheckCircle2 className="w-3 h-3" />
                          ) : (
                            <Ban className="w-3 h-3" />
                          )}
                          <span>
                            {isDeletePost
                              ? 'Delete Post'
                              : isUnbanUser
                              ? 'Unban User'
                              : 'Ban User'}
                          </span>
                        </span>

                        {isBanUser && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F5F5F7] text-[#0A0A0A] text-[11px] font-medium">
                            <Clock className="w-3 h-3" />
                            <span>
                              {formatBanDurationLabel(
                                report.ban_permanent,
                                report.ban_duration_hours
                              )}
                            </span>
                          </span>
                        )}

                        {!isPending && (
                          <span
                            className={`px-2.5 py-1 rounded-full text-[11px] font-medium border capitalize ${
                              report.status === 'accepted'
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                : 'bg-[#F5F5F7] border-black/[0.08] text-[#737373]'
                            }`}
                          >
                            {report.status}
                          </span>
                        )}
                      </div>

                      <div className="text-xs text-[#737373] tabular-nums">
                        Reported by{' '}
                        <span className="font-medium text-[#0A0A0A]">
                          @{report.moderator_username}
                        </span>{' '}
                        · {formatDate(report.created_at)}
                      </div>
                    </div>

                    <div className="p-3.5 rounded-2xl bg-[#F5F5F7] border border-black/[0.06] space-y-1">
                      <p className="text-[11px] font-medium text-[#737373] uppercase tracking-wider">
                        Reason
                      </p>
                      <p className="text-sm text-[#0A0A0A] whitespace-pre-wrap leading-relaxed">
                        {report.reason}
                      </p>
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                      <div className="flex items-center gap-3 min-w-0">
                        {isDeletePost && isPhotoRestricted ? (
                          <>
                            <div className="w-14 h-14 rounded-xl border border-black/[0.08] bg-[#F5F5F7] flex items-center justify-center shrink-0 text-[#737373]">
                              <Lock className="w-4 h-4" />
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-[#0A0A0A] truncate">
                                {photoPreview?.title || 'Restricted Post'}
                              </p>
                              <p className="text-xs text-[#737373] truncate">
                                {targetUser
                                  ? `${targetUser.name} · @${targetUser.username}`
                                  : 'Unknown author'}{' '}
                                · Private/Followers post (@subnocte only)
                              </p>
                            </div>
                          </>
                        ) : isDeletePost && photoPreview ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleInspectPost(report)}
                              className="shrink-0 rounded-xl overflow-hidden focus-visible:outline-2 focus-visible:outline-black"
                            >
                              <ResilientImage
                                src={photoPreview.image_url}
                                alt={photoPreview.title}
                                containerClassName="w-14 h-14 rounded-xl border border-black/[0.08]"
                                className="w-full h-full object-cover"
                              />
                            </button>
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-[#0A0A0A] truncate">
                                {photoPreview.title}
                              </p>
                              <p className="text-xs text-[#737373] truncate">
                                {targetUser
                                  ? `${targetUser.name} · @${targetUser.username}`
                                  : 'Unknown author'}
                                {photoPreview.privacy
                                  ? ` · ${photoPreview.privacy}`
                                  : ''}
                              </p>
                            </div>
                          </>
                        ) : targetUser ? (
                          <>
                            {targetUser.avatar_url ? (
                              <img
                                src={targetUser.avatar_url}
                                alt={targetUser.name}
                                referrerPolicy="no-referrer"
                                className="w-11 h-11 rounded-full object-cover border border-black/[0.08] shrink-0"
                              />
                            ) : (
                              <div className="w-11 h-11 rounded-full bg-[#0A0A0A] text-white text-xs font-medium flex items-center justify-center shrink-0">
                                {getInitials(targetUser.name)}
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="flex items-center gap-1">
                                <p className="text-sm font-medium text-[#0A0A0A] truncate">
                                  {targetUser.name}
                                </p>
                                <VerifiedBadge
                                  username={targetUser.username}
                                  isVerified={targetUser.is_verified}
                                />
                              </div>
                              <p className="text-xs text-[#737373] truncate">
                                @{targetUser.username}
                                {targetUser.email ? ` · ${targetUser.email}` : ''}
                              </p>
                            </div>
                          </>
                        ) : (
                          <p className="text-xs text-[#737373]">
                            Target details unavailable
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {(isDeletePost || photoPreview) && !isPhotoRestricted && (
                          <button
                            type="button"
                            onClick={() => handleInspectPost(report)}
                            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] text-xs font-medium text-[#0A0A0A] inline-flex items-center gap-1.5 transition-colors"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>View Post</span>
                          </button>
                        )}

                        {report.target_user_id && (
                          <button
                            type="button"
                            onClick={() =>
                              handleInspectUser(report.target_user_id as string)
                            }
                            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] text-xs font-medium text-[#0A0A0A] inline-flex items-center gap-1.5 transition-colors"
                          >
                            <User className="w-3.5 h-3.5" />
                            <span>View User</span>
                          </button>
                        )}

                        {isPending && (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleDecision(report, 'decline')}
                              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-black/[0.12] bg-white hover:bg-[#F5F5F7] text-xs font-medium text-[#0A0A0A] inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Decline</span>
                            </button>

                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleDecision(report, 'accept')}
                              className={`min-h-[40px] px-4 py-2 rounded-xl text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-50 ${
                                isUnbanUser
                                  ? 'bg-emerald-600 hover:bg-emerald-700'
                                  : 'bg-red-600 hover:bg-red-700'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>
                                {busy
                                  ? 'Applying...'
                                  : isDeletePost
                                  ? 'Accept & Delete'
                                  : isUnbanUser
                                  ? 'Accept & Unban'
                                  : 'Accept & Ban'}
                              </span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {inspectedPost && (
        <ModalPortal>
          <div
            className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 animate-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={`Inspect post ${inspectedPost.title}`}
            onClick={() => setInspectedPost(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg bg-white border border-black/[0.08] rounded-3xl p-6 shadow-2xl space-y-4 animate-modal-pop max-h-[88vh] overflow-y-auto"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-base font-semibold tracking-tight text-[#0A0A0A] truncate">
                    {inspectedPost.title}
                  </h2>
                  <p className="text-xs text-[#737373] mt-0.5">
                    {inspectedPost.profiles
                      ? `${inspectedPost.profiles.name} · @${inspectedPost.profiles.username}`
                      : 'Author unavailable'}
                    {inspectedPost.privacy
                      ? ` · ${inspectedPost.privacy}`
                      : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectedPost(null)}
                  aria-label="Close post preview"
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full hover:bg-[#F5F5F7] transition-colors shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {inspectedPost.deletedFromDb && (
                <div className="p-3 rounded-2xl bg-[#F5F5F7] border border-black/[0.08] text-xs text-[#737373]">
                  This post has already been deleted from the database. Showing saved snapshot.
                </div>
              )}

              <div className="relative rounded-2xl overflow-hidden border border-black/[0.08] bg-[#F5F5F7]">
                <ResilientImage
                  src={inspectedPost.image_url}
                  alt={inspectedPost.title}
                  containerClassName="w-full max-h-[55vh] flex items-center justify-center bg-[#F5F5F7]"
                  className="w-full max-h-[55vh] object-contain"
                />
                {postLoading && (
                  <div className="absolute top-3 right-3 px-2.5 py-1 rounded-full bg-black/70 text-white text-[11px]">
                    Loading...
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#737373]">
                <span className="tabular-nums">
                  {inspectedPost.photo_date || inspectedPost.created_at
                    ? formatDate(
                        (inspectedPost.photo_date ||
                          inspectedPost.created_at) as string
                      )
                    : ''}
                </span>
                <div className="flex items-center gap-2">
                  {inspectedPost.profiles?.id && (
                    <button
                      type="button"
                      onClick={() => {
                        const authorId = inspectedPost.profiles!.id;
                        setInspectedPost(null);
                        handleInspectUser(authorId);
                      }}
                      className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] text-xs font-medium text-[#0A0A0A] inline-flex items-center gap-1.5 transition-colors"
                    >
                      <User className="w-3.5 h-3.5" />
                      <span>View Author</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onOpenCinema({
                        id: inspectedPost.id,
                        title: inspectedPost.title,
                        image_url: inspectedPost.image_url,
                        subtitle: inspectedPost.profiles
                          ? `${inspectedPost.profiles.name} · @${inspectedPost.profiles.username}`
                          : undefined,
                      });
                    }}
                    className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#0A0A0A] hover:bg-black/85 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Expand</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </ModalPortal>
      )}

      {(inspectedUser || userLoading) && (
        <ModalPortal>
          <div
            className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 animate-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Inspect reported user"
            onClick={() => {
              if (!userLoading) setInspectedUser(null);
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-xl bg-white border border-black/[0.08] rounded-3xl p-6 shadow-2xl space-y-5 animate-modal-pop max-h-[88vh] flex flex-col"
            >
              {userLoading && !inspectedUser ? (
                <div className="py-12 text-center text-xs text-[#737373]">
                  Loading user profile...
                </div>
              ) : inspectedUser ? (
                <>
                  <div className="flex items-start justify-between gap-3 shrink-0">
                    <div className="flex items-center gap-3 min-w-0">
                      {inspectedUser.user.avatar_url ? (
                        <img
                          src={inspectedUser.user.avatar_url}
                          alt={inspectedUser.user.name}
                          referrerPolicy="no-referrer"
                          className="w-12 h-12 rounded-full object-cover border border-black/[0.08] shrink-0"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-full bg-[#0A0A0A] text-white text-xs font-medium flex items-center justify-center shrink-0">
                          {getInitials(inspectedUser.user.name)}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <h2 className="text-base font-semibold tracking-tight text-[#0A0A0A] truncate">
                            {inspectedUser.user.name}
                          </h2>
                          <VerifiedBadge
                            username={inspectedUser.user.username}
                            isVerified={inspectedUser.user.is_verified}
                          />
                        </div>
                        <p className="text-xs text-[#737373] truncate">
                          @{inspectedUser.user.username}
                          {inspectedUser.user.email
                            ? ` · ${inspectedUser.user.email}`
                            : ''}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setInspectedUser(null)}
                      aria-label="Close user inspection"
                      className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full hover:bg-[#F5F5F7] transition-colors shrink-0"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {inspectedUser.user.bio && (
                    <p className="text-xs text-[#0A0A0A] bg-[#F5F5F7] rounded-2xl px-3.5 py-2.5 shrink-0">
                      {inspectedUser.user.bio}
                    </p>
                  )}

                  <div className="shrink-0">
                    <SlidingTabs
                      value={
                        inspectedUser.canViewConnections ?? effectiveIsSubnocte
                          ? inspectUserTab
                          : 'posts'
                      }
                      onChange={setInspectUserTab}
                      fullWidth
                      items={
                        inspectedUser.canViewConnections ?? effectiveIsSubnocte
                          ? [
                              {
                                id: 'posts',
                                label: `Posts (${inspectedUser.photos.length})`,
                              },
                              {
                                id: 'followers',
                                label: `Followers (${inspectedUser.followers.length})`,
                              },
                              {
                                id: 'following',
                                label: `Following (${inspectedUser.following.length})`,
                              },
                              {
                                id: 'restricted',
                                label: `Restricted (${inspectedUser.restricted.length})`,
                              },
                            ]
                          : [
                              {
                                id: 'posts',
                                label: `Public Posts (${inspectedUser.photos.length})`,
                              },
                            ]
                      }
                    />
                  </div>

                  <div className="overflow-y-auto flex-1 min-h-[180px] pr-1 -mr-1">
                    {inspectUserTab === 'posts' ? (
                      inspectedUser.photos.length === 0 ? (
                        <div className="py-12 text-center rounded-2xl border border-black/[0.06] bg-[#FAFAFA]">
                          <p className="text-xs text-[#737373]">No posts yet.</p>
                        </div>
                      ) : (
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                          {inspectedUser.photos.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() =>
                                onOpenCinema({
                                  id: p.id,
                                  title: p.title,
                                  image_url: p.image_url,
                                  subtitle: `${inspectedUser.user.name} · @${inspectedUser.user.username}`,
                                })
                              }
                              className="group relative aspect-square rounded-2xl overflow-hidden border border-black/[0.08] bg-[#F5F5F7] text-left"
                            >
                              <ResilientImage
                                src={p.image_url}
                                alt={p.title}
                                containerClassName="w-full h-full"
                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                              />
                              <span className="absolute bottom-1.5 left-1.5 px-2 py-0.5 rounded-full bg-black/70 text-white text-[10px] capitalize">
                                {p.privacy}
                              </span>
                            </button>
                          ))}
                        </div>
                      )
                    ) : (
                      (() => {
                        const list =
                          inspectUserTab === 'followers'
                            ? inspectedUser.followers
                            : inspectUserTab === 'following'
                            ? inspectedUser.following
                            : inspectedUser.restricted;
                        if (list.length === 0) {
                          return (
                            <div className="py-12 text-center rounded-2xl border border-black/[0.06] bg-[#FAFAFA]">
                              <p className="text-xs text-[#737373] inline-flex items-center gap-1.5">
                                <Users className="w-3.5 h-3.5" />
                                <span>None</span>
                              </p>
                            </div>
                          );
                        }
                        return (
                          <div className="divide-y divide-black/[0.06] border border-black/[0.08] rounded-2xl overflow-hidden">
                            {list.map((entry) => (
                              <div
                                key={entry.id}
                                className="px-3.5 py-2.5 flex items-center justify-between gap-3 bg-white"
                              >
                                <div className="flex items-center gap-3 min-w-0">
                                  {entry.avatar_url ? (
                                    <img
                                      src={entry.avatar_url}
                                      alt={entry.name}
                                      referrerPolicy="no-referrer"
                                      className="w-8 h-8 rounded-full object-cover border border-black/[0.08] shrink-0"
                                    />
                                  ) : (
                                    <div className="w-8 h-8 rounded-full bg-[#0A0A0A] text-white text-[10px] font-medium flex items-center justify-center shrink-0">
                                      {getInitials(entry.name)}
                                    </div>
                                  )}
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1">
                                      <span className="text-xs font-medium text-[#0A0A0A] truncate">
                                        {entry.name}
                                      </span>
                                      <VerifiedBadge
                                        username={entry.username}
                                        isVerified={entry.is_verified}
                                      />
                                    </div>
                                    <p className="text-[11px] text-[#737373] truncate">
                                      @{entry.username}
                                    </p>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleInspectUser(entry.id)}
                                  className="min-h-[32px] px-2.5 py-1 rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] text-[11px] font-medium text-[#0A0A0A]"
                                >
                                  Inspect
                                </button>
                              </div>
                            ))}
                          </div>
                        );
                      })()
                    )}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
};
