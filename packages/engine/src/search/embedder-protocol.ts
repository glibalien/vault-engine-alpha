// src/search/embedder-protocol.ts

import type { EmbeddingDocumentContext } from './semantic-context.js';

/** The merge scorer the worker loads for `score-pairs` (#775). Here, not in `pair-scorer.ts`, so
 *  the Engine's own process can name it without loading the model runtime. */
export const PAIR_SCORER_MODEL = 'Xenova/bge-reranker-base';

/** Parent → child: embed a text string */
export interface EmbedRequest {
  type: 'embed';
  requestId: string;
  text: string;
  prefix: 'search_document' | 'search_query';
  /** Optional structured semantic context (cycle 5). Rendered + token-capped
   *  worker-side. Absent = legacy bare-text behavior (queries, fallbacks). */
  context?: EmbeddingDocumentContext;
}

/** Parent → child: score text pairs with the merge scorer (#775), loaded on first use. */
export interface ScorePairsRequest {
  type: 'score-pairs';
  requestId: string;
  pairs: Array<[string, string]>;
}

/** Parent → child: shut down gracefully */
export interface ShutdownRequest {
  type: 'shutdown';
}

export type WorkerRequest = EmbedRequest | ScorePairsRequest | ShutdownRequest;

/** Child → parent: model is loaded and ready */
export interface ReadyMessage {
  type: 'ready';
}

/** Child → parent: embedding result. Returns one vector per chunk. */
export interface EmbedResponse {
  type: 'embed-result';
  requestId: string;
  vectors: number[][]; // Float32 values serialized as JSON arrays, one per chunk
}

/** Child → parent: one score per pair, in order. */
export interface ScorePairsResponse {
  type: 'score-pairs-result';
  requestId: string;
  scores: number[];
}

/** Child → parent: an embed or score request failed. */
export interface EmbedError {
  type: 'embed-error';
  requestId: string;
  error: string;
}

export type WorkerMessage = ReadyMessage | EmbedResponse | ScorePairsResponse | EmbedError;
