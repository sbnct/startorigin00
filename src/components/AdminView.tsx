import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Ban,
  CheckCircle2,
  Clock,
  Lock,
  LogOut,
  RefreshCw,
  Search,
  Shield,
  ShieldOff,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { CinemaPhoto, PhotoWithAuthor, Profile } from '../types';
import { supabase } from '../lib/supabase';
import { formatDate, getInitials } from '../lib/utils';
import { ResilientImage } from './ResilientImage';
import { VerifiedBadge } from './VerifiedBadge';
import { SlidingTabs } from './SlidingTabs';
import { ModalPortal } from './ModalPortal';

interface AdminViewProps {
  onExitAdmin: () => void;
  onOpenCinema: (photo: CinemaPhoto) => void;
  supabaseAccessToken?: string | null;
  currentUserUsername?: string | null;
}

type AdminTab = 'posts' | 'users';
type UserFilter = 'all' | 'banned' | 'mod_banned';
type ConnectionTab = 'followers' | 'following' | 'restricted';
type BanPreset = '1h' | '24h' | '72h' | '168h' | '720h' | 'permanent' | 'custom';
type CustomUnit = 'hours' | 'days';
type BanTargetUser = Pick<
  Profile,
  'id' | 'name' | 'username' | 'avatar_url' | 'is_verified'
> &
  Partial<Pick<Profile, 'banned_until' | 'ban_reason' | 'mod_banned_until' | 'mod_ban_reason'>>;

const ADMIN_TOKEN_STORAGE_KEY = 'startorigin_admin_token';

const BAN_PRESET_OPTIONS: { id: BanPreset; label: string; hours?: number }[] = [
  { id: '1h', label: '1 Hour', hours: 1 },
  { id: '24h', label: '24 Hours', hours: 24 },
  { id: '72h', label: '3 Days', hours: 72 },
  { id: '168h', label: '7 Days', hours: 168 },
  { id: '720h', label: '30 Days', hours: 720 },
  { id: 'permanent', label: 'Permanent' },
  { id: 'custom', label: 'Custom' },
];

function isBanActive(bannedUntil?: string | null): boolean {
  if (!bannedUntil) return false;
  const ts = new Date(bannedUntil).getTime();
  return Number.isFinite(ts) && ts > Date.now();
}

function isPermanentBan(bannedUntil?: string | null): boolean {
  if (!bannedUntil) return false;
  const ts = new Date(bannedUntil).getTime();
  return Number.isFinite(ts) && ts > Date.now() + 50 * 365 * 24 * 3600_000;
}

function formatBanExpiry(bannedUntil: string): string {
  const date = new Date(bannedUntil);
  if (Number.isNaN(date.getTime())) return bannedUntil;
  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

async function readJsonSafe(res: Response): Promise<Record<string, any>> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, any>;
  } catch {
    return {
      error: `Server returned HTTP ${res.status}. Check /api/admin configuration and environment variables.`,
    };
  }
}

export const AdminView: React.FC<AdminViewProps> = ({
  onExitAdmin,
  onOpenCinema,
  supabaseAccessToken = null,
  currentUserUsername = null,
}) => {
  const [token, setToken] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  const [isSubnocte, setIsSubnocte] = useState(false);
  const [canModerateDirect, setCanModerateDirect] = useState(false);
  const [serverActorUsername, setServerActorUsername] = useState<string | null>(null);
  const [modSuspendedMessage, setModSuspendedMessage] = useState<string | null>(null);
  const [actorResolved, setActorResolved] = useState(false);
  const [adminTab, setAdminTab] = useState<AdminTab>('posts');
  const [photos, setPhotos] = useState<PhotoWithAuthor[]>([]);
  const [users, setUsers] = useState<Profile[]>([]);
  const [loadingPhotos, setLoadingPhotos] = useState(false);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [userFilter, setUserFilter] = useState<UserFilter>('all');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [reportModal, setReportModal] = useState<
    | { type: 'delete_post'; photo: PhotoWithAuthor }
    | { type: 'ban_user'; user: BanTargetUser }
    | { type: 'unban_user'; user: BanTargetUser }
    | null
  >(null);
  const [reportReason, setReportReason] = useState('');
  const [reportBanPreset, setReportBanPreset] = useState<BanPreset>('24h');
  const [reportCustomValue, setReportCustomValue] = useState('12');
  const [reportCustomUnit, setReportCustomUnit] = useState<CustomUnit>('hours');
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportSubmitting, setReportSubmitting] = useState(false);

  const [banModalUser, setBanModalUser] = useState<BanTargetUser | null>(null);
  const [banPreset, setBanPreset] = useState<BanPreset>('24h');
  const [customValue, setCustomValue] = useState('12');
  const [customUnit, setCustomUnit] = useState<CustomUnit>('hours');
  const [banReason, setBanReason] = useState('');
  const [banBusyId, setBanBusyId] = useState<string | null>(null);

  const [modBanModalUser, setModBanModalUser] = useState<BanTargetUser | null>(null);
  const [modBanPreset, setModBanPreset] = useState<BanPreset>('24h');
  const [modCustomValue, setModCustomValue] = useState('12');
  const [modCustomUnit, setModCustomUnit] = useState<CustomUnit>('hours');
  const [modBanReason, setModBanReason] = useState('');
  const [modBanBusyId, setModBanBusyId] = useState<string | null>(null);

  const [connectionsUser, setConnectionsUser] = useState<BanTargetUser | null>(null);
  const [connectionsTab, setConnectionsTab] = useState<ConnectionTab>('followers');
  const [connectionsLoading, setConnectionsLoading] = useState(false);
  const [connectionsError, setConnectionsError] = useState<string | null>(null);
  const [connectionsData, setConnectionsData] = useState<{
    followers: BanTargetUser[];
    following: BanTargetUser[];
    restricted: BanTargetUser[];
  }>({
    followers: [],
    following: [],
    restricted: [],
  });

  useEffect(() => {
    try {
      sessionStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, []);

  const clearToken = useCallback(() => {
    setToken(null);
    setIsSubnocte(false);
    setCanModerateDirect(false);
    setServerActorUsername(null);
    setActorResolved(false);
    try {
      sessionStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, []);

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
      // fall back to prop
    }
    return supabaseAccessToken || null;
  }, [supabaseAccessToken]);

  const getAuthHeaders = useCallback(
    async (includeJson = false): Promise<Record<string, string>> => {
      const headers: Record<string, string> = {};
      if (includeJson) {
        headers['Content-Type'] = 'application/json';
      }
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const liveJwt = await getFreshSupabaseToken();
      if (liveJwt) {
        headers['X-Supabase-Token'] = liveJwt;
      }
      return headers;
    },
    [token, getFreshSupabaseToken]
  );

  const loadPhotos = useCallback(async () => {
    if (!token) return;
    setLoadingPhotos(true);
    setError(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/photos', {
        headers,
      });
      if (res.status === 401) {
        clearToken();
        setAuthError('Session expired. Enter admin password again.');
        return;
      }
      const data = await readJsonSafe(res);
      if (res.status === 403 && data.modBanned) {
        clearToken();
        setModSuspendedMessage(
          data.error ||
            'Your moderation access is suspended. You can still use StartOrigin normally.'
        );
        return;
      }
      if (!res.ok) {
        setError(data.error || `Failed to load posts (HTTP ${res.status}).`);
        return;
      }
      setIsSubnocte(data.isSubnocte === true);
      setCanModerateDirect(
        data.canModerateDirect === true || data.isSubnocte === true
      );
      if (typeof data.actorUsername === 'string' && data.actorUsername.trim()) {
        setServerActorUsername(data.actorUsername.trim());
      }
      setActorResolved(true);
      setPhotos((data.photos as PhotoWithAuthor[]) || []);
    } catch {
      setError('Network error while loading posts.');
    } finally {
      setLoadingPhotos(false);
    }
  }, [token, getAuthHeaders, clearToken]);

  const loadUsers = useCallback(async () => {
    if (!token) return;
    setLoadingUsers(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/users', {
        headers,
      });
      if (res.status === 401) {
        clearToken();
        setAuthError('Session expired. Enter admin password again.');
        return;
      }
      const data = await readJsonSafe(res);
      if (res.status === 403 && data.modBanned) {
        clearToken();
        setModSuspendedMessage(
          data.error ||
            'Your moderation access is suspended. You can still use StartOrigin normally.'
        );
        return;
      }
      if (!res.ok) {
        setError((prev) => prev || data.error || `Failed to load users (HTTP ${res.status}).`);
        return;
      }
      if (typeof data.isSubnocte === 'boolean') {
        setIsSubnocte(data.isSubnocte);
        setActorResolved(true);
      }
      if (typeof data.canModerateDirect === 'boolean') {
        setCanModerateDirect(data.canModerateDirect);
      }
      if (typeof data.actorUsername === 'string' && data.actorUsername.trim()) {
        setServerActorUsername(data.actorUsername.trim());
      }
      setUsers((data.users as Profile[]) || []);
    } catch {
      setError((prev) => prev || 'Network error while loading users.');
    } finally {
      setLoadingUsers(false);
    }
  }, [token, getAuthHeaders, clearToken]);

  const refreshAll = useCallback(() => {
    loadPhotos();
    loadUsers();
  }, [loadPhotos, loadUsers]);

  useEffect(() => {
    if (token) {
      refreshAll();
    }
  }, [token, refreshAll]);

  useEffect(() => {
    if (!banModalUser && !modBanModalUser && !reportModal && !connectionsUser) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !banBusyId && !modBanBusyId && !reportSubmitting) {
        setBanModalUser(null);
        setModBanModalUser(null);
        setReportModal(null);
        setConnectionsUser(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    banModalUser,
    modBanModalUser,
    reportModal,
    connectionsUser,
    banBusyId,
    modBanBusyId,
    reportSubmitting,
  ]);

  const openConnectionsModal = useCallback(
    async (
      targetUser: BanTargetUser,
      initialTab: ConnectionTab = 'followers'
    ) => {
      if (!token || !isSubnocte) return;
      const existing = users.find((u) => u.id === targetUser.id) || targetUser;
      setConnectionsUser(existing);
      setConnectionsTab(initialTab);
      setConnectionsError(null);
      setConnectionsLoading(true);
      setConnectionsData({ followers: [], following: [], restricted: [] });

      try {
        const headers = await getAuthHeaders();
        const res = await fetch(
          `/api/admin/users?connectionsFor=${encodeURIComponent(existing.id)}`,
          {
            headers,
          }
        );
        if (res.status === 401) {
          clearToken();
          setConnectionsUser(null);
          return;
        }
        const data = await readJsonSafe(res);
        if (!res.ok) {
          setConnectionsError(
            data.error || `Failed to load connections (HTTP ${res.status}).`
          );
          return;
        }
        setConnectionsData({
          followers: (data.followers as BanTargetUser[]) || [],
          following: (data.following as BanTargetUser[]) || [],
          restricted: (data.restricted as BanTargetUser[]) || [],
        });
      } catch {
        setConnectionsError('Network error while loading user connections.');
      } finally {
        setConnectionsLoading(false);
      }
    },
    [token, isSubnocte, users, getAuthHeaders, clearToken]
  );

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setModSuspendedMessage(null);
    if (!password) {
      setAuthError('Enter the admin password.');
      return;
    }
    setAuthLoading(true);
    try {
      const headers = await getAuthHeaders(true);
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers,
        body: JSON.stringify({ password }),
      });
      const data = await readJsonSafe(res);
      if (res.status === 403 && data.modBanned) {
        setModSuspendedMessage(
          data.error ||
            'Your moderation access is suspended. You can still use StartOrigin normally.'
        );
        return;
      }
      if (!res.ok || !data.token) {
        setAuthError(
          data.error || `Authentication failed (HTTP ${res.status}).`
        );
        return;
      }
      setToken(data.token);
      setPassword('');
    } catch {
      setAuthError('Unable to reach server.');
    } finally {
      setAuthLoading(false);
    }
  };

  const openReportDeleteModal = (photo: PhotoWithAuthor) => {
    setReportModal({ type: 'delete_post', photo });
    setReportReason('');
    setReportError(null);
  };

  const openReportBanModal = (targetUser: BanTargetUser) => {
    setReportModal({ type: 'ban_user', user: targetUser });
    setReportReason('');
    setReportBanPreset('24h');
    setReportCustomValue('12');
    setReportCustomUnit('hours');
    setReportError(null);
  };

  const openReportUnbanModal = (targetUser: BanTargetUser) => {
    setReportModal({ type: 'unban_user', user: targetUser });
    setReportReason('');
    setReportError(null);
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !reportModal) return;

    const cleanReason = reportReason.trim();
    if (!cleanReason) {
      setReportError(
        reportModal.type === 'delete_post'
          ? 'Please enter the reason for deleting this post.'
          : reportModal.type === 'unban_user'
          ? 'Please enter the reason for unbanning this user.'
          : 'Please enter the reason for banning this user.'
      );
      return;
    }

    let permanent = false;
    let durationHours: number | undefined;
    if (reportModal.type === 'ban_user') {
      permanent = reportBanPreset === 'permanent';
      if (!permanent) {
        if (reportBanPreset === 'custom') {
          const numeric = Number(reportCustomValue);
          if (!Number.isFinite(numeric) || numeric <= 0) {
            setReportError('Enter a valid custom ban duration.');
            return;
          }
          durationHours = reportCustomUnit === 'days' ? numeric * 24 : numeric;
        } else {
          durationHours =
            BAN_PRESET_OPTIONS.find((opt) => opt.id === reportBanPreset)?.hours || 24;
        }
      }
    }

    setReportSubmitting(true);
    setReportError(null);
    setError(null);
    setNotice(null);

    try {
      const headers = await getAuthHeaders(true);
      const payload =
        reportModal.type === 'delete_post'
          ? {
              reportType: 'delete_post',
              targetPhotoId: reportModal.photo.id,
              reason: cleanReason,
            }
          : reportModal.type === 'unban_user'
          ? {
              reportType: 'unban_user',
              targetUserId: reportModal.user.id,
              reason: cleanReason,
            }
          : {
              reportType: 'ban_user',
              targetUserId: reportModal.user.id,
              reason: cleanReason,
              permanent,
              durationHours: permanent ? undefined : durationHours,
            };

      const res = await fetch('/api/admin/reports', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        clearToken();
        setReportModal(null);
        setAuthError('Session expired. Enter admin password again.');
        return;
      }
      const data = await readJsonSafe(res);
      if (res.status === 403 && data.modBanned) {
        clearToken();
        setReportModal(null);
        setModSuspendedMessage(
          data.error ||
            'Your moderation access is suspended. You can still use StartOrigin normally.'
        );
        return;
      }
      if (!res.ok) {
        setReportError(data.error || `Failed to send report (HTTP ${res.status}).`);
        return;
      }

      const targetLabel =
        reportModal.type === 'delete_post'
          ? `post "${reportModal.photo.title}"`
          : `@${reportModal.user.username}`;
      setReportModal(null);
      setReportReason('');
      setNotice(
        reportModal.type === 'unban_user'
          ? `Sent unban request for ${targetLabel} to @subnocte, @w1nterxd & @ggez.`
          : `Sent report for ${targetLabel} to @subnocte, @w1nterxd & @ggez.`
      );
    } catch {
      setReportError('Network error while sending report.');
    } finally {
      setReportSubmitting(false);
    }
  };

  const handleDeletePost = async (photo: PhotoWithAuthor) => {
    if (!token) return;
    if (!canModerateDirect) {
      setConfirmDeleteId(null);
      openReportDeleteModal(photo);
      return;
    }

    setDeletingId(photo.id);
    setError(null);
    setNotice(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/admin/photos/${encodeURIComponent(photo.id)}`, {
        method: 'DELETE',
        headers,
      });
      if (res.status === 401) {
        clearToken();
        return;
      }
      const data = await readJsonSafe(res);
      if (res.status === 403) {
        if (data.modBanned) {
          clearToken();
          setConfirmDeleteId(null);
          setModSuspendedMessage(
            data.error ||
              'Your moderation access is suspended. You can still use StartOrigin normally.'
          );
          return;
        }
        setConfirmDeleteId(null);
        openReportDeleteModal(photo);
        return;
      }
      if (!res.ok) {
        setError(data.error || `Failed to delete post (HTTP ${res.status}).`);
        return;
      }
      setPhotos((prev) => prev.filter((p) => p.id !== photo.id));
      setConfirmDeleteId(null);
      setNotice(`Deleted "${photo.title}".`);
    } catch {
      setError('Network error while deleting post.');
    } finally {
      setDeletingId(null);
    }
  };

  const openBanModal = (targetUser: BanTargetUser) => {
    if (!canModerateDirect) {
      openReportBanModal(targetUser);
      return;
    }
    const existing: BanTargetUser = users.find((u) => u.id === targetUser.id) || targetUser;
    setBanModalUser(existing);
    setBanPreset(isPermanentBan(existing.banned_until) ? 'permanent' : '24h');
    setCustomValue('12');
    setCustomUnit('hours');
    setBanReason(existing.ban_reason || '');
    setError(null);
  };

  const syncUpdatedUser = (updatedUser: Profile) => {
    setUsers((prev) => {
      const exists = prev.some((u) => u.id === updatedUser.id);
      if (!exists) return [updatedUser, ...prev];
      return prev.map((u) => (u.id === updatedUser.id ? updatedUser : u));
    });
    setPhotos((prev) =>
      prev.map((p) =>
        p.profiles && p.profiles.id === updatedUser.id
          ? { ...p, profiles: { ...p.profiles, ...updatedUser } }
          : p
      )
    );
  };

  const handleApplyBan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !banModalUser) return;

    const permanent = banPreset === 'permanent';
    let durationHours = 24;

    if (!permanent) {
      if (banPreset === 'custom') {
        const numeric = Number(customValue);
        if (!Number.isFinite(numeric) || numeric <= 0) {
          setError('Enter a valid custom duration.');
          return;
        }
        durationHours = customUnit === 'days' ? numeric * 24 : numeric;
      } else {
        durationHours =
          BAN_PRESET_OPTIONS.find((opt) => opt.id === banPreset)?.hours || 24;
      }
    }

    setBanBusyId(banModalUser.id);
    setError(null);
    setNotice(null);
    try {
      const headers = await getAuthHeaders(true);
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          userId: banModalUser.id,
          permanent,
          durationHours: permanent ? undefined : durationHours,
          reason: banReason.trim(),
        }),
      });
      if (res.status === 401) {
        clearToken();
        return;
      }
      const data = await readJsonSafe(res);
      if (res.status === 403 && data.modBanned) {
        clearToken();
        setBanModalUser(null);
        setModSuspendedMessage(
          data.error ||
            'Your moderation access is suspended. You can still use StartOrigin normally.'
        );
        return;
      }
      if (!res.ok || !data.user) {
        setError(data.error || `Failed to ban user (HTTP ${res.status}).`);
        return;
      }

      const updated = data.user as Profile;
      syncUpdatedUser(updated);
      setBanModalUser(null);
      setNotice(
        permanent
          ? `Permanently banned @${updated.username}.`
          : `Banned @${updated.username} until ${formatBanExpiry(updated.banned_until || '')}.`
      );
    } catch {
      setError('Network error while updating ban.');
    } finally {
      setBanBusyId(null);
    }
  };

  const handleUnbanUser = async (targetUser: BanTargetUser) => {
    if (!token) return;
    if (!canModerateDirect) {
      openReportUnbanModal(targetUser);
      return;
    }
    setBanBusyId(targetUser.id);
    setError(null);
    setNotice(null);
    try {
      const headers = await getAuthHeaders(true);
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          userId: targetUser.id,
          unban: true,
        }),
      });
      if (res.status === 401) {
        clearToken();
        return;
      }
      const data = await readJsonSafe(res);
      if (res.status === 403 && data.modBanned) {
        clearToken();
        setBanModalUser(null);
        setModSuspendedMessage(
          data.error ||
            'Your moderation access is suspended. You can still use StartOrigin normally.'
        );
        return;
      }
      if (!res.ok || !data.user) {
        setError(data.error || `Failed to unban user (HTTP ${res.status}).`);
        return;
      }
      const updated = data.user as Profile;
      syncUpdatedUser(updated);
      if (banModalUser?.id === updated.id) {
        setBanModalUser(null);
      }
      setNotice(`Unbanned @${updated.username}.`);
    } catch {
      setError('Network error while unbanning user.');
    } finally {
      setBanBusyId(null);
    }
  };

  const openModBanModal = (targetUser: BanTargetUser) => {
    if (!isSubnocte) return;
    const existing: BanTargetUser =
      users.find((u) => u.id === targetUser.id) || targetUser;
    setModBanModalUser(existing);
    setModBanPreset(isPermanentBan(existing.mod_banned_until) ? 'permanent' : '24h');
    setModCustomValue('12');
    setModCustomUnit('hours');
    setModBanReason(existing.mod_ban_reason || '');
    setError(null);
  };

  const handleApplyModBan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !modBanModalUser || !isSubnocte) return;

    const permanent = modBanPreset === 'permanent';
    let durationHours = 24;

    if (!permanent) {
      if (modBanPreset === 'custom') {
        const numeric = Number(modCustomValue);
        if (!Number.isFinite(numeric) || numeric <= 0) {
          setError('Enter a valid custom moderator ban duration.');
          return;
        }
        durationHours = modCustomUnit === 'days' ? numeric * 24 : numeric;
      } else {
        durationHours =
          BAN_PRESET_OPTIONS.find((opt) => opt.id === modBanPreset)?.hours || 24;
      }
    }

    setModBanBusyId(modBanModalUser.id);
    setError(null);
    setNotice(null);
    try {
      const headers = await getAuthHeaders(true);
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          userId: modBanModalUser.id,
          modBan: true,
          permanent,
          durationHours: permanent ? undefined : durationHours,
          reason: modBanReason.trim(),
        }),
      });
      if (res.status === 401) {
        clearToken();
        return;
      }
      const data = await readJsonSafe(res);
      if (!res.ok || !data.user) {
        setError(data.error || `Failed to ban moderator (HTTP ${res.status}).`);
        return;
      }

      const updated = data.user as Profile;
      syncUpdatedUser(updated);
      setModBanModalUser(null);
      setNotice(
        permanent
          ? `Suspended moderation access for @${updated.username} permanently.`
          : `Suspended moderation access for @${updated.username} until ${formatBanExpiry(
              updated.mod_banned_until || ''
            )}.`
      );
    } catch {
      setError('Network error while updating moderator status.');
    } finally {
      setModBanBusyId(null);
    }
  };

  const handleUnbanMod = async (targetUser: BanTargetUser) => {
    if (!token || !isSubnocte) return;
    setModBanBusyId(targetUser.id);
    setError(null);
    setNotice(null);
    try {
      const headers = await getAuthHeaders(true);
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          userId: targetUser.id,
          modUnban: true,
        }),
      });
      if (res.status === 401) {
        clearToken();
        return;
      }
      const data = await readJsonSafe(res);
      if (!res.ok || !data.user) {
        setError(data.error || `Failed to unban moderator (HTTP ${res.status}).`);
        return;
      }
      const updated = data.user as Profile;
      syncUpdatedUser(updated);
      if (modBanModalUser?.id === updated.id) {
        setModBanModalUser(null);
      }
      setNotice(`Restored moderation access for @${updated.username}.`);
    } catch {
      setError('Network error while restoring moderator access.');
    } finally {
      setModBanBusyId(null);
    }
  };

  const userMap = useMemo(() => {
    const map = new Map<string, Profile>();
    for (const u of users) {
      map.set(u.id, u);
    }
    return map;
  }, [users]);

  const bannedUsersCount = useMemo(
    () => users.filter((u) => isBanActive(u.banned_until)).length,
    [users]
  );

  const modBannedUsersCount = useMemo(
    () => users.filter((u) => isBanActive(u.mod_banned_until)).length,
    [users]
  );

  const visiblePhotos = useMemo(() => {
    if (isSubnocte) return photos;
    return photos.filter(
      (p) =>
        p.privacy !== 'followers' &&
        p.privacy !== 'limited' &&
        p.privacy !== 'private'
    );
  }, [photos, isSubnocte]);

  const filteredPhotos = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return visiblePhotos;
    return visiblePhotos.filter((p) => {
      const titleMatch = p.title.toLowerCase().includes(q);
      const userMatch = (p.profiles?.username || '').toLowerCase().includes(q);
      const nameMatch = (p.profiles?.name || '').toLowerCase().includes(q);
      return titleMatch || userMatch || nameMatch;
    });
  }, [visiblePhotos, query]);

  const filteredUsers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users.filter((u) => {
      if (userFilter === 'banned' && !isBanActive(u.banned_until)) {
        return false;
      }
      if (userFilter === 'mod_banned' && !isBanActive(u.mod_banned_until)) {
        return false;
      }
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q)
      );
    });
  }, [users, userFilter, query]);

  if (modSuspendedMessage) {
    return (
      <div className="min-h-screen bg-white text-[#0A0A0A] flex flex-col items-center justify-center px-4 py-12">
        <div className="w-full max-w-md bg-white border border-black/[0.08] rounded-3xl p-6 sm:p-8 shadow-sm text-center space-y-5">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center mx-auto">
            <ShieldOff className="w-5 h-5" strokeWidth={1.75} />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-xl font-semibold tracking-tight text-[#0A0A0A]">
              Moderation Access Suspended
            </h1>
            <p className="text-xs text-[#737373] leading-relaxed">
              {modSuspendedMessage}
            </p>
          </div>
          <button
            type="button"
            onClick={onExitAdmin}
            className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0A0A0A] text-white text-xs font-medium hover:bg-black/85 transition-colors inline-flex items-center justify-center gap-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to StartOrigin</span>
          </button>
        </div>
      </div>
    );
  }

  if (!token) {
    return (
      <div className="min-h-screen bg-white text-[#0A0A0A] flex flex-col items-center justify-center px-4 py-12">
        <div className="w-full max-w-sm">
          <button
            type="button"
            onClick={onExitAdmin}
            className="min-h-[40px] px-3.5 py-2 mb-6 rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] text-xs font-medium text-[#0A0A0A] inline-flex items-center gap-2 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to StartOrigin</span>
          </button>

          <form
            onSubmit={handleLogin}
            className="bg-white border border-black/[0.08] rounded-3xl p-6 sm:p-8 shadow-sm space-y-5"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[#0A0A0A] text-white flex items-center justify-center shrink-0">
                <Lock className="w-4 h-4" strokeWidth={1.75} />
              </div>
              <div>
                <h1 className="text-lg font-semibold tracking-tight text-[#0A0A0A]">
                  Admin
                </h1>
                <p className="text-xs text-[#737373]">StartOrigin Moderation</p>
              </div>
            </div>

            {authError && (
              <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-700">
                {authError}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-[#0A0A0A] mb-1.5">
                Password
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter admin password"
                autoFocus
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0A0A0A] outline-none text-base md:text-sm transition-colors"
              />
            </div>

            <button
              type="submit"
              disabled={authLoading}
              className="w-full min-h-[46px] px-4 py-3 rounded-xl bg-[#0A0A0A] text-white text-sm font-medium hover:bg-black/85 transition-colors disabled:opacity-50"
            >
              {authLoading ? 'Verifying...' : 'Unlock'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white text-[#0A0A0A]">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-10">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-black/[0.08]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-[#0A0A0A] text-white flex items-center justify-center shrink-0">
              <Shield className="w-4 h-4" strokeWidth={1.75} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-[#0A0A0A]">
                  Admin Panel
                </h1>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${
                    canModerateDirect
                      ? 'bg-[#0A0A0A] text-white border-[#0A0A0A]'
                      : 'bg-[#F5F5F7] text-[#737373] border-black/[0.08]'
                  }`}
                >
                  {!actorResolved
                    ? 'Verifying access...'
                    : isSubnocte
                    ? '@subnocte · Owner'
                    : canModerateDirect
                    ? `@${(serverActorUsername || currentUserUsername || 'lead_mod').trim().toLowerCase()} · Lead Mod`
                    : (serverActorUsername || currentUserUsername)
                    ? `@${(serverActorUsername || currentUserUsername || '').trim()} · Moderator`
                    : 'Moderator View'}
                </span>
              </div>
              <p className="text-xs text-[#737373] tabular-nums mt-0.5">
                {visiblePhotos.length} {visiblePhotos.length === 1 ? 'post' : 'posts'} · {users.length}{' '}
                {users.length === 1 ? 'user' : 'users'}
                {bannedUsersCount > 0 ? ` · ${bannedUsersCount} banned` : ''}
                {isSubnocte && modBannedUsersCount > 0
                  ? ` · ${modBannedUsersCount} mod banned`
                  : ''}
                {!isSubnocte ? ' · Private posts hidden' : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={refreshAll}
              aria-label="Refresh moderation data"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] transition-colors"
            >
              <RefreshCw
                className={`w-4 h-4 ${loadingPhotos || loadingUsers ? 'animate-spin' : ''}`}
                strokeWidth={1.75}
              />
            </button>

            <button
              type="button"
              onClick={onExitAdmin}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] text-xs font-medium text-[#0A0A0A] inline-flex items-center gap-1.5 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{canModerateDirect ? 'Reports' : 'App'}</span>
            </button>

            <button
              type="button"
              onClick={clearToken}
              className="min-h-[40px] px-4 py-2 rounded-xl border border-black/[0.12] bg-white hover:bg-[#F5F5F7] text-xs font-medium text-[#0A0A0A] inline-flex items-center gap-1.5 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Lock</span>
            </button>
          </div>
        </div>

        {/* Navigation tabs + user filter */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mt-6">
          <SlidingTabs
            value={adminTab}
            onChange={(next) => {
              setAdminTab(next);
              setQuery('');
            }}
            items={[
              { id: 'posts', label: `Posts (${visiblePhotos.length})` },
              {
                id: 'users',
                label: (
                  <span className="inline-flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5" />
                    <span>Users ({users.length})</span>
                  </span>
                ),
              },
            ]}
          />

          {adminTab === 'users' && (
            <SlidingTabs
              value={userFilter}
              onChange={setUserFilter}
              items={[
                { id: 'all', label: 'All' },
                { id: 'banned', label: `Banned (${bannedUsersCount})` },
                ...(isSubnocte
                  ? [
                      {
                        id: 'mod_banned' as const,
                        label: `Mod Banned (${modBannedUsersCount})`,
                      },
                    ]
                  : []),
              ]}
            />
          )}
        </div>

        {/* Search */}
        <div className="relative my-5">
          <Search
            className="w-4 h-4 text-[#737373] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none"
            strokeWidth={1.75}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              adminTab === 'posts'
                ? 'Filter posts by title or @username...'
                : 'Filter users by name, @username, or email...'
            }
            className="w-full min-h-[44px] pl-11 pr-10 py-2.5 rounded-2xl bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0A0A0A] outline-none text-base md:text-sm transition-colors"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear filter"
              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-full hover:bg-black/[0.06] absolute right-2 top-1/2 -translate-y-1/2 text-[#737373]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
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

        <div key={adminTab} className="animate-tab-panel">
          {adminTab === 'posts' ? (
            loadingPhotos && photos.length === 0 ? (
              <div className="space-y-3 animate-pulse">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-20 rounded-2xl bg-[#F5F5F7]" />
                ))}
              </div>
            ) : filteredPhotos.length === 0 ? (
              <div className="py-16 text-center rounded-3xl border border-black/[0.06] bg-[#FAFAFA]">
                <p className="text-xs text-[#737373]">No posts found.</p>
              </div>
            ) : (
              <div className="divide-y divide-black/[0.06] border border-black/[0.08] rounded-3xl bg-white overflow-hidden">
                {filteredPhotos.map((photo) => {
                  const author: BanTargetUser | undefined = photo.profiles
                    ? userMap.get(photo.profiles.id) || photo.profiles
                    : undefined;
                  const authorBanned = author ? isBanActive(author.banned_until) : false;
                  const isConfirming = confirmDeleteId === photo.id;
                  const isDeleting = deletingId === photo.id;

                  return (
                    <div
                      key={photo.id}
                      className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="flex items-center gap-3.5 min-w-0">
                        <button
                          type="button"
                          onClick={() =>
                            onOpenCinema({
                              id: photo.id,
                              title: photo.title,
                              image_url: photo.image_url,
                              subtitle: author
                                ? `${author.name} · @${author.username}`
                                : undefined,
                            })
                          }
                          className="shrink-0 rounded-xl overflow-hidden focus-visible:outline-2 focus-visible:outline-black"
                        >
                          <ResilientImage
                            src={photo.image_url}
                            alt={photo.title}
                            containerClassName="w-16 h-16 rounded-xl border border-black/[0.08]"
                            className="w-full h-full object-cover"
                          />
                        </button>

                        <div className="min-w-0 space-y-1">
                          <p className="text-sm font-medium text-[#0A0A0A] truncate">
                            {photo.title}
                          </p>

                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#737373]">
                            {author ? (
                              <span className="inline-flex items-center gap-1 text-[#0A0A0A] font-medium">
                                {author.avatar_url ? (
                                  <img
                                    src={author.avatar_url}
                                    alt={author.name}
                                    referrerPolicy="no-referrer"
                                    className="w-4 h-4 rounded-full object-cover"
                                  />
                                ) : (
                                  <span className="w-4 h-4 rounded-full bg-[#0A0A0A] text-white text-[8px] flex items-center justify-center">
                                    {getInitials(author.name)}
                                  </span>
                                )}
                                <span>{author.name}</span>
                                <VerifiedBadge
                                  username={author.username}
                                  isVerified={author.is_verified}
                                />
                                <span className="text-[#737373] font-normal">
                                  @{author.username}
                                </span>
                              </span>
                            ) : (
                              <span>Unknown user</span>
                            )}
                            <span aria-hidden="true">·</span>
                            <span className="capitalize">{photo.privacy}</span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              {formatDate(photo.photo_date || photo.created_at)}
                            </span>
                            {authorBanned && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="px-2 py-0.5 rounded-full bg-red-50 border border-red-200 text-red-700 text-[10px] font-medium">
                                  Banned
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0 self-end sm:self-center">
                        {author && !isConfirming && authorBanned && !canModerateDirect && (
                          <button
                            type="button"
                            onClick={() => openReportUnbanModal(author)}
                            className="min-h-[40px] px-3 py-2 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Request Unban</span>
                          </button>
                        )}

                        {author &&
                          !isConfirming &&
                          author.username.trim().toLowerCase() !== 'subnocte' && (
                            <button
                              type="button"
                              onClick={() => openBanModal(author)}
                              className={`min-h-[40px] px-3 py-2 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                                authorBanned
                                  ? 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                                  : 'border-black/[0.1] text-[#0A0A0A] hover:bg-[#F5F5F7]'
                              }`}
                            >
                              <Ban className="w-3.5 h-3.5" />
                              <span>{authorBanned ? 'Banned' : 'Ban'}</span>
                            </button>
                          )}

                        {isConfirming && canModerateDirect ? (
                          <>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              disabled={isDeleting}
                              className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] text-xs font-medium text-[#0A0A0A]"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeletePost(photo)}
                              disabled={isDeleting}
                              className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-medium disabled:opacity-50"
                            >
                              {isDeleting ? 'Deleting...' : 'Confirm Delete'}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              if (canModerateDirect) {
                                setConfirmDeleteId(photo.id);
                              } else {
                                openReportDeleteModal(photo);
                              }
                            }}
                            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-red-200 text-red-600 hover:bg-red-50 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : loadingUsers && users.length === 0 ? (
            <div className="space-y-3 animate-pulse">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-20 rounded-2xl bg-[#F5F5F7]" />
              ))}
            </div>
          ) : filteredUsers.length === 0 ? (
            <div className="py-16 text-center rounded-3xl border border-black/[0.06] bg-[#FAFAFA]">
              <p className="text-xs text-[#737373]">
                {userFilter === 'banned'
                  ? 'No banned users.'
                  : userFilter === 'mod_banned'
                  ? 'No moderation-banned users.'
                  : 'No users found.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-black/[0.06] border border-black/[0.08] rounded-3xl bg-white overflow-hidden">
              {filteredUsers.map((user) => {
                const activeBan = isBanActive(user.banned_until);
                const permanentBan = isPermanentBan(user.banned_until);
                const activeModBan = isBanActive(user.mod_banned_until);
                const permanentModBan = isPermanentBan(user.mod_banned_until);
                const isTargetSubnocte = user.username.trim().toLowerCase() === 'subnocte';
                const busy = banBusyId === user.id || modBanBusyId === user.id;

                return (
                  <div
                    key={user.id}
                    className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="flex items-start sm:items-center gap-3.5 min-w-0">
                      {user.avatar_url ? (
                        <img
                          src={user.avatar_url}
                          alt={user.name}
                          referrerPolicy="no-referrer"
                          className="w-11 h-11 rounded-full object-cover border border-black/[0.08] shrink-0"
                        />
                      ) : (
                        <div className="w-11 h-11 rounded-full bg-[#0A0A0A] text-white text-xs font-medium flex items-center justify-center shrink-0">
                          {getInitials(user.name)}
                        </div>
                      )}

                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-medium text-[#0A0A0A] truncate">
                            {user.name}
                          </span>
                          <VerifiedBadge
                            username={user.username}
                            isVerified={user.is_verified}
                          />
                          <span className="text-xs text-[#737373]">
                            @{user.username}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#737373]">
                          {user.email && <span className="truncate">{user.email}</span>}
                          {user.email && <span aria-hidden="true">·</span>}
                          <span className="tabular-nums">
                            Joined {formatDate(user.created_at)}
                          </span>
                        </div>

                        {activeBan && user.banned_until && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-red-50 border border-red-200 text-red-700 text-[11px] font-medium">
                              <Clock className="w-3 h-3" />
                              <span>
                                {permanentBan
                                  ? 'Permanent ban'
                                  : `Banned until ${formatBanExpiry(user.banned_until)}`}
                              </span>
                            </span>
                            {user.ban_reason && (
                              <span className="text-[11px] text-[#737373] truncate max-w-md">
                                Reason: {user.ban_reason}
                              </span>
                            )}
                          </div>
                        )}

                        {activeModBan && user.mod_banned_until && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-medium">
                              <ShieldOff className="w-3 h-3" />
                              <span>
                                {permanentModBan
                                  ? 'Mod banned permanently'
                                  : `Mod banned until ${formatBanExpiry(user.mod_banned_until)}`}
                              </span>
                            </span>
                            {user.mod_ban_reason && (
                              <span className="text-[11px] text-[#737373] truncate max-w-md">
                                Reason: {user.mod_ban_reason}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0 self-end sm:self-center">
                      {isSubnocte && (
                        <button
                          type="button"
                          onClick={() => openConnectionsModal(user)}
                          className="min-h-[40px] px-3.5 py-2 rounded-xl border border-black/[0.1] bg-[#F5F5F7] hover:bg-black/[0.08] text-[#0A0A0A] text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
                        >
                          <Users className="w-3.5 h-3.5" />
                          <span>Connections</span>
                        </button>
                      )}

                      {activeBan && !isTargetSubnocte && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            canModerateDirect
                              ? handleUnbanUser(user)
                              : openReportUnbanModal(user)
                          }
                          className="min-h-[40px] px-3.5 py-2 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 text-xs font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            {busy
                              ? 'Updating...'
                              : canModerateDirect
                              ? 'Unban'
                              : 'Request Unban'}
                          </span>
                        </button>
                      )}

                      {!isTargetSubnocte && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => openBanModal(user)}
                          className="min-h-[40px] px-3.5 py-2 rounded-xl border border-red-200 text-red-600 hover:bg-red-50 text-xs font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                        >
                          <Ban className="w-3.5 h-3.5" />
                          <span>{activeBan && canModerateDirect ? 'Change Ban' : 'Ban'}</span>
                        </button>
                      )}

                      {isSubnocte && !isTargetSubnocte && activeModBan && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleUnbanMod(user)}
                          className="min-h-[40px] px-3.5 py-2 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 text-xs font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{modBanBusyId === user.id ? 'Updating...' : 'Unban Mod'}</span>
                        </button>
                      )}

                      {isSubnocte && !isTargetSubnocte && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => openModBanModal(user)}
                          className="min-h-[40px] px-3.5 py-2 rounded-xl border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 text-xs font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                        >
                          <ShieldOff className="w-3.5 h-3.5" />
                          <span>{activeModBan ? 'Change Mod Ban' : 'Mod Ban'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {banModalUser && (
        <ModalPortal>
          <div
            className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 animate-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={`Ban ${banModalUser.username}`}
            onClick={() => {
              if (!banBusyId) setBanModalUser(null);
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md bg-white border border-black/[0.08] rounded-3xl p-6 shadow-2xl space-y-5 animate-modal-pop"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold tracking-tight text-[#0A0A0A]">
                    Ban User
                  </h2>
                  <p className="text-xs text-[#737373] mt-0.5">
                    {banModalUser.name} · @{banModalUser.username}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setBanModalUser(null)}
                  disabled={Boolean(banBusyId)}
                  aria-label="Close ban modal"
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full hover:bg-[#F5F5F7] transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleApplyBan} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-[#0A0A0A] mb-2">
                    Ban Period
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {BAN_PRESET_OPTIONS.map((option) => {
                      const active = banPreset === option.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => setBanPreset(option.id)}
                          className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-medium border transition-colors ${
                            active
                              ? 'bg-[#0A0A0A] text-white border-[#0A0A0A]'
                              : 'bg-[#F5F5F7] text-[#0A0A0A] border-transparent hover:bg-black/[0.08]'
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {banPreset === 'custom' && (
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-xs font-medium text-[#0A0A0A] mb-1.5">
                        Duration
                      </label>
                      <input
                        type="number"
                        min={1}
                        step={1}
                        value={customValue}
                        onChange={(e) => setCustomValue(e.target.value)}
                        className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0A0A0A] outline-none text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#0A0A0A] mb-1.5">
                        Unit
                      </label>
                      <select
                        value={customUnit}
                        onChange={(e) => setCustomUnit(e.target.value as CustomUnit)}
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0A0A0A] outline-none text-sm"
                      >
                        <option value="hours">Hours</option>
                        <option value="days">Days</option>
                      </select>
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-[#0A0A0A] mb-1.5">
                    Reason (optional)
                  </label>
                  <input
                    type="text"
                    maxLength={280}
                    value={banReason}
                    onChange={(e) => setBanReason(e.target.value)}
                    placeholder="Violation of community rules..."
                    className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0A0A0A] outline-none text-base md:text-sm transition-colors"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                  {isBanActive(banModalUser.banned_until) && (
                    <button
                      type="button"
                      disabled={Boolean(banBusyId)}
                      onClick={() => handleUnbanUser(banModalUser)}
                      className="min-h-[42px] px-4 py-2 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 text-xs font-medium mr-auto transition-colors disabled:opacity-50"
                    >
                      Unban
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={Boolean(banBusyId)}
                    onClick={() => setBanModalUser(null)}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] text-xs font-medium text-[#0A0A0A] transition-colors"
                  >
                    Cancel
                  </button>

                  <button
                    type="submit"
                    disabled={Boolean(banBusyId)}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-medium transition-colors disabled:opacity-50"
                  >
                    {banBusyId === banModalUser.id ? 'Applying...' : 'Apply Ban'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </ModalPortal>
      )}

      {reportModal && (
        <ModalPortal>
          <div
            className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 animate-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Send moderation report to subnocte"
            onClick={() => {
              if (!reportSubmitting) setReportModal(null);
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md bg-white border border-black/[0.08] rounded-3xl p-6 shadow-2xl space-y-5 animate-modal-pop"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div
                    className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${
                      reportModal.type === 'unban_user'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-[#0A0A0A] text-white'
                    }`}
                  >
                    {reportModal.type === 'delete_post' ? (
                      <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                    ) : reportModal.type === 'unban_user' ? (
                      <CheckCircle2 className="w-4 h-4" strokeWidth={1.75} />
                    ) : (
                      <Ban className="w-4 h-4" strokeWidth={1.75} />
                    )}
                  </div>
                  <div>
                    <h2 className="text-base font-semibold tracking-tight text-[#0A0A0A]">
                      {reportModal.type === 'delete_post'
                        ? 'Request Post Deletion'
                        : reportModal.type === 'unban_user'
                        ? 'Request User Unban'
                        : 'Request User Ban'}
                    </h2>
                    <p className="text-xs text-[#737373]">
                      Send request to @subnocte, @w1nterxd &amp; @ggez
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={reportSubmitting}
                  onClick={() => setReportModal(null)}
                  aria-label="Close report modal"
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full hover:bg-[#F5F5F7] transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {reportModal.type === 'delete_post' ? (
                <div className="p-3 rounded-2xl bg-[#F5F5F7] border border-black/[0.06] flex items-center gap-3">
                  <ResilientImage
                    src={reportModal.photo.image_url}
                    alt={reportModal.photo.title}
                    containerClassName="w-14 h-14 rounded-xl border border-black/[0.08] shrink-0"
                    className="w-full h-full object-cover"
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#0A0A0A] truncate">
                      {reportModal.photo.title}
                    </p>
                    <p className="text-xs text-[#737373] truncate">
                      {reportModal.photo.profiles
                        ? `${reportModal.photo.profiles.name} · @${reportModal.photo.profiles.username}`
                        : 'Unknown user'}
                    </p>
                    <p className="text-[11px] text-[#737373] tabular-nums">
                      {formatDate(
                        reportModal.photo.photo_date ||
                          reportModal.photo.created_at
                      )}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="p-3 rounded-2xl bg-[#F5F5F7] border border-black/[0.06] flex items-center gap-3">
                  {reportModal.user.avatar_url ? (
                    <img
                      src={reportModal.user.avatar_url}
                      alt={reportModal.user.name}
                      referrerPolicy="no-referrer"
                      className="w-11 h-11 rounded-full object-cover border border-black/[0.08] shrink-0"
                    />
                  ) : (
                    <div className="w-11 h-11 rounded-full bg-[#0A0A0A] text-white text-xs font-medium flex items-center justify-center shrink-0">
                      {getInitials(reportModal.user.name)}
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-1">
                      <p className="text-sm font-medium text-[#0A0A0A] truncate">
                        {reportModal.user.name}
                      </p>
                      <VerifiedBadge
                        username={reportModal.user.username}
                        isVerified={reportModal.user.is_verified}
                      />
                    </div>
                    <p className="text-xs text-[#737373] truncate">
                      @{reportModal.user.username}
                    </p>
                  </div>
                </div>
              )}

              <form onSubmit={handleSubmitReport} className="space-y-4">
                {reportModal.type === 'ban_user' && (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-[#0A0A0A] mb-2">
                        Suggested Ban Period
                      </label>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {BAN_PRESET_OPTIONS.map((option) => {
                          const active = reportBanPreset === option.id;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              onClick={() => setReportBanPreset(option.id)}
                              className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                                active
                                  ? 'bg-[#0A0A0A] text-white border-[#0A0A0A]'
                                  : 'bg-[#F5F5F7] text-[#0A0A0A] border-transparent hover:bg-black/[0.08]'
                              }`}
                            >
                              {option.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {reportBanPreset === 'custom' && (
                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-xs font-medium text-[#0A0A0A] mb-1.5">
                            Duration
                          </label>
                          <input
                            type="number"
                            min={1}
                            step={1}
                            value={reportCustomValue}
                            onChange={(e) => setReportCustomValue(e.target.value)}
                            className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0A0A0A] outline-none text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[#0A0A0A] mb-1.5">
                            Unit
                          </label>
                          <select
                            value={reportCustomUnit}
                            onChange={(e) =>
                              setReportCustomUnit(e.target.value as CustomUnit)
                            }
                            className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0A0A0A] outline-none text-sm"
                          >
                            <option value="hours">Hours</option>
                            <option value="days">Days</option>
                          </select>
                        </div>
                      </div>
                    )}
                  </>
                )}

                <div>
                  <label className="block text-xs font-medium text-[#0A0A0A] mb-1.5">
                    {reportModal.type === 'delete_post'
                      ? 'Reason for deleting'
                      : reportModal.type === 'unban_user'
                      ? 'Reason for unbanning'
                      : 'Reason for banning'}
                  </label>
                  <textarea
                    rows={3}
                    maxLength={500}
                    required
                    value={reportReason}
                    onChange={(e) => setReportReason(e.target.value)}
                    placeholder={
                      reportModal.type === 'delete_post'
                        ? 'Explain why this post should be deleted...'
                        : reportModal.type === 'unban_user'
                        ? 'Explain why this user should be unbanned...'
                        : 'Explain why this user should be banned...'
                    }
                    autoFocus
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0A0A0A] outline-none text-base md:text-sm transition-colors resize-none"
                  />
                </div>

                {reportError && (
                  <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-700">
                    {reportError}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={reportSubmitting}
                    onClick={() => setReportModal(null)}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] text-xs font-medium text-[#0A0A0A] transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={reportSubmitting}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0A0A0A] hover:bg-black/85 text-white text-xs font-medium transition-colors disabled:opacity-50"
                  >
                    {reportSubmitting ? 'Sending...' : 'Send to @subnocte, @w1nterxd & @ggez'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </ModalPortal>
      )}

      {modBanModalUser && isSubnocte && (
        <ModalPortal>
          <div
            className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 animate-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={`Ban ${modBanModalUser.username} from moderating`}
            onClick={() => {
              if (!modBanBusyId) setModBanModalUser(null);
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md bg-white border border-black/[0.08] rounded-3xl p-6 shadow-2xl space-y-5 animate-modal-pop"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-amber-50 border border-amber-200 text-amber-800 flex items-center justify-center shrink-0">
                    <ShieldOff className="w-4 h-4" strokeWidth={1.75} />
                  </div>
                  <div>
                    <h2 className="text-lg font-semibold tracking-tight text-[#0A0A0A]">
                      Ban from Moderating
                    </h2>
                    <p className="text-xs text-[#737373] mt-0.5">
                      {modBanModalUser.name} · @{modBanModalUser.username}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setModBanModalUser(null)}
                  disabled={Boolean(modBanBusyId)}
                  aria-label="Close moderator ban modal"
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full hover:bg-[#F5F5F7] transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-3 rounded-2xl bg-[#F5F5F7] border border-black/[0.06] text-xs text-[#737373]">
                Suspends moderation panel and /admin access only. The user can still use StartOrigin normally.
              </div>

              <form onSubmit={handleApplyModBan} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-[#0A0A0A] mb-2">
                    Suspension Period
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {BAN_PRESET_OPTIONS.map((option) => {
                      const active = modBanPreset === option.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => setModBanPreset(option.id)}
                          className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-medium border transition-colors ${
                            active
                              ? 'bg-[#0A0A0A] text-white border-[#0A0A0A]'
                              : 'bg-[#F5F5F7] text-[#0A0A0A] border-transparent hover:bg-black/[0.08]'
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {modBanPreset === 'custom' && (
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-xs font-medium text-[#0A0A0A] mb-1.5">
                        Duration
                      </label>
                      <input
                        type="number"
                        min={1}
                        step={1}
                        value={modCustomValue}
                        onChange={(e) => setModCustomValue(e.target.value)}
                        className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0A0A0A] outline-none text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#0A0A0A] mb-1.5">
                        Unit
                      </label>
                      <select
                        value={modCustomUnit}
                        onChange={(e) => setModCustomUnit(e.target.value as CustomUnit)}
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0A0A0A] outline-none text-sm"
                      >
                        <option value="hours">Hours</option>
                        <option value="days">Days</option>
                      </select>
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-[#0A0A0A] mb-1.5">
                    Reason (optional)
                  </label>
                  <input
                    type="text"
                    maxLength={280}
                    value={modBanReason}
                    onChange={(e) => setModBanReason(e.target.value)}
                    placeholder="Reason for suspending moderation privileges..."
                    className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0A0A0A] outline-none text-base md:text-sm transition-colors"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                  {isBanActive(modBanModalUser.mod_banned_until) && (
                    <button
                      type="button"
                      disabled={Boolean(modBanBusyId)}
                      onClick={() => handleUnbanMod(modBanModalUser)}
                      className="min-h-[42px] px-4 py-2 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 text-xs font-medium mr-auto transition-colors disabled:opacity-50"
                    >
                      Unban Mod
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={Boolean(modBanBusyId)}
                    onClick={() => setModBanModalUser(null)}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] text-xs font-medium text-[#0A0A0A] transition-colors"
                  >
                    Cancel
                  </button>

                  <button
                    type="submit"
                    disabled={Boolean(modBanBusyId)}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0A0A0A] hover:bg-black/85 text-white text-xs font-medium transition-colors disabled:opacity-50"
                  >
                    {modBanBusyId === modBanModalUser.id
                      ? 'Saving...'
                      : 'Ban from Moderating'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </ModalPortal>
      )}

      {connectionsUser && isSubnocte && (
        <ModalPortal>
          <div
            className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 animate-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={`${connectionsUser.username} connections`}
            onClick={() => setConnectionsUser(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg bg-white border border-black/[0.08] rounded-3xl p-6 shadow-2xl space-y-5 animate-modal-pop max-h-[85vh] flex flex-col"
            >
              <div className="flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  {connectionsUser.avatar_url ? (
                    <img
                      src={connectionsUser.avatar_url}
                      alt={connectionsUser.name}
                      referrerPolicy="no-referrer"
                      className="w-10 h-10 rounded-full object-cover border border-black/[0.08] shrink-0"
                    />
                  ) : (
                    <div className="w-10 h-10 rounded-full bg-[#0A0A0A] text-white text-xs font-medium flex items-center justify-center shrink-0">
                      {getInitials(connectionsUser.name)}
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <h2 className="text-base font-semibold tracking-tight text-[#0A0A0A] truncate">
                        {connectionsUser.name}
                      </h2>
                      <VerifiedBadge
                        username={connectionsUser.username}
                        isVerified={connectionsUser.is_verified}
                      />
                    </div>
                    <p className="text-xs text-[#737373] truncate">
                      @{connectionsUser.username} · Connections
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setConnectionsUser(null)}
                  aria-label="Close connections modal"
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full hover:bg-[#F5F5F7] transition-colors shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="shrink-0">
                <SlidingTabs
                  value={connectionsTab}
                  onChange={setConnectionsTab}
                  fullWidth
                  items={[
                    {
                      id: 'followers',
                      label: `Followers (${connectionsData.followers.length})`,
                    },
                    {
                      id: 'following',
                      label: `Following (${connectionsData.following.length})`,
                    },
                    {
                      id: 'restricted',
                      label: `Restricted (${connectionsData.restricted.length})`,
                    },
                  ]}
                />
              </div>

              {connectionsError && (
                <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-700 shrink-0">
                  {connectionsError}
                </div>
              )}

              <div className="overflow-y-auto min-h-[180px] pr-1 -mr-1 flex-1">
                {connectionsLoading ? (
                  <div className="space-y-2.5 animate-pulse">
                    {[1, 2, 3, 4].map((i) => (
                      <div key={i} className="h-14 rounded-2xl bg-[#F5F5F7]" />
                    ))}
                  </div>
                ) : (
                  <div key={connectionsTab} className="animate-tab-panel">
                    {(() => {
                      const list =
                        connectionsTab === 'followers'
                          ? connectionsData.followers
                          : connectionsTab === 'following'
                          ? connectionsData.following
                          : connectionsData.restricted;

                      if (list.length === 0) {
                        return (
                          <div className="py-12 text-center rounded-2xl border border-black/[0.06] bg-[#FAFAFA]">
                            <p className="text-xs text-[#737373]">
                              {connectionsTab === 'followers'
                                ? 'No followers.'
                                : connectionsTab === 'following'
                                ? 'Not following anyone.'
                                : 'No restricted users.'}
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
                                    className="w-9 h-9 rounded-full object-cover border border-black/[0.08] shrink-0"
                                  />
                                ) : (
                                  <div className="w-9 h-9 rounded-full bg-[#0A0A0A] text-white text-[11px] font-medium flex items-center justify-center shrink-0">
                                    {getInitials(entry.name)}
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1">
                                    <span className="text-sm font-medium text-[#0A0A0A] truncate">
                                      {entry.name}
                                    </span>
                                    <VerifiedBadge
                                      username={entry.username}
                                      isVerified={entry.is_verified}
                                    />
                                  </div>
                                  <p className="text-xs text-[#737373] truncate">
                                    @{entry.username}
                                  </p>
                                </div>
                              </div>

                              <button
                                type="button"
                                onClick={() =>
                                  openConnectionsModal(entry, connectionsTab)
                                }
                                className="min-h-[34px] px-3 py-1.5 rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] text-xs font-medium text-[#0A0A0A] shrink-0 transition-colors"
                              >
                                Inspect
                              </button>
                            </div>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            </div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
};
