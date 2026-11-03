// Hugeicons (free, stroke-rounded set): https://hugeicons.com
import {
  AlertCircleIcon,
  ChartIncreaseIcon,
  Download04Icon,
  Logout01Icon,
  NoteEditIcon,
  Plug01Icon,
  Settings02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

type IconProps = { size?: number; className?: string };

function Icon({ icon, size = 18, className }: IconProps & { icon: IconSvgElement }) {
  return (
    <HugeiconsIcon
      aria-hidden
      className={className}
      color="currentColor"
      icon={icon}
      size={size}
      strokeWidth={1.6}
    />
  );
}

export const IconPosts = (p: IconProps) => <Icon icon={NoteEditIcon} {...p} />;
export const IconTrends = (p: IconProps) => <Icon icon={ChartIncreaseIcon} {...p} />;
export const IconExports = (p: IconProps) => <Icon icon={Download04Icon} {...p} />;
export const IconConnection = (p: IconProps) => <Icon icon={Plug01Icon} {...p} />;
export const IconSettings = (p: IconProps) => <Icon icon={Settings02Icon} {...p} />;
export const IconSignOut = (p: IconProps) => <Icon icon={Logout01Icon} size={16} {...p} />;
export const IconAlert = (p: IconProps) => <Icon icon={AlertCircleIcon} size={16} {...p} />;
