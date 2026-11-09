import { card, tab, tabs } from "@surge/ui";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/ui";

// Settings and its sections: Account (/settings) and Integrations
// (/settings/integrations), as tabs.
export function SettingsPage({
  description,
  children,
}: {
  description: string;
  children?: ReactNode;
}) {
  return (
    <>
      <PageHeader title="Settings" />
      <nav aria-label="Settings" className={`${tabs} mb-5`}>
        <Link activeOptions={{ exact: true }} className={tab} to="/settings">
          Account
        </Link>
        <Link className={tab} to="/settings/integrations">
          Integrations
        </Link>
      </nav>
      <div className={card()}>
        <p className="text-ink-2">{description}</p>
      </div>
      {children}
    </>
  );
}
