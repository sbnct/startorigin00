import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Ban } from 'lucide-react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './lib/supabase';
import { CinemaPhoto, NavTab, Profile } from './types';
import { Navigation } from './components/Navigation';
import { FeedView } from './components/FeedView';
import { SearchView } from './components/SearchView';
import { AddView } from './components/AddView';
import { GalleryView } from './components/GalleryView';
import { NotificationsView } from './components/NotificationsView';
import { ProfileView } from './components/ProfileView';
import { PostPageView } from './components/PostPageView';
import { CollectionView } from './components/CollectionView';
import { CinemaModal } from './components/CinemaModal';
import { AuthView } from './components/AuthView';
import { OfflineIndicator } from './components/OfflineIndicator';
import { AdminView } from './components/AdminView';
import { SubnoctePanel } from './components/SubnoctePanel';
import { LandingView } from './components/LandingView';
import { syncAndNotifyAchievements } from './lib/achievements';
import { fetchUnreadNotificationsCount } from './lib/notifications';

function isTimestampActive(iso?: string | null): boolean {
  if (!iso) return false;
  const ts = new Date(iso).getTime();
  return Number.isFinite(ts) && ts > Date.now();
}

function isProfileBanned(profile: Profile | null): boolean {
  return isTimestampActive(profile?.banned_until);
}

function isPermanentBanDate(bannedUntil: string): boolean {
  const ts = new Date(bannedUntil).getTime();
  return Number.isFinite(ts) && ts > Date.now() + 50 * 365 * 24 * 3600_000;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown) {
    console.error('StartOrigin recovered from render error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-white text-[#0A0A0A] flex flex-col items-center justify-center px-4 text-center space-y-4">
          <h1 className="text-xl font-semibold tracking-tight">Something went wrong</h1>
          <p className="text-xs text-[#737373] max-w-xs">
            Please tap below to restore the view.
          </p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false })}
            className="min-h-[42px] px-5 py-2 rounded-xl bg-[#0A0A0A] text-white text-xs font-medium hover:bg-black/85 transition-colors"
          >
            Try Again
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

interface RouteEntry {
  tab: NavTab;
  postId?: string;
  collectionId?: string;
  profileUserId?: string;
}

interface CinemaState {
  items: CinemaPhoto[];
  index: number;
}

function isAdminPath(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.pathname.replace(/\/+$/, '') === '/admin';
}

function hasDeepLinkParam(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return Boolean(
    params.get('photo') || params.get('collection') || params.get('user')
  );
}

function getInitialRouteStack(): RouteEntry[] {
  if (typeof window === 'undefined') return [{ tab: 'add' }];
  const params = new URLSearchParams(window.location.search);
  const photoParam = params.get('photo');
  if (photoParam) {
    return [{ tab: 'feed' }, { tab: 'feed', postId: photoParam }];
  }
  const colParam = params.get('collection');
  if (colParam) {
    return [{ tab: 'feed' }, { tab: 'feed', collectionId: colParam }];
  }
  const userParam = params.get('user');
  if (userParam) {
    return [{ tab: 'feed' }, { tab: 'feed', profileUserId: userParam }];
  }
  return [{ tab: 'add' }];
}

function syncUrlForRoute(entry: RouteEntry) {
  if (typeof window === 'undefined' || isAdminPath()) return;
  const url = new URL(window.location.href);
  url.searchParams.delete('photo');
  url.searchParams.delete('collection');
  url.searchParams.delete('user');
  if (entry.postId) {
    url.searchParams.set('photo', entry.postId);
  } else if (entry.collectionId) {
    url.searchParams.set('collection', entry.collectionId);
  } else if (entry.profileUserId) {
    url.searchParams.set('user', entry.profileUserId);
  }
  window.history.replaceState({}, '', url.pathname + url.search);
}

function AppContent() {
  const [isAdminRoute, setIsAdminRoute] = useState<boolean>(isAdminPath);
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [browseAsGuest, setBrowseAsGuest] = useState<boolean>(hasDeepLinkParam);
  const [currentUserProfile, setCurrentUserProfile] = useState<Profile | null>(null);
  const [routeStack, setRouteStack] = useState<RouteEntry[]>(getInitialRouteStack);
  const [cinemaState, setCinemaState] = useState<CinemaState | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authInitialMode, setAuthInitialMode] = useState<'signin' | 'signup'>('signin');
  const [refreshKey, setRefreshKey] = useState(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);
  const [subnocteToken, setSubnocteToken] = useState<string | null>(null);
  const [profileCheckedUserId, setProfileCheckedUserId] = useState<string | null>(null);
  const [incomingReportSignal, setIncomingReportSignal] = useState(0);
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >(() =>
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'unsupported'
  );

  const prevUserIdRef = useRef<string | null>(null);
  const currentRoute = routeStack[routeStack.length - 1] || { tab: 'add' };

  useEffect(() => {
    const onPopState = () => {
      setIsAdminRoute(isAdminPath());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    syncUrlForRoute(currentRoute);
  }, [currentRoute]);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  const loadCurrentProfile = useCallback(async (activeSession: Session | null) => {
    if (!activeSession?.user) {
      setCurrentUserProfile(null);
      setProfileCheckedUserId(null);
      return;
    }

    try {
      const user = activeSession.user;
      const { data } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', user.id)
        .maybeSingle();

      if (data) {
        setCurrentUserProfile(data as Profile);
        return;
      }

      const meta = user.user_metadata || {};
      const fallbackUsername =
        (meta.username as string) ||
        `user_${user.id.replace(/-/g, '').slice(0, 8)}`;
      const fallbackName =
        (meta.name as string) || (user.email ? user.email.split('@')[0] : 'Creator');

      const { data: inserted } = await supabase
        .from('profiles')
        .upsert(
          {
            id: user.id,
            name: fallbackName,
            username: fallbackUsername,
            email: user.email || '',
          },
          { onConflict: 'id' }
        )
        .select()
        .maybeSingle();

      if (inserted) {
        setCurrentUserProfile(inserted as Profile);
      }
    } catch {
      // Non-fatal; keep session intact even if profile fetch momentarily fails
    } finally {
      setProfileCheckedUserId(activeSession.user.id);
    }
  }, []);

  useEffect(() => {
    supabase.auth
      .getSession()
      .then(({ data }) => {
        prevUserIdRef.current = data.session?.user?.id || null;
        setSession(data.session);
        loadCurrentProfile(data.session);
        setAuthReady(true);
      })
      .catch(() => {
        setAuthReady(true);
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      const nextUserId = nextSession?.user?.id || null;
      const wasSignedOut = !prevUserIdRef.current;
      prevUserIdRef.current = nextUserId;

      setSession(nextSession);
      if (nextUserId) {
        setAuthModalOpen(false);
        if (event === 'SIGNED_IN' && wasSignedOut && !hasDeepLinkParam()) {
          setRouteStack([{ tab: 'add' }]);
        }
      }
      loadCurrentProfile(nextSession);
      setAuthReady(true);
    });

    return () => subscription.unsubscribe();
  }, [loadCurrentProfile]);

  const refreshUnreadCount = useCallback(async (uid?: string | null) => {
    if (!uid) {
      setUnreadNotificationsCount(0);
      return;
    }
    const count = await fetchUnreadNotificationsCount(uid);
    setUnreadNotificationsCount(count);
  }, []);

  useEffect(() => {
    const uid = session?.user?.id;
    refreshUnreadCount(uid);
    if (!uid) return;

    const channel = supabase
      .channel(`notifications:${uid}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'notifications',
          filter: `recipient_id=eq.${uid}`,
        },
        () => {
          refreshUnreadCount(uid);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [session?.user?.id, refreshKey, refreshUnreadCount]);

  const effectiveUsername = (
    currentUserProfile?.username ||
    (typeof session?.user?.user_metadata?.username === 'string'
      ? session.user.user_metadata.username
      : '')
  )
    .trim()
    .toLowerCase();
  const isModBannedProfile = isTimestampActive(currentUserProfile?.mod_banned_until);
  const isPlatformBannedProfile = isProfileBanned(currentUserProfile);
  const isSubnocteUser = Boolean(session?.user && effectiveUsername === 'subnocte');
  const isLeadModUser = Boolean(
    session?.user && (effectiveUsername === 'w1nterxd' || effectiveUsername === 'ggez')
  );
  const isReviewerUser =
    isSubnocteUser ||
    (isLeadModUser &&
      Boolean(session?.user && profileCheckedUserId === session.user.id) &&
      !isModBannedProfile &&
      !isPlatformBannedProfile);

  useEffect(() => {
    if (!isReviewerUser) {
      setSubnocteToken(null);
    }
  }, [isReviewerUser]);

  useEffect(() => {
    if (!session?.user || !isLeadModUser) return;
    const onFocus = () => {
      void loadCurrentProfile(session);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [session, isLeadModUser, loadCurrentProfile]);

  const requestNotificationPermission = useCallback(async (): Promise<
    NotificationPermission | 'unsupported'
  > => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setNotificationPermission('unsupported');
      return 'unsupported';
    }
    try {
      const result = await Notification.requestPermission();
      setNotificationPermission(result);
      return result;
    } catch {
      const current = Notification.permission;
      setNotificationPermission(current);
      return current;
    }
  }, []);

  const sendReportPushNotification = useCallback(
    async (record: {
      id?: string;
      report_type?: string;
      moderator_username?: string;
      reason?: string;
    }) => {
      if (
        typeof window === 'undefined' ||
        !('Notification' in window) ||
        Notification.permission !== 'granted'
      ) {
        return;
      }

      const title =
        record.report_type === 'ban_user'
          ? 'New Ban Report'
          : record.report_type === 'unban_user'
          ? 'New Unban Request'
          : 'New Post Delete Report';
      const mod = record.moderator_username || 'moderator';
      const reasonSnippet = (record.reason || '').trim().slice(0, 140);
      const body = reasonSnippet
        ? `@${mod}: ${reasonSnippet}`
        : `@${mod} sent a moderation report for review.`;
      const tag = `mod-report-${record.id || Date.now()}`;

      try {
        if ('serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) {
            await reg.showNotification(title, {
              body,
              icon: '/pwa-192x192.png',
              badge: '/pwa-192x192.png',
              tag,
              data: { url: '/' },
            });
            return;
          }
        }
        new Notification(title, {
          body,
          icon: '/pwa-192x192.png',
          tag,
        });
      } catch {
        // Ignore browser notification delivery errors
      }
    },
    []
  );

  useEffect(() => {
    if (!isReviewerUser) return;

    if (typeof window !== 'undefined' && 'Notification' in window) {
      setNotificationPermission(Notification.permission);
      if (Notification.permission === 'default') {
        void requestNotificationPermission();
      }
    }

    const channel = supabase
      .channel('subnocte:moderation_reports')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'moderation_reports',
        },
        (payload) => {
          if (payload.eventType === 'INSERT') {
            const rec = (payload.new || {}) as {
              id?: string;
              status?: string;
              report_type?: string;
              moderator_username?: string;
              reason?: string;
            };
            if (!rec.status || rec.status === 'pending') {
              showToast(
                `New moderation report from @${rec.moderator_username || 'moderator'}`
              );
              void sendReportPushNotification(rec);
            }
          }
          setIncomingReportSignal((n) => n + 1);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [
    isReviewerUser,
    requestNotificationPermission,
    sendReportPushNotification,
    showToast,
  ]);

  useEffect(() => {
    if (!session?.user?.id || isReviewerUser) return;
    syncAndNotifyAchievements(session.user.id, currentUserProfile, showToast).catch(
      () => {}
    );
  }, [
    session?.user?.id,
    isReviewerUser,
    currentUserProfile?.username,
    currentUserProfile?.is_verified,
    refreshKey,
    showToast,
  ]);

  const openCinema = useCallback(
    (photo: CinemaPhoto, collectionItems?: CinemaPhoto[]) => {
      if (collectionItems && collectionItems.length > 0) {
        const idx = collectionItems.findIndex((it) => it.id === photo.id);
        setCinemaState({
          items: collectionItems,
          index: idx >= 0 ? idx : 0,
        });
      } else {
        setCinemaState({ items: [photo], index: 0 });
      }
    },
    []
  );

  const openAuth = useCallback((initialMode: 'signin' | 'signup' = 'signin') => {
    setAuthInitialMode(initialMode);
    setAuthModalOpen(true);
  }, []);

  const handleSelectTab = (tab: NavTab) => {
    setRouteStack([{ tab }]);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenPost = (photoId: string) => {
    setRouteStack((prev) => [...prev, { tab: currentRoute.tab, postId: photoId }]);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenCollection = (collectionId: string) => {
    setRouteStack((prev) => [
      ...prev,
      { tab: currentRoute.tab, collectionId },
    ]);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenProfile = (userId: string) => {
    if (session?.user?.id === userId) {
      setRouteStack([{ tab: 'profile' }]);
    } else {
      setRouteStack((prev) => [
        ...prev,
        { tab: currentRoute.tab, profileUserId: userId },
      ]);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenProfileByUsername = async (username: string) => {
    const clean = username.trim();
    if (!clean) return;
    const { data } = await supabase
      .from('profiles')
      .select('id')
      .ilike('username', clean)
      .maybeSingle();

    if (!data?.id) {
      showToast(`No user found with @${clean}`);
      return;
    }
    handleOpenProfile(data.id);
  };

  const handleBack = () => {
    setRouteStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSignOut = async () => {
    try {
      await supabase.auth.signOut();
    } catch {
      // Ensure local session clears cleanly even if signOut request fails
    } finally {
      setSession(null);
      setCurrentUserProfile(null);
      setProfileCheckedUserId(null);
      setSubnocteToken(null);
      setAuthModalOpen(false);
      setBrowseAsGuest(false);
      setRouteStack([{ tab: 'feed' }]);
      setRefreshKey((k) => k + 1);
    }
  };

  const handleExitAdmin = () => {
    window.history.pushState({}, '', '/');
    setIsAdminRoute(false);
    setRefreshKey((k) => k + 1);
  };

  const bumpRefresh = () => setRefreshKey((k) => k + 1);

  if (isAdminRoute) {
    return (
      <>
        <AdminView
          onExitAdmin={handleExitAdmin}
          onOpenCinema={openCinema}
          supabaseAccessToken={session?.access_token || null}
          currentUserUsername={effectiveUsername || currentUserProfile?.username || null}
        />
        <CinemaModal
          items={cinemaState?.items || []}
          initialIndex={cinemaState?.index || 0}
          onClose={() => setCinemaState(null)}
        />
        <OfflineIndicator />
      </>
    );
  }

  if (
    !authReady ||
    (session?.user && profileCheckedUserId !== session.user.id && !isSubnocteUser)
  ) {
    return <div className="min-h-screen bg-white" />;
  }

  if (
    session?.user &&
    !isSubnocteUser &&
    isPlatformBannedProfile &&
    currentUserProfile?.banned_until
  ) {
    const bannedUntil = currentUserProfile.banned_until;
    const permanent = isPermanentBanDate(bannedUntil);
    const formattedUntil = new Date(bannedUntil).toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });

    return (
      <div className="min-h-screen bg-white text-[#0A0A0A] flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-md bg-white border border-black/[0.08] rounded-3xl p-6 sm:p-8 shadow-sm text-center space-y-5">
          <div className="w-12 h-12 rounded-2xl bg-red-50 border border-red-200 text-red-600 flex items-center justify-center mx-auto">
            <Ban className="w-5 h-5" strokeWidth={1.75} />
          </div>

          <div className="space-y-1.5">
            <h1 className="text-xl font-semibold tracking-tight text-[#0A0A0A]">
              Account Suspended
            </h1>
            <p className="text-xs text-[#737373]">
              {permanent
                ? 'This account has been suspended permanently.'
                : `This account is suspended until ${formattedUntil}.`}
            </p>
          </div>

          {currentUserProfile.ban_reason && (
            <div className="p-3.5 rounded-2xl bg-[#F5F5F7] border border-black/[0.06] text-xs text-[#0A0A0A] text-left">
              <span className="font-medium">Reason: </span>
              <span>{currentUserProfile.ban_reason}</span>
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2 pt-1">
            <button
              type="button"
              onClick={() => loadCurrentProfile(session)}
              className="flex-1 min-h-[42px] px-4 py-2 rounded-xl bg-[#F5F5F7] hover:bg-black/[0.08] text-xs font-medium text-[#0A0A0A] transition-colors"
            >
              Refresh Status
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="flex-1 min-h-[42px] px-4 py-2 rounded-xl bg-[#0A0A0A] hover:bg-black/85 text-white text-xs font-medium transition-colors"
            >
              Sign Out
            </button>
          </div>
        </div>
        <OfflineIndicator />
      </div>
    );
  }

  if (isReviewerUser) {
    return (
      <>
        <SubnoctePanel
          subnocteToken={subnocteToken}
          onUnlocked={(nextToken) => setSubnocteToken(nextToken)}
          onLock={() => setSubnocteToken(null)}
          onSignOut={handleSignOut}
          onOpenAdmin={() => {
            window.history.pushState({}, '', '/admin');
            setIsAdminRoute(true);
          }}
          onOpenCinema={openCinema}
          supabaseAccessToken={session?.access_token || null}
          notificationPermission={notificationPermission}
          onRequestNotifications={requestNotificationPermission}
          incomingReportSignal={incomingReportSignal}
          isSubnocte={isSubnocteUser}
          actorUsername={effectiveUsername}
          onModerationBanned={() => {
            setSubnocteToken(null);
            void loadCurrentProfile(session);
          }}
        />
        <CinemaModal
          items={cinemaState?.items || []}
          initialIndex={cinemaState?.index || 0}
          onClose={() => setCinemaState(null)}
        />
        <OfflineIndicator />
        {toastMessage && (
          <div
            role="status"
            className="fixed bottom-6 right-4 sm:right-6 z-50 px-4 py-3 rounded-2xl bg-[#0A0A0A] text-white text-xs font-medium shadow-xl"
          >
            {toastMessage}
          </div>
        )}
      </>
    );
  }

  const showLanding =
    !session?.user &&
    !browseAsGuest &&
    !currentRoute.postId &&
    !currentRoute.collectionId &&
    !currentRoute.profileUserId;

  const handleAuthSuccess = () => {
    setAuthModalOpen(false);
    if (!hasDeepLinkParam()) {
      setRouteStack([{ tab: 'add' }]);
    }
    bumpRefresh();
  };

  if (showLanding) {
    return (
      <>
        <LandingView
          onGetStarted={() => openAuth('signup')}
          onSignIn={() => openAuth('signin')}
          onExploreFeed={() => {
            setBrowseAsGuest(true);
            handleSelectTab('feed');
          }}
        />
        {authModalOpen && (
          <AuthView
            initialMode={authInitialMode}
            onSuccess={handleAuthSuccess}
            onClose={() => setAuthModalOpen(false)}
          />
        )}
        <OfflineIndicator />
        {toastMessage && (
          <div
            role="status"
            className="fixed bottom-6 right-4 sm:right-6 z-50 px-4 py-3 rounded-2xl bg-[#0A0A0A] text-white text-xs font-medium shadow-xl"
          >
            {toastMessage}
          </div>
        )}
      </>
    );
  }

  const renderMainContent = () => {
    if (currentRoute.postId) {
      return (
        <PostPageView
          photoId={currentRoute.postId}
          currentUserId={session?.user?.id || null}
          onBack={handleBack}
          onOpenCinema={openCinema}
          onOpenPost={handleOpenPost}
          onOpenCollection={handleOpenCollection}
          onOpenProfile={handleOpenProfile}
          onOpenProfileByUsername={handleOpenProfileByUsername}
          onRequireAuth={() => openAuth('signin')}
          onShowToast={showToast}
        />
      );
    }

    if (currentRoute.collectionId) {
      return (
        <CollectionView
          collectionId={currentRoute.collectionId}
          currentUserId={session?.user?.id || null}
          onBack={handleBack}
          onOpenPost={handleOpenPost}
          onOpenCinema={openCinema}
          onOpenProfile={handleOpenProfile}
          onRequireAuth={() => openAuth('signin')}
          onShowToast={showToast}
        />
      );
    }

    if (currentRoute.profileUserId) {
      return (
        <ProfileView
          targetUserId={currentRoute.profileUserId}
          currentUserId={session?.user?.id || null}
          showBackButton={routeStack.length > 1}
          onBack={handleBack}
          onAuthSuccess={() => {
            setAuthModalOpen(false);
            bumpRefresh();
          }}
          onOpenCinema={openCinema}
          onOpenPost={handleOpenPost}
          onOpenCollection={handleOpenCollection}
          onOpenProfile={handleOpenProfile}
          onProfileUpdated={() => {
            loadCurrentProfile(session);
            bumpRefresh();
          }}
          onRequireAuth={() => openAuth('signin')}
          onSignOut={handleSignOut}
          onShowToast={showToast}
          refreshKey={refreshKey}
        />
      );
    }

    switch (currentRoute.tab) {
      case 'feed':
        return (
          <FeedView
            currentUserId={session?.user?.id || null}
            unreadNotificationsCount={unreadNotificationsCount}
            onMarkedNotificationsRead={() =>
              refreshUnreadCount(session?.user?.id)
            }
            onOpenCinema={openCinema}
            onOpenPost={handleOpenPost}
            onOpenProfile={handleOpenProfile}
            onOpenProfileByUsername={handleOpenProfileByUsername}
            onRequireAuth={() => openAuth('signin')}
            onShowToast={showToast}
            refreshKey={refreshKey}
          />
        );
      case 'search':
        return (
          <SearchView
            currentUserId={session?.user?.id || null}
            onOpenCinema={openCinema}
            onOpenPost={handleOpenPost}
            onOpenProfile={handleOpenProfile}
            onRequireAuth={() => openAuth('signin')}
          />
        );
      case 'add':
        return (
          <AddView
            currentUserId={session?.user?.id || null}
            onAuthSuccess={handleAuthSuccess}
            onNavigateGallery={() => handleSelectTab('gallery')}
            onDataChanged={bumpRefresh}
            onShowToast={showToast}
          />
        );
      case 'gallery':
        return (
          <GalleryView
            currentUserId={session?.user?.id || null}
            onAuthSuccess={handleAuthSuccess}
            onOpenCinema={openCinema}
            onOpenPost={handleOpenPost}
            onDataChanged={bumpRefresh}
            onShowToast={showToast}
            refreshKey={refreshKey}
          />
        );
      case 'notifications':
        return (
          <NotificationsView
            currentUserId={session?.user?.id || null}
            onAuthSuccess={handleAuthSuccess}
            onOpenProfile={handleOpenProfile}
            onOpenPost={handleOpenPost}
            onShowToast={showToast}
            onMarkedRead={() => refreshUnreadCount(session?.user?.id)}
            refreshKey={refreshKey}
          />
        );
      case 'profile':
        return (
          <ProfileView
            targetUserId={session?.user?.id || null}
            currentUserId={session?.user?.id || null}
            onAuthSuccess={handleAuthSuccess}
            onOpenCinema={openCinema}
            onOpenPost={handleOpenPost}
            onOpenCollection={handleOpenCollection}
            onOpenProfile={handleOpenProfile}
            onProfileUpdated={() => {
              loadCurrentProfile(session);
              bumpRefresh();
            }}
            onRequireAuth={() => openAuth('signin')}
            onSignOut={handleSignOut}
            onShowToast={showToast}
            refreshKey={refreshKey}
          />
        );
    }
  };

  const routeViewKey = `${currentRoute.tab}:${currentRoute.postId || ''}:${
    currentRoute.collectionId || ''
  }:${currentRoute.profileUserId || ''}`;

  return (
    <div className="min-h-screen bg-white text-[#0A0A0A] flex flex-col md:flex-row">
      <Navigation
        activeTab={currentRoute.tab}
        onSelectTab={handleSelectTab}
        onBrandClick={
          !session?.user
            ? () => {
                setBrowseAsGuest(false);
                setRouteStack([{ tab: 'feed' }]);
              }
            : undefined
        }
        currentUserProfile={currentUserProfile}
        isAuthenticated={Boolean(session?.user)}
        unreadNotificationsCount={unreadNotificationsCount}
        onOpenAuth={() => openAuth('signin')}
        onSignOut={handleSignOut}
      />

      <main className="flex-1 min-w-0 pb-24 md:pb-12">
        <div key={routeViewKey} className="animate-tab-panel">
          {renderMainContent()}
        </div>
      </main>

      <CinemaModal
        items={cinemaState?.items || []}
        initialIndex={cinemaState?.index || 0}
        onClose={() => setCinemaState(null)}
      />

      {authModalOpen && (
        <AuthView
          initialMode={authInitialMode}
          onSuccess={handleAuthSuccess}
          onClose={() => setAuthModalOpen(false)}
        />
      )}

      <OfflineIndicator />

      {toastMessage && (
        <div
          role="status"
          className="fixed bottom-20 md:bottom-6 right-4 sm:right-6 z-50 px-4 py-3 rounded-2xl bg-[#0A0A0A] text-white text-xs font-medium shadow-xl"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <AppContent />
    </AppErrorBoundary>
  );
}
