// Hugeicons (free, stroke-rounded set): https://hugeicons.com
import {
  Alert02Icon,
  AlertCircleIcon,
  ArrowLeft01Icon,
  ChartIncreaseIcon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  Download04Icon,
  HelpCircleIcon,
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
export const IconWarning = (p: IconProps) => <Icon icon={Alert02Icon} size={18} {...p} />;
export const IconClock = (p: IconProps) => <Icon icon={Clock01Icon} size={16} {...p} />;
export const IconCheck = (p: IconProps) => <Icon icon={CheckmarkCircle02Icon} size={16} {...p} />;
export const IconTour = (p: IconProps) => <Icon icon={HelpCircleIcon} {...p} />;
export const IconBack = (p: IconProps) => <Icon icon={ArrowLeft01Icon} size={16} {...p} />;
