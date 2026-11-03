import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";

export function PlaceholderPage({ title, description }: { title: string; description: string }) {
  return (
    <>
      <h1 className="mb-6 font-semibold text-2xl tracking-tight">{title}</h1>
      <Empty className="rounded-xl border border-dashed">
        <EmptyHeader>
          <EmptyTitle>Not built yet</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </>
  );
}
