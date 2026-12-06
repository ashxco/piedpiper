/**
 * TextGeneration - Effect service contract for AI-generated text.
 *
 * Generates branch names and thread titles.
 *
 * @module TextGeneration
 */
import { ServiceMap } from "effect";
import type { Effect } from "effect";
import type { BranchNamingOptions, ChatAttachment, ModelSelection } from "@piedpiper/contracts";

import type { TextGenerationError } from "@piedpiper/contracts";

/** Providers that support text generation (branch names, thread titles). */
export type TextGenerationProvider = "codex" | "claudeAgent";

export interface BranchNameGenerationInput {
  cwd: string;
  message: string;
  attachments?: ReadonlyArray<ChatAttachment> | undefined;
  /** The branch naming settings; they vary the prompt, and custom mode keeps the model's casing. */
  naming?: BranchNamingOptions | undefined;
  /** What model and provider to use for generation. */
  modelSelection: ModelSelection;
}

export interface BranchNameGenerationResult {
  branch: string;
}

export interface ThreadTitleGenerationInput {
  cwd: string;
  /** The first user message, or the thread context (see formatThreadTitleRegenerationContext) when regenerating. */
  message: string;
  attachments?: ReadonlyArray<ChatAttachment> | undefined;
  /** The current title; set to regenerate an existing thread's title from its conversation. */
  previousTitle?: string | undefined;
  /** The thread title instructions setting; added to the prompt as user preferences. */
  additionalInstructions?: string | undefined;
  /** Linked PR and issue subjects (see resolveThreadTitleLinkedContext); reference data only. */
  linkedContext?: string | undefined;
  /** The thread's project title, which the prompt tells the model to leave out. */
  projectTitle?: string | undefined;
  /** What model and provider to use for generation. */
  modelSelection: ModelSelection;
}

export interface ThreadTitleGenerationResult {
  title: string;
}

export interface TextGenerationService {
  generateBranchName(input: BranchNameGenerationInput): Promise<BranchNameGenerationResult>;
  generateThreadTitle(input: ThreadTitleGenerationInput): Promise<ThreadTitleGenerationResult>;
}

/**
 * TextGenerationShape - Service API for branch name and thread title generation.
 */
export interface TextGenerationShape {
  /**
   * Generate a concise branch name from a user message.
   */
  readonly generateBranchName: (
    input: BranchNameGenerationInput,
  ) => Effect.Effect<BranchNameGenerationResult, TextGenerationError>;

  /**
   * Generate a concise thread title from a user's first message.
   */
  readonly generateThreadTitle: (
    input: ThreadTitleGenerationInput,
  ) => Effect.Effect<ThreadTitleGenerationResult, TextGenerationError>;
}

/**
 * TextGeneration - Service tag for branch name and thread title generation.
 */
export class TextGeneration extends ServiceMap.Service<TextGeneration, TextGenerationShape>()(
  "piedpiper/git/Services/TextGeneration",
) {}
