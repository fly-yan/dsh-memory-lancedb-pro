export interface DshClientSlots {
  inject(slot: string, register: () => unknown): void
  register(meta: Record<string, unknown>, component: unknown): unknown
}

export interface DshClientContext {
  slots: DshClientSlots
}

export interface DshClientPlugin {
  inject: string[]
  apply(ctx: DshClientContext): void
}
