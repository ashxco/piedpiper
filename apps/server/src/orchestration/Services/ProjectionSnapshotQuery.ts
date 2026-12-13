/**
 * ProjectionSnapshotQuery - Read-model snapshot query service interface.
 *
 * Exposes the current orchestration projection snapshot for read-only API
 * access.
 *
 * @module ProjectionSnapshotQuery
 */
import type {
  OrchestrationProject,
  OrchestrationGetSnapshotInput,
  OrchestrationThreadHistories,
  OrchestrationReadModel,
  ProjectId,
  ThreadId,
} from "@piedpiper/contracts";
import { ServiceMap } from "effect";
import type { Option } from "effect";
import type { Effect } from "effect";

import type { ProjectionRepositoryError } from "../../persistence/Errors.ts";

export interface ProjectionSnapshotCounts {
  readonly projectCount: number;
  readonly threadCount: number;
}

/**
 * ProjectionSnapshotQueryShape - Service API for read-model snapshots.
 */
export interface ProjectionSnapshotQueryShape {
  /**
   * Read the latest orchestration projection snapshot.
   *
   * Rehydrates from projection tables and derives snapshot sequence from
   * projector cursor state.
   */
  readonly getSnapshot: (
    input?: OrchestrationGetSnapshotInput,
  ) => Effect.Effect<OrchestrationReadModel, ProjectionRepositoryError>;
  readonly getThreadMessages: (
    threadIds: readonly ThreadId[],
  ) => Effect.Effect<OrchestrationThreadHistories, ProjectionRepositoryError>;

  /**
   * Read aggregate projection counts without hydrating the full read model.
   */
  readonly getCounts: () => Effect.Effect<ProjectionSnapshotCounts, ProjectionRepositoryError>;

  /** Workspace roots for automatic pulls, excluding archived and deleted projects. */
  readonly listActiveWorkspaceRoots: () => Effect.Effect<
    readonly string[],
    ProjectionRepositoryError
  >;

  /**
   * Read the active project for an exact workspace root match.
   */
  readonly getActiveProjectByWorkspaceRoot: (
    workspaceRoot: string,
  ) => Effect.Effect<Option.Option<OrchestrationProject>, ProjectionRepositoryError>;

  /**
   * Read the earliest active thread for a project.
   */
  readonly getFirstActiveThreadIdByProjectId: (
    projectId: ProjectId,
  ) => Effect.Effect<Option.Option<ThreadId>, ProjectionRepositoryError>;

  /** Only the thread's folders, for a caller that must not load its checkpoint rows. */
  readonly getThreadWorkspaceContext: (
    threadId: ThreadId,
  ) => Effect.Effect<
    Option.Option<{ readonly workspaceRoot: string; readonly worktreePath: string | null }>,
    ProjectionRepositoryError
  >;
}

/**
 * ProjectionSnapshotQuery - Service tag for projection snapshot queries.
 */
export class ProjectionSnapshotQuery extends ServiceMap.Service<
  ProjectionSnapshotQuery,
  ProjectionSnapshotQueryShape
>()("piedpiper/orchestration/Services/ProjectionSnapshotQuery") {}
