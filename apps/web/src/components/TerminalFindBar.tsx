import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { TERMINAL_FIND_HIGHLIGHT_LIMIT, type createTerminalViewport } from "./terminalViewport";
import { formatThreadFindCount } from "./chat/threadFind.logic";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

type Viewport = ReturnType<typeof createTerminalViewport>;

export function TerminalFindBar({
  inputRef,
  viewportRef,
  onClose,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  viewportRef: RefObject<Viewport | null>;
  onClose: () => void;
}) {
  const search = useRef<ReturnType<Viewport["startSearch"]> | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [{ resultIndex, resultCount }, setResults] = useState({ resultIndex: -1, resultCount: 0 });
  useLayoutEffect(() => {
    search.current = viewportRef.current?.startSearch(setResults);
    inputRef.current?.focus();
    return () => search.current?.dispose();
  }, [inputRef, viewportRef]);

  const step = (previous: boolean) => {
    search.current?.find(query, previous ? "previous" : "next");
    inputRef.current?.focus();
  };
  const empty = !query || resultCount === 0;
  const count =
    resultCount === TERMINAL_FIND_HIGHLIGHT_LIMIT
      ? `${resultCount}+`
      : formatThreadFindCount(resultIndex, resultCount);
  return (
    <div
      data-terminal-find=""
      role="search"
      aria-label="Find in terminal"
      className="absolute top-2 right-2 z-30 flex w-[min(22rem,calc(100%-1rem))] items-center gap-1 rounded-lg border border-border bg-popover p-1 shadow-md"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") onClose();
        else if (event.key === "Enter" && event.target === inputRef.current) step(event.shiftKey);
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <Input
        ref={inputRef}
        type="search"
        size="sm"
        unstyled
        nativeInput
        value={query}
        aria-label="Find in terminal"
        placeholder="Find in terminal"
        spellCheck={false}
        autoComplete="off"
        className="min-w-0 flex-1 text-sm text-foreground"
        onChange={(event) => {
          setQuery(event.target.value);
          search.current?.find(event.target.value, "incremental");
        }}
      />
      <span
        aria-live="polite"
        className="min-w-10 text-center text-xs text-muted-foreground tabular-nums"
      >
        {query ? count : ""}
      </span>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label="Previous match"
        disabled={empty}
        onClick={() => step(true)}
      >
        <ChevronUpIcon />
      </Button>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label="Next match"
        disabled={empty}
        onClick={() => step(false)}
      >
        <ChevronDownIcon />
      </Button>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label="Close find"
        onClick={onClose}
      >
        <XIcon />
      </Button>
    </div>
  );
}
