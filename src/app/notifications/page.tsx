import { AppShell } from "@/components/AppShell";
import { NotificationPanel } from "@/components/NotificationPanel";

export default function Page() {
  return (
    <AppShell title="通知" backHref="/more">
      <NotificationPanel />
    </AppShell>
  );
}
