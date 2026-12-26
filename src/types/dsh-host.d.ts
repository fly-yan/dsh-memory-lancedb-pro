/**
 * Minimal structural type definitions for the DeepSeek Harness (DSH) plugin host.
 *
 * Keeps dsh-memory-lancedb-pro at zero runtime DSH dependencies while giving
 * full compile-time safety across index.ts, lib/*.ts, and settings-bridge.ts.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'

export type Disposer = () => void

export interface DshLogger {
  info?(...args: unknown[]): void
  warn?(...args: unknown[]): void
  debug?(...args: unknown[]): void
  error?(...args: unknown[]): void
}

export interface DshMessagePart {
  type: string
  text?: string
  [key: string]: unknown
}

export interface DshMessage {
  id?: string
  role: 'user' | 'assistant' | 'system' | 'tool' | string
  content: string | DshMessagePart[]
  source?: {
    kind?: string
    form?: string
    [key: string]: unknown
  }
  [key: string]: unknown
}

export interface DshSession {
  id?: string | number
  deriveMessages?(): DshMessage[]
}

export interface DshAgent {
  id?: string | number
  session?: DshSession
}

export interface DshPreStepDecision {
  kind: 'enter' | string
  messages: DshMessage[]
  [key: string]: unknown
}

export interface DshPreStepPayload {
  agent?: DshAgent
  turn?: number
  signal?: AbortSignal
}

export interface DshTurnStoppingPayload {
  agent?: DshAgent
}

export interface DshAgentDisposedPayload {
  agent?: DshAgent
}

export interface DshSessionEvent {
  type: string
  data?: {
    summary?: string
    compactionId?: string
    [key: string]: unknown
  }
}

export interface DshToolDefinition<TArgs = Record<string, unknown>, TResult = unknown> {
  name: string
  description: string
  parameters: Record<string, unknown>
  returns?: Record<string, unknown>
  output?: Record<string, unknown>
  timeoutMs?: number
  execute(args: TArgs, context?: { agent?: DshAgent; signal?: AbortSignal }): Promise<TResult> | TResult
  render?(args: TArgs, value: TResult): DshMessagePart[]
}

export interface DshToolsService {
  register(definition: DshToolDefinition): Disposer | void
}

export interface DshCommandDefinition {
  name: string
  description?: string
  usage?: string
  input?: { hint?: string }
  recordInput?: boolean
  handler?(invocation?: any): Promise<any> | any
  execute?(
    rawInput: string,
    context?: { agent?: DshAgent; session?: DshSession },
  ): Promise<string | void> | string | void
}

export interface DshCommandsService {
  register(command: DshCommandDefinition): Disposer | void
}

export interface DshWebRoute {
  kind: 'exact' | 'prefix'
  path: string
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void
}

export interface DshWebServerService {
  register(route: DshWebRoute): Disposer | void
}

export interface DshConnectionService {
  admit?(req: IncomingMessage): { rejection?: number | null; peer?: unknown } | undefined
  requestRejection?(req: IncomingMessage): number | null | undefined
}

export interface DshProfileEntry {
  id?: string
  name?: string
  config?: Record<string, unknown>
  [key: string]: unknown
}

export interface DshConfigEditorService {
  edit(
    entry: DshProfileEntry,
    updater: (current: Record<string, unknown> | undefined) => Record<string, unknown>,
  ): Promise<void> | void
}

export interface DshCredentialsService {
  get?(name: string): Promise<string | undefined> | string | undefined
  resolve?(name: string): Promise<{ value?: string } | string | undefined> | { value?: string } | string | undefined
}

export interface DshModelSelection {
  provider: string
  model: string
}

export interface DshAgentDefaultModelService {
  currentSelection?(): DshModelSelection | undefined
}

export interface DshLlmStreamChunk {
  type?: string
  text?: string
  delta?: string
  [key: string]: unknown
}

export interface DshLlmService {
  stream(request: Record<string, unknown>): AsyncIterable<DshLlmStreamChunk>
}

export interface DshServiceMap {
  tools: DshToolsService
  commands: DshCommandsService
  webServer: DshWebServerService
  connection: DshConnectionService
  'connection.authentication': unknown
  configEditor: DshConfigEditorService
  credentials: DshCredentialsService
  llm: DshLlmService
  agentDefaultModel: DshAgentDefaultModelService
  workingDirectory: string | { current?: () => string; path?: string }
}

export interface DshEventMap {
  'agent/disposed': (payload: DshAgentDisposedPayload) => void
  'agent/turn-stopping': (payload: DshTurnStoppingPayload) => void
  'agent/pre-step': (
    payload: DshPreStepPayload,
    next: () => Promise<DshPreStepDecision | undefined>,
  ) => Promise<DshPreStepDecision | undefined>
  'session/event': (session: DshSession | undefined, event: DshSessionEvent | undefined) => void
}

export interface DshContext {
  logger?: DshLogger
  fiber?: {
    entry?: DshProfileEntry
  }
  tools: DshToolsService
  commands?: DshCommandsService
  webServer?: DshWebServerService
  connection?: DshConnectionService
  credentials?: DshCredentialsService
  llm?: DshLlmService
  workingDirectory?: DshServiceMap['workingDirectory']

  get?<K extends keyof DshServiceMap>(name: K): DshServiceMap[K] | undefined
  get?(name: string): unknown

  inject?(
    services: Array<keyof DshServiceMap | string>,
    callback: (sctx: DshContext) => void,
  ): Disposer | void

  effect?(register: () => Disposer | void, label?: string): void

  on<K extends keyof DshEventMap>(event: K, listener: DshEventMap[K]): Disposer | void
}
