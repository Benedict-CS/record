import { AppShell } from "@/components/AppShell";
import { BackupPanel } from "@/components/BackupPanel";

export default function Page() {
  return (
    <AppShell title="備份" backHref="/more">
      <BackupPanel />
    </AppShell>
  );
}
