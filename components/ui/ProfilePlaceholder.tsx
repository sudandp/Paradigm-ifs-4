
import React, { useMemo, useState } from 'react';
import { useAuthStore } from '../../store/authStore';
import { Avatars } from './Avatars';
import { supabase } from '../../services/supabase';
import { getProxyUrl, getProxyUrlForPath, isPrivateStorageReference, useFileAccessTokenVersion } from '../../utils/fileUrl';
import { BlurhashImage } from './BlurhashImage';

interface ProfilePlaceholderProps {
    className?: string;
    photoUrl?: string | null;
    seed?: string;
    blurhash?: string | null;
}

const isDirectPhotoUrl = (value: string): boolean =>
    value.startsWith('http') ||
    value.startsWith('data:') ||
    value.startsWith('/') ||
    value.startsWith('./') ||
    value.startsWith('blob:');

/**
 * Resolve a stored profile photo value (full URL, proxy URL or bare storage path) to a
 * displayable URL. Synchronous so it can be used inside HTML strings (e.g. Leaflet markers).
 *
 * Bare paths default to the private `onboarding-documents` bucket (or `avatars/` when prefixed).
 * Private-bucket objects always resolve to the authorized `/api/view-file` proxy URL with a
 * file-access token, so the result must never be persisted.
 */
export const resolveProfilePhotoUrl = (photoUrl?: string | null): string | null => {
    if (!photoUrl || typeof photoUrl !== 'string') return null;
    // Full URLs, proxy URLs and "<private bucket>/<path>" references
    if (isDirectPhotoUrl(photoUrl) || isPrivateStorageReference(photoUrl)) return getProxyUrl(photoUrl) || null;
    if (photoUrl.startsWith('avatars/')) {
        return getProxyUrlForPath(photoUrl.replace('avatars/', ''), 'avatars') || null;
    }
    // Bare bucket-relative path → onboarding-documents (authorized proxy URL)
    return getProxyUrlForPath(photoUrl) || null;
};

export const ProfilePlaceholder: React.FC<ProfilePlaceholderProps> = ({ className, photoUrl, seed, blurhash }) => {
    const { user } = useAuthStore();
    const [imgError, setImgError] = useState(false);

    // Re-resolve when the file-access token rotates so proxied URLs stay authorized
    const fileTokenVersion = useFileAccessTokenVersion();

    // Synchronously resolve the photo (URLs and storage paths) to prevent loading flicker
    const initialResolvedPhoto = useMemo(
        () => resolveProfilePhotoUrl(photoUrl),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [photoUrl, fileTokenVersion]
    );

    const [resolvedPhoto, setResolvedPhoto] = useState<string | null>(initialResolvedPhoto);
    const [isLoading, setIsLoading] = useState(!initialResolvedPhoto);

    // Reset states and resolve asynchronously if needed when photoUrl or seed changes
    React.useEffect(() => {
        setImgError(false);
        
        // If we already resolved it synchronously, no need to trigger loading or async resolution
        if (photoUrl && initialResolvedPhoto) {
            setResolvedPhoto(initialResolvedPhoto);
            setIsLoading(false);
            return;
        }

        setIsLoading(true);
        let active = true;

        const resolve = async () => {
            if (photoUrl) {
                // Synchronous resolution failed (invalid path)
                if (active) {
                    setResolvedPhoto(null);
                    setIsLoading(false);
                }
                return;
            } else if (seed && seed.length === 36) { // standard UUID check
                // Try fetching user photo_url from Supabase database
                try {
                    const { data: dbUser, error } = await supabase
                        .from('users')
                        .select('photo_url')
                        .eq('id', seed)
                        .maybeSingle();

                    if (!error && dbUser?.photo_url) {
                        const finalUrl = resolveProfilePhotoUrl(dbUser.photo_url);
                        if (active) {
                            setResolvedPhoto(finalUrl);
                            return;
                        }
                    }
                } catch (err) {
                    console.warn('Failed to fetch user photo for seed:', seed, err);
                }
                
                // Fallback: Check if the seed is the current logged-in user and has Google photo
                try {
                    const { data: authData } = await supabase.auth.getUser();
                    if (authData?.user && authData.user.id === seed) {
                        const googlePhoto = authData.user.user_metadata?.avatar_url || authData.user.user_metadata?.picture;
                        if (googlePhoto) {
                            if (active) {
                                setResolvedPhoto(getProxyUrl(googlePhoto));
                                return;
                            }
                        }
                    }
                } catch (authErr) {
                    // Ignore
                }

                if (active) {
                    setResolvedPhoto(null);
                    setIsLoading(false);
                }
            } else {
                if (active) {
                    setResolvedPhoto(null);
                    setIsLoading(false);
                }
            }
        };

        resolve();
        return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [photoUrl, seed, initialResolvedPhoto, fileTokenVersion]);

    // Pre-load image to handle errors and loading state
    React.useEffect(() => {
        if (!resolvedPhoto) {
            setImgError(false);
            setIsLoading(false);
            return;
        }

        let cancelled = false;
        setImgError(false);
        const img = new Image();
        img.onload = () => {
            if (!cancelled) {
                setImgError(false);
                setIsLoading(false);
            }
        };
        img.onerror = () => {
            if (!cancelled) {
                setImgError(true);
                setIsLoading(false);
            }
        };
        img.src = resolvedPhoto;
        if (img.complete && img.naturalWidth > 0) {
            setImgError(false);
            setIsLoading(false);
        }
        return () => { cancelled = true; };
    }, [resolvedPhoto]);

    // Compute deterministic initials & color matching TeamMapView map pins
    const INITIALS_COLORS = ['#6366f1', '#f59e0b', '#3b82f6', '#ec4899', '#14b8a6', '#f97316', '#8b5cf6', '#06b6d4'];
    const isUuidSeed = Boolean(seed && seed.length === 36 && seed.includes('-'));
    const displayName = (!isUuidSeed && seed) ? seed.trim() : (seed === user?.id && user?.name ? user.name.trim() : '');
    const initials = displayName
        ? displayName.split(/\s+/).map(w => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase()
        : '';
    const bgColor = displayName
        ? INITIALS_COLORS[displayName.charCodeAt(0) % INITIALS_COLORS.length]
        : '#6366f1';

    const DefaultAvatar = Avatars[0];
    const InitialsFallback = initials ? (
        <div
            className="w-full h-full flex items-center justify-center text-white font-extrabold select-none tracking-wide"
            style={{ backgroundColor: bgColor, fontSize: 'clamp(0.75rem, 38%, 2.25rem)' }}
        >
            {initials}
        </div>
    ) : (
        <DefaultAvatar className="w-full h-full" />
    );

    if (resolvedPhoto && !imgError) {
        return (
            <BlurhashImage
                src={resolvedPhoto}
                blurhash={blurhash}
                seed={seed || resolvedPhoto}
                alt="Profile"
                className={`flex-shrink-0 rounded-inherit ${className || 'w-full h-full'}`}
                imgClassName="w-full h-full object-cover"
                fallbackIcon={InitialsFallback}
            />
        );
    }

    return (
        <div className={`relative overflow-hidden rounded-inherit ${className || 'w-full h-full'}`}>
            {InitialsFallback}
            {isLoading && (
                <BlurhashImage
                    blurhash={blurhash}
                    seed={seed || 'loading-avatar'}
                    className="absolute inset-0 w-full h-full opacity-60 pointer-events-none"
                />
            )}
        </div>
    );
};