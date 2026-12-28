import {
  Activity,
  BadgeCheck,
  CheckCircle2,
  Link2,
  ListChecks,
  Music2,
  RefreshCcw,
  Settings,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type React from 'react';
import { useEffect, useState } from 'react';

import type { PlatformKey, QualityTier, TrackSummary } from '../api/types';
import type { RouteId } from '../app/routes';
import { inferTrackQualityTier, QUALITY_TIER_META } from '../utils/format';

export const routeIcons: Record<RouteId, typeof Activity> = {
  overview: Activity,
  review: ListChecks,
  connect: Link2,
  settings: Settings,
};

export const topStatusIcons = {
  local: CheckCircle2,
  shield: ShieldCheck,
  refresh: RefreshCcw,
  sparkles: Sparkles,
  verified: BadgeCheck,
};

const MUSIC_ASSET_BASE = `${import.meta.env.BASE_URL}assets/music`;

export function PlatformArtwork({
  platform,
  size = 'md',
}: {
  platform: PlatformKey;
  size?: 'sm' | 'md' | 'lg';
}) {
  return (
    <span className={`platform-art ${platform} ${size}`} aria-hidden="true">
      <img alt="" src={`${MUSIC_ASSET_BASE}/platform-${platform}.webp`} />
    </span>
  );
}

export function AlbumArtwork({
  title,
  src = '',
  size = 'md',
}: {
  title: string;
  src?: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);
  const showImage = Boolean(src && !failed);
  const initial = (title || '').trim().slice(0, 1).toUpperCase();
  return (
    <span className={`album-art size-${size}`} aria-hidden="true">
      {showImage ? (
        <img alt="" onError={() => setFailed(true)} referrerPolicy="no-referrer" src={src} />
      ) : initial ? (
        <span className="album-initial">{initial}</span>
      ) : (
        <Music2 size={size === 'sm' ? 14 : 18} />
      )}
    </span>
  );
}

export function StatusPill({
  children,
  tone = 'neutral',
}: {
  children: React.ReactNode;
  tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'accent' | 'purple' | 'gold' | 'indigo' | 'info';
}) {
  return <span className={`status-pill ${tone}`}>{children}</span>;
}

export function QualityBadge({
  tier,
  track,
  labelOverride,
}: {
  tier?: QualityTier;
  track?: TrackSummary | null;
  labelOverride?: string;
}) {
  const resolvedTier = tier || inferTrackQualityTier(track);
  const meta = QUALITY_TIER_META[resolvedTier] || QUALITY_TIER_META.unknown;
  return (
    <span
      className={`quality-badge tier-${resolvedTier}`}
      style={{
        color: meta.color,
        backgroundColor: meta.bg,
        borderColor: meta.border,
      }}
    >
      {labelOverride || meta.shortLabel}
    </span>
  );
}

export function EvidenceChip({
  children,
  tone = 'neutral',
}: {
  children: React.ReactNode;
  tone?: 'success' | 'warning' | 'danger' | 'neutral';
}) {
  return <span className={`evidence-chip ${tone}`}>{children}</span>;
}
