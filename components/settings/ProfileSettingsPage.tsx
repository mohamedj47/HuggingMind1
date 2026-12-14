import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  KeyRound,
  MapPin,
  Settings,
  Trash2,
  User,
} from 'lucide-react';
import { useAuth, USERNAME_REGEX } from '../../context/AuthContext';

interface ProfileSettingsPageProps {
  onNavigate: (path: string) => void;
}

const AVATAR_ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const COVER_ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
const COVER_MAX_BYTES = 4 * 1024 * 1024;

export const ProfileSettingsPage: React.FC<ProfileSettingsPageProps> = ({ onNavigate }) => {
  const {
    profile,
    user,
    updateProfile,
    uploadAvatar,
    removeAvatar,
    uploadCover,
    removeCover,
    checkUsernameAvailable,
  } = useAuth();

  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [location, setLocation] = useState('');
  const [bio, setBio] = useState('');
  const [website, setWebsite] = useState('');
  const [github, setGithub] = useState('');
  const [xHandle, setXHandle] = useState('');
  const [hfHandle, setHfHandle] = useState('');
  const [linkedin, setLinkedin] = useState('');

  const [usernameStatus, setUsernameStatus] = useState<
    'idle' | 'checking' | 'available' | 'taken' | 'invalid'
  >('idle');
  const [saving, setSaving] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!profile) return;
    setUsername(profile.username || '');
    setFullName(profile.full_name || '');
    setLocation(profile.location || '');
    setBio(profile.bio || '');
    setWebsite(profile.website || '');
    setGithub(profile.social_links?.github || '');
    setXHandle(profile.social_links?.x || '');
    setHfHandle(profile.social_links?.huggingface || '');
    setLinkedin(profile.social_links?.linkedin || '');
  }, [profile]);

  useEffect(() => {
    if (!profile || !user) return;
    const cleaned = username.trim().toLowerCase();
    if (!cleaned || cleaned === profile.username.toLowerCase()) {
      setUsernameStatus('idle');
      return;
    }
    if (!USERNAME_REGEX.test(cleaned)) {
      setUsernameStatus('invalid');
      return;
    }
    setUsernameStatus('checking');
    const timer = window.setTimeout(async () => {
      try {
        const available = await checkUsernameAvailable(cleaned, user.id);
        setUsernameStatus(available ? 'available' : 'taken');
      } catch {
        setUsernameStatus('idle');
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [username, profile, user, checkUsernameAvailable]);

  const handleAvatarSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setSavedMessage(null);

    if (!AVATAR_ALLOWED_TYPES.has(file.type)) {
      setError('Avatar must be a PNG, JPEG, WebP, or GIF image.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    if (file.size > AVATAR_MAX_BYTES) {
      setError('Avatar image must be 2 MB or smaller.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setUploadingAvatar(true);
    try {
      await uploadAvatar(file);
      setSavedMessage('Avatar uploaded and profile updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload avatar.');
    } finally {
      setUploadingAvatar(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRemoveAvatar = async () => {
    setError(null);
    setSavedMessage(null);
    setUploadingAvatar(true);
    try {
      await removeAvatar();
      setSavedMessage('Avatar removed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove avatar.');
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleCoverSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setSavedMessage(null);

    if (!COVER_ALLOWED_TYPES.has(file.type)) {
      setError('Cover image must be a PNG, JPEG, or WebP image.');
      if (coverInputRef.current) coverInputRef.current.value = '';
      return;
    }
    if (file.size > COVER_MAX_BYTES) {
      setError('Cover image must be 4 MB or smaller.');
      if (coverInputRef.current) coverInputRef.current.value = '';
      return;
    }

    setUploadingCover(true);
    try {
      await uploadCover(file);
      setSavedMessage('Cover image uploaded and profile updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload cover image.');
    } finally {
      setUploadingCover(false);
      if (coverInputRef.current) coverInputRef.current.value = '';
    }
  };

  const handleRemoveCover = async () => {
    setError(null);
    setSavedMessage(null);
    setUploadingCover(true);
    try {
      await removeCover();
      setSavedMessage('Cover image removed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove cover image.');
    } finally {
      setUploadingCover(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || usernameStatus === 'checking' || usernameStatus === 'taken' || usernameStatus === 'invalid') {
      return;
    }

    setError(null);
    setSavedMessage(null);

    const cleanUsername = username.trim().toLowerCase();
    if (!USERNAME_REGEX.test(cleanUsername)) {
      setError('Username must be 3–39 characters using lowercase letters, numbers, hyphens, or underscores.');
      return;
    }

    setSaving(true);
    try {
      await updateProfile({
        username: cleanUsername,
        full_name: fullName.trim() || null,
        location: location.trim() || null,
        bio: bio.trim() || null,
        website: website.trim() || null,
        social_links: {
          github: github.trim() || undefined,
          x: xHandle.trim() || undefined,
          huggingface: hfHandle.trim() || undefined,
          linkedin: linkedin.trim() || undefined,
        },
      });
      setSavedMessage('Profile changes saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save profile.');
    } finally {
      setSaving(false);
    }
  };

  const displayName = profile?.full_name || profile?.username || 'Member';
  const initials = displayName.slice(0, 2).toUpperCase();

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-gray-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Profile Settings</h1>
          <p className="mt-1 text-sm text-gray-600">
            Manage your public HuggingMind identity, cover banner, avatar, and links.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('/settings/profile')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gray-900 px-3.5 py-1.5 text-sm font-medium text-white"
          >
            <User className="h-4 w-4" />
            <span>Profile</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/settings/account')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3.5 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
          >
            <Settings className="h-4 w-4" />
            <span>Account</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/settings/tokens')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3.5 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
          >
            <KeyRound className="h-4 w-4" />
            <span>API Keys</span>
          </button>
          {profile?.username && (
            <button
              type="button"
              onClick={() => onNavigate(`/profile/${profile.username}`)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3.5 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
            >
              <span>Public Profile</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="mb-5 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {savedMessage && (
        <div className="mb-5 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
          <span>{savedMessage}</span>
        </div>
      )}

      <div className="space-y-8">
        {/* Cover Image Section */}
        <section className="rounded-xl border border-gray-200 bg-white p-6">
          <h2 className="text-base font-semibold text-gray-900">Profile Cover Banner</h2>
          <p className="mt-1 text-xs text-gray-600">
            Displayed at the top of your public profile (PNG, JPEG, or WebP up to 4 MB).
          </p>

          <div className="mt-4 overflow-hidden rounded-xl border border-gray-200 bg-gradient-to-r from-gray-900 via-slate-800 to-gray-900">
            {profile?.cover_url ? (
              <img
                src={profile.cover_url}
                alt="Profile cover preview"
                className="h-36 w-full object-cover sm:h-44"
              />
            ) : (
              <div className="flex h-32 items-center justify-center text-xs text-white/75 sm:h-36">
                <span>No custom cover uploaded (using default HuggingMind banner)</span>
              </div>
            )}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            <input
              ref={coverInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={handleCoverSelected}
              className="hidden"
              aria-label="Upload cover image"
            />
            <button
              type="button"
              disabled={uploadingCover}
              onClick={() => coverInputRef.current?.click()}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:opacity-50"
            >
              <ImageIcon className="h-4 w-4" />
              <span>{uploadingCover ? 'Uploading cover...' : 'Upload Cover Image'}</span>
            </button>

            {profile?.cover_url && (
              <button
                type="button"
                disabled={uploadingCover}
                onClick={handleRemoveCover}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3.5 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" />
                <span>Remove Cover</span>
              </button>
            )}
          </div>
        </section>

        {/* Avatar Section */}
        <section className="rounded-xl border border-gray-200 bg-white p-6">
          <h2 className="text-base font-semibold text-gray-900">Avatar</h2>
          <p className="mt-1 text-xs text-gray-600">
            Stored securely in Supabase Storage under your account folder (PNG, JPEG, WebP, or GIF up to 2 MB).
          </p>

          <div className="mt-4 flex flex-wrap items-center gap-4">
            {profile?.avatar_url ? (
              <img
                src={profile.avatar_url}
                alt={displayName}
                referrerPolicy="no-referrer"
                className="h-20 w-20 rounded-2xl border border-gray-200 object-cover"
              />
            ) : (
              <div className="flex h-20 w-20 items-center justify-center rounded-2xl border border-gray-200 bg-gray-900 text-xl font-bold text-amber-400">
                {initials}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={handleAvatarSelected}
                className="hidden"
                aria-label="Upload avatar image"
              />
              <button
                type="button"
                disabled={uploadingAvatar}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:opacity-50"
              >
                <Camera className="h-4 w-4" />
                <span>{uploadingAvatar ? 'Uploading...' : 'Upload New Avatar'}</span>
              </button>

              {profile?.avatar_url && (
                <button
                  type="button"
                  disabled={uploadingAvatar}
                  onClick={handleRemoveAvatar}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3.5 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  <Trash2 className="h-4 w-4" />
                  <span>Remove</span>
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Identity & Links Form */}
        <form onSubmit={handleSubmit} className="space-y-5 rounded-xl border border-gray-200 bg-white p-6">
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="profile-username" className="mb-1.5 block text-xs font-semibold text-gray-700">
                Username
              </label>
              <input
                id="profile-username"
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value.toLowerCase())}
                className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 font-mono text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              />
              <div className="mt-1 min-h-[16px] text-[11px]">
                {usernameStatus === 'checking' && <span className="text-gray-500">Checking availability...</span>}
                {usernameStatus === 'available' && (
                  <span className="text-emerald-700">Username is available</span>
                )}
                {usernameStatus === 'taken' && (
                  <span className="text-red-600">This username is already taken</span>
                )}
                {usernameStatus === 'invalid' && (
                  <span className="text-amber-700">3–39 lowercase letters, numbers, - or _</span>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="profile-fullname" className="mb-1.5 block text-xs font-semibold text-gray-700">
                Full Name
              </label>
              <input
                id="profile-fullname"
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Jane Doe"
                className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="profile-location" className="mb-1.5 block text-xs font-semibold text-gray-700">
                Location
              </label>
              <div className="relative">
                <MapPin className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-gray-400" />
                <input
                  id="profile-location"
                  type="text"
                  maxLength={120}
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Cairo, Egypt"
                  className="h-11 w-full rounded-lg border border-gray-300 bg-white pr-3 pl-9 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="profile-website" className="mb-1.5 block text-xs font-semibold text-gray-700">
                Website
              </label>
              <input
                id="profile-website"
                type="url"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                placeholder="https://example.com"
                className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="profile-bio" className="mb-1.5 block text-xs font-semibold text-gray-700">
              Bio
            </label>
            <textarea
              id="profile-bio"
              rows={3}
              maxLength={500}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="Tell the community what models, datasets, or AI research you focus on..."
              className="w-full rounded-lg border border-gray-300 bg-white p-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
            />
            <p className="mt-1 text-right text-[11px] text-gray-400 tabular-nums">
              {bio.length}/500
            </p>
          </div>

          <div className="border-t border-gray-200 pt-5">
            <h3 className="mb-3 text-sm font-semibold text-gray-900">Social Links</h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="social-github" className="mb-1 block text-xs font-medium text-gray-600">
                  GitHub handle or URL
                </label>
                <input
                  id="social-github"
                  type="text"
                  value={github}
                  onChange={(e) => setGithub(e.target.value)}
                  placeholder="username"
                  className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="social-x" className="mb-1 block text-xs font-medium text-gray-600">
                  X (Twitter) handle or URL
                </label>
                <input
                  id="social-x"
                  type="text"
                  value={xHandle}
                  onChange={(e) => setXHandle(e.target.value)}
                  placeholder="@username"
                  className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="social-hf" className="mb-1 block text-xs font-medium text-gray-600">
                  Hugging Face handle or URL
                </label>
                <input
                  id="social-hf"
                  type="text"
                  value={hfHandle}
                  onChange={(e) => setHfHandle(e.target.value)}
                  placeholder="username"
                  className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="social-linkedin" className="mb-1 block text-xs font-medium text-gray-600">
                  LinkedIn URL
                </label>
                <input
                  id="social-linkedin"
                  type="text"
                  value={linkedin}
                  onChange={(e) => setLinkedin(e.target.value)}
                  placeholder="https://linkedin.com/in/username"
                  className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end border-t border-gray-200 pt-5">
            <button
              type="submit"
              disabled={
                saving ||
                usernameStatus === 'checking' ||
                usernameStatus === 'taken' ||
                usernameStatus === 'invalid'
              }
              className="min-h-[42px] rounded-lg bg-gray-900 px-5 py-2 text-sm font-semibold text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? 'Saving changes...' : 'Save Profile'}
            </button>
          </div>
        </form>
      </div>
    </main>
  );
};
