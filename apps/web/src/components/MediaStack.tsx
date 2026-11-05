import { File01Icon, Image01Icon, Video01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { PostSummary } from "@surge/shared/posts";
import { useState } from "react";
import { cn } from "@/lib/utils";

const SIZE = 64;
const GAP = 8;
/** How far each tucked-behind tile peeks out of the collapsed stack. */
const PEEK = 6;

export function stackWidth(count: number, expanded: boolean): number {
  if (count <= 0) return 0;
  if (expanded) return count * SIZE + (count - 1) * GAP;
  return SIZE + (Math.min(count, 3) - 1) * PEEK;
}

function Tile({ item }: { item: PostSummary["media"][number] }) {
  if (item.thumbnail) {
    return (
      <img
        alt=""
        className="size-full rounded-tile object-cover"
        height={SIZE}
        loading="lazy"
        src={item.thumbnail}
        width={SIZE}
      />
    );
  }
  const icon =
    item.type === "video" ? Video01Icon : item.type === "image" ? Image01Icon : File01Icon;
  return (
    <span className="grid size-full place-items-center rounded-tile bg-fill text-ink-3">
      <HugeiconsIcon aria-hidden color="currentColor" icon={icon} size={20} />
    </span>
  );
}

/**
 * A post's attachments. One shows as a thumbnail; several stack with the
 * count on the top-right, and fan out to the right when clicked.
 */
export function MediaStack({ media, total }: { media: PostSummary["media"]; total: number }) {
  const [expanded, setExpanded] = useState(false);
  // A post's attachments are a fixed, ordered list: position is part of the key.
  const tiles = media.map((item, n) => ({ item, key: `${n}:${item.thumbnail ?? item.type}` }));
  const first = media[0];
  if (!first) return null;
  if (total <= 1) {
    return (
      <span className="block size-16">
        <Tile item={first} />
      </span>
    );
  }
  return (
    <button
      aria-expanded={expanded}
      aria-label={expanded ? `Hide ${total} media files` : `Show ${total} media files`}
      className="relative block h-16 rounded-tile transition-[width] duration-300 ease-out motion-reduce:transition-none"
      onClick={() => setExpanded((e) => !e)}
      style={{ width: stackWidth(media.length, expanded) }}
      type="button"
    >
      {tiles.map(({ item, key }, i) => (
        <span
          className={cn(
            "absolute top-0 left-0 size-16 rounded-tile shadow-[0_0_0_2px_var(--color-paper)] transition-[transform,opacity] duration-300 ease-out motion-reduce:transition-none",
            // Collapsed, only the first three show (the rest wait behind).
            !expanded && i > 2 && "opacity-0",
          )}
          key={key}
          style={{
            transform: `translateX(${expanded ? i * (SIZE + GAP) : Math.min(i, 2) * PEEK}px)`,
            transitionDelay: expanded ? `${i * 30}ms` : "0ms",
            zIndex: media.length - i,
          }}
        >
          <Tile item={item} />
        </span>
      ))}
      <span
        className={cn(
          "absolute -top-1.5 grid h-5 min-w-5 place-items-center rounded-full bg-pitch px-1.5 font-semibold text-[11px] text-on-pitch tabular-nums transition-opacity duration-200",
          expanded && "opacity-0",
        )}
        style={{ left: stackWidth(media.length, false) - 14, zIndex: media.length + 1 }}
      >
        {total}
      </span>
    </button>
  );
}
