export type NavTab = 'feed' | 'search' | 'add' | 'gallery' | 'notifications' | 'profile';

export type VisibilityLevel = 'public' | 'followers' | 'limited' | 'unlisted' | 'private';
export type PhotoPrivacy = VisibilityLevel;
export type CollectionPrivacy = VisibilityLevel;

export interface Profile {
  id: string;
  name: string;
  username: string;
  email: string;
  bio: string;
  avatar_url: string;
  is_verified?: boolean;
  banned_until?: string | null;
  ban_reason?: string | null;
  mod_banned_until?: string | null;
  mod_ban_reason?: string | null;
  created_at: string;
}

export interface Collection {
  id: string;
  user_id: string;
  name: string;
  privacy?: CollectionPrivacy;
  allowed_user_ids?: string[] | null;
  created_at: string;
  updated_at: string;
}

export interface Photo {
  id: string;
  user_id: string;
  collection_id: string | null;
  title: string;
  image_url: string;
  storage_path: string | null;
  privacy: PhotoPrivacy;
  allowed_user_ids?: string[] | null;
  tags: string[];
  photo_date: string;
  created_at: string;
}

export interface PhotoWithAuthor extends Photo {
  profiles?: Pick<Profile, 'id' | 'name' | 'username' | 'avatar_url' | 'is_verified'> | null;
  collections?: Pick<Collection, 'id' | 'name' | 'privacy' | 'allowed_user_ids'> | null;
  likes_count?: number;
  liked_by_me?: boolean;
}

export interface ActivityLog {
  id: string;
  user_id: string;
  actor_id: string | null;
  action_type: 'upload' | 'collection' | 'like' | 'subscribe' | 'save_collection' | 'save_photo' | 'achievement';
  target_id: string | null;
  description: string;
  is_public: boolean;
  created_at: string;
}

export type NotificationType = 'follow' | 'new_post' | 'like';

export interface AppNotification {
  id: string;
  recipient_id: string;
  actor_id: string;
  type: NotificationType;
  photo_id: string | null;
  is_read: boolean;
  created_at: string;
  actor?: Pick<Profile, 'id' | 'name' | 'username' | 'avatar_url' | 'is_verified'> | null;
  photo?: Pick<Photo, 'id' | 'title' | 'image_url'> | null;
}

export interface SavedPhotoItem {
  id: string;
  user_id: string;
  photo_id: string;
  created_at: string;
  photos?: PhotoWithAuthor | null;
}

export interface SavedCollectionItem {
  id: string;
  user_id: string;
  collection_id: string;
  created_at: string;
  collections?: (Collection & {
    profiles?: Pick<Profile, 'id' | 'name' | 'username' | 'avatar_url'> | null;
    preview_photos?: Photo[];
    photo_count?: number;
  }) | null;
}

export interface CinemaPhoto {
  id: string;
  title: string;
  image_url: string;
  subtitle?: string;
}

export type ModerationReportType = 'delete_post' | 'ban_user' | 'unban_user';
export type ModerationReportStatus = 'pending' | 'accepted' | 'declined';

export interface ModerationReportPhotoSnapshot {
  id: string;
  title: string;
  image_url: string;
  privacy?: PhotoPrivacy;
  photo_date?: string;
  created_at?: string;
}

export interface ModerationReport {
  id: string;
  report_type: ModerationReportType;
  status: ModerationReportStatus;
  reason: string;
  moderator_username: string;
  moderator_user_id: string | null;
  target_photo_id: string | null;
  target_user_id: string | null;
  photo_snapshot: ModerationReportPhotoSnapshot | null;
  ban_duration_hours: number | null;
  ban_permanent: boolean;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
  photo_restricted?: boolean;
  target_user?: Pick<
    Profile,
    | 'id'
    | 'name'
    | 'username'
    | 'email'
    | 'bio'
    | 'avatar_url'
    | 'is_verified'
    | 'banned_until'
    | 'ban_reason'
    | 'mod_banned_until'
    | 'mod_ban_reason'
    | 'created_at'
  > | null;
  target_photo?: PhotoWithAuthor | null;
}
