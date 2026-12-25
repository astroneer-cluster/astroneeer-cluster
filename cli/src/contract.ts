import { z } from 'zod'
import { messages } from './messages/index.js'

const server = z
  .string()
  .max(40)
  .regex(/^[a-z](?:[a-z0-9-]*[a-z0-9])?$/)
  .refine((s) => s !== 'servers')
export function serverId(id: string) {
  if (!server.safeParse(id).success) throw Error(messages.api.serverId)
  return id
}
export const identity = z.object({
  actor: z.string().regex(/^[a-zA-Z0-9._:@-]{1,128}$/),
  cluster_permissions: z.array(z.literal('servers:create')).max(1),
  servers: z.record(server, z.enum(['operate', 'view'])),
})
const str = z.string().nullable(),
  bool = z.boolean().nullable(),
  count = z.int().nonnegative().nullable()
export const reads = {
  players: z.array(z.object({ id: z.string(), name: z.string(), category: str })),
  saves: z.object({
    active_save_name: str,
    game_list: z.array(
      z.object({
        name: z.string(),
        date: z.string(),
        creative_mode: bool,
        glitchwalkers_save: bool,
        megatech_save: bool,
      }),
    ),
  }),
  status: z.object({
    server_id: server,
    server_name: str,
    build: str,
    average_fps: z.number().nullable(),
    last_saved_at: z.iso.datetime({ offset: true }).nullable().optional(),
    fps_history: z
      .object({
        window_seconds: z.literal(3600),
        sample_count: z.int().nonnegative().max(3600),
        min_fps: z.number().nonnegative().nullable(),
        average_fps: z.number().nonnegative().nullable(),
        recent: z
          .array(
            z.object({
              timestamp: z.iso.datetime({ offset: true }),
              fps: z.number().nonnegative(),
              online_players: z.int().positive(),
            }),
          )
          .max(12),
      })
      .optional(),
    local: z.object({
      state: z.enum(['starting', 'ready', 'degraded']),
      checked_at: str,
      udp_bound: z.boolean(),
      rcon_responded: z.boolean(),
      reason: str,
    }),
    external: z.object({ state: z.literal('unknown'), checked_at: z.null() }),
    access: z.object({ has_password: bool, whitelist_only: bool }).nullable(),
    world: z.object({ name: str, online_players: count, max_players: count, creative_mode: bool }).nullable(),
  }),
}
export const operationId = z
  .string()
  .regex(/^(api|checker|router)-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/)
const base = z.object({ server_id: server, operation_id: operationId })
export const operation = z.union([
  base
    .extend({
      action: z.enum(['start', 'stop']),
      state: z.enum(['queued', 'running', 'succeeded', 'failed', 'interrupted']),
      reason: str,
    })
    .refine((x) => x.operation_id.startsWith('router-')),
  base
    .extend({
      action: z.string().optional(),
      state: z.enum(['queued', 'dispatching', 'sent', 'succeeded', 'failed', 'unknown', 'cancelled']),
      reason: str.optional(),
      updated_at: z.string().optional(),
    })
    .refine((x) => x.operation_id.startsWith('checker-')),
  base
    .extend({
      state: z.enum(['pending', 'running', 'succeeded', 'failed']),
      stage: z.string().optional(),
      endpoint: z.object({ ipv4: z.ipv4(), port: z.int().min(1).max(65535) }).optional(),
      error: z.object({ code: z.string() }).optional(),
      external_join: z.string(),
    })
    .refine((x) => x.operation_id.startsWith('api-')),
])
export type Receipt = z.infer<typeof operation>
export function checked<T>(type: z.ZodType<T>, value: unknown): T {
  const result = type.safeParse(value)
  if (!result.success) throw Error(messages.api.response)
  return result.data
}
export const failed = (state: string) => ['failed', 'interrupted', 'cancelled', 'unknown'].includes(state)
const name = z
  .string()
  .regex(/^[\p{L}\p{N}_.-](?:[\p{L}\p{N}_. -]*[\p{L}\p{N}_.-])?$/u)
  .refine((s) => Buffer.byteLength(s) <= 128)
export const action = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('save_world'), name: name.optional() }),
  z.strictObject({
    type: z.literal('create_world'),
    name,
    mode: z.enum(['standard', 'megatech', 'glitchwalkers']),
  }),
  z.strictObject({ type: z.literal('load_world'), name }),
  z.strictObject({ type: z.literal('kick_player'), player_id: z.string().regex(/^[A-Za-z0-9-]{1,128}$/) }),
  z.strictObject({
    type: z.literal('set_player_category'),
    player_name: name,
    category: z.enum(['unlisted', 'whitelisted', 'blacklisted', 'admin', 'pending', 'owner']),
  }),
  z.strictObject({ type: z.literal('set_whitelist'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('shutdown_server') }),
])
