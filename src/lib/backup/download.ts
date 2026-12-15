import { todayLocal } from "@/lib/format";

export function downloadJson(filename: string, json: string) {
  if (typeof window === "undefined") return;
  const blob = new Blob([json], { type: "application/json;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoke later: some mobile browsers start the download asynchronously.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function clock(now: Date) {
  return `${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
}

export function backupFilename(): string {
  return `記帳備份-${todayLocal()}.json`;
}

export function safetyBackupFilename(now: Date = new Date()): string {
  return `記帳備份-還原前自動-${todayLocal()}-${clock(now)}.json`;
}
