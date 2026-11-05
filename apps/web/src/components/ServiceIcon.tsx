import {
  BlueskyIcon,
  Facebook01Icon,
  Globe02Icon,
  GoogleIcon,
  InstagramIcon,
  Linkedin01Icon,
  MastodonIcon,
  NewTwitterIcon,
  PinterestIcon,
  ThreadsIcon,
  TiktokIcon,
  YoutubeIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

const ICONS: Record<string, IconSvgElement> = {
  instagram: InstagramIcon,
  linkedin: Linkedin01Icon,
  facebook: Facebook01Icon,
  twitter: NewTwitterIcon,
  threads: ThreadsIcon,
  tiktok: TiktokIcon,
  youtube: YoutubeIcon,
  pinterest: PinterestIcon,
  mastodon: MastodonIcon,
  bluesky: BlueskyIcon,
  googlebusiness: GoogleIcon,
};

/** The platform's icon (Instagram, LinkedIn, …); a globe for anything else. */
export function ServiceIcon({ service, size = 12 }: { service: string; size?: number }) {
  return (
    <HugeiconsIcon
      aria-hidden
      color="currentColor"
      icon={ICONS[service] ?? Globe02Icon}
      size={size}
      strokeWidth={2}
    />
  );
}
