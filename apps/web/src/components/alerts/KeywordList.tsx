import {
  type Announcements,
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { KeywordOrigin } from "@surge/shared/alerts";
import { iconButton } from "@surge/ui";
import { cn } from "@/lib/utils";

export type KeywordItem = { keyword: string; origin: KeywordOrigin };

const ORIGIN: Record<KeywordOrigin, string> = {
  hashtag: "Hashtag",
  topic: "Text",
  phrase: "Text",
  user: "Added",
};

function Row({
  item,
  rank,
  total,
  onMove,
  onRemove,
}: {
  item: KeywordItem;
  rank: number;
  total: number;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.keyword });
  return (
    <li
      className={cn(
        "flex items-center gap-2 rounded-tile bg-fill px-2 py-1.5",
        isDragging && "relative z-10 bg-highlight shadow-[0_8px_24px_-8px_rgb(15_23_42/0.35)]",
      )}
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      <button
        aria-label={`Drag “${item.keyword}” to reorder`}
        className={cn(iconButton, "cursor-grab touch-none active:cursor-grabbing")}
        ref={setActivatorNodeRef}
        type="button"
        {...attributes}
        {...listeners}
      >
        <span aria-hidden className="text-ink-3 leading-none">
          ⋮⋮
        </span>
      </button>
      <span className="w-5 text-center font-bold text-pitch text-sm tabular-nums">{rank}</span>
      <span className="min-w-0 flex-1 truncate font-semibold text-sm">{item.keyword}</span>
      <span className="text-ink-3 text-xs">{ORIGIN[item.origin]}</span>
      <button
        aria-label={`Move “${item.keyword}” up`}
        className={iconButton}
        disabled={rank === 1}
        onClick={() => onMove(rank - 2)}
        type="button"
      >
        <span aria-hidden>↑</span>
      </button>
      <button
        aria-label={`Move “${item.keyword}” down`}
        className={iconButton}
        disabled={rank === total}
        onClick={() => onMove(rank)}
        type="button"
      >
        <span aria-hidden>↓</span>
      </button>
      <button
        aria-label={`Remove “${item.keyword}”`}
        className={iconButton}
        onClick={onRemove}
        type="button"
      >
        <span aria-hidden className="text-lg leading-none">
          ×
        </span>
      </button>
    </li>
  );
}

/**
 * The alert's keywords in rank order (1 counts most), sortable by drag
 * (pointer or keyboard: Space to pick up, arrows to move, Space to drop)
 * or by the up/down buttons.
 */
export function KeywordList({
  items,
  onChange,
}: {
  items: readonly KeywordItem[];
  onChange: (next: KeywordItem[]) => void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const position = (id: string | number) => items.findIndex((i) => i.keyword === id) + 1;
  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      `Picked up “${active.id}”, position ${position(active.id)} of ${items.length}.`,
    onDragOver: ({ active, over }) =>
      over ? `“${active.id}” is over position ${position(over.id)} of ${items.length}.` : undefined,
    onDragEnd: ({ active, over }) =>
      over
        ? `“${active.id}” moved to position ${position(over.id)} of ${items.length}.`
        : `“${active.id}” dropped.`,
    onDragCancel: ({ active }) => `Moving “${active.id}” cancelled.`,
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length) return;
    onChange(arrayMove([...items], from, to));
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    move(position(active.id) - 1, position(over.id) - 1);
  };
  if (!items.length) {
    return (
      <p className="rounded-tile bg-fill px-4 py-3 text-ink-3 text-sm">
        Pick keywords above or add your own. The first one counts most.
      </p>
    );
  }
  return (
    <DndContext
      accessibility={{ announcements }}
      collisionDetection={closestCenter}
      onDragEnd={onDragEnd}
      sensors={sensors}
    >
      <SortableContext items={items.map((i) => i.keyword)} strategy={verticalListSortingStrategy}>
        <ol aria-label="Your keywords, most important first" className="flex flex-col gap-1.5">
          {items.map((item, i) => (
            <Row
              item={item}
              key={item.keyword}
              onMove={(to) => move(i, to)}
              onRemove={() => onChange(items.filter((_, j) => j !== i))}
              rank={i + 1}
              total={items.length}
            />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}
