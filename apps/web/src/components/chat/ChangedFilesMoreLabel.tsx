import { changedFilesMoreLabel } from "../../lib/checkpointFileTotals";

/** Shown under a capped changed-files tree. */
export function ChangedFilesMoreLabel({ hiddenFileCount }: { hiddenFileCount: number }) {
  if (hiddenFileCount <= 0) return null;
  return (
    <p className="mt-1 flex h-7 items-center px-2 text-sm text-muted-foreground sm:h-6 sm:text-xs">
      {changedFilesMoreLabel(hiddenFileCount)}
    </p>
  );
}
