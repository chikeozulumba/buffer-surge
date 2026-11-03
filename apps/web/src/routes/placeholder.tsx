import { card, tab, tabs } from "@pulse/ui";
import { Link } from "@tanstack/react-router";
import { EmptyState, PageHeader } from "@/components/ui";

export function PlaceholderPage({ title, description }: { title: string; description: string }) {
  return (
    <>
      <PageHeader title={title} />
      <div className={card()}>
        <EmptyState title="Not built yet">{description}</EmptyState>
      </div>
    </>
  );
}

// Settings and its sections: Account (/settings) and Buffer connection
// (/connect), as underline tabs.
export function SettingsPage({ description }: { description: string }) {
  return (
    <>
      <PageHeader title="Settings" />
      <nav aria-label="Settings" className={`${tabs} mb-5`}>
        <Link activeOptions={{ exact: true }} className={tab} to="/settings">
          Account
        </Link>
        <Link className={tab} to="/connect">
          Buffer connection
        </Link>
      </nav>
      <div className={card()}>
        <EmptyState title="Not built yet">{description}</EmptyState>
      </div>
    </>
  );
}
