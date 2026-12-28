/** Shapes of the bot's HTTP API. */
export type FieldType = 'toggle' | 'text' | 'textarea' | 'number' | 'select' | 'channel' | 'category' | 'voice' | 'role' | 'channels' | 'roles' | 'list' | 'color';
export interface SettingField { key: string; label: string; type: FieldType; help?: string; options?: readonly { value: string; label: string }[]; min?: number; max?: number }
export type Values = Readonly<Record<string, unknown>>;
export interface Settings { id: string; title: string; description: string; fields: readonly SettingField[]; values: Values }
export interface Module { id: string; name: string; description: string; enabled: boolean; locked: boolean; settings: readonly Settings[] }
export interface Channel { id: string; name: string; kind: 'text' | 'voice' | 'category'; parentId: string | null }
export interface Role { id: string; name: string; color: string; assignable: boolean; privileged: boolean }
export interface Guild { id: string; name: string; iconUrl: string | null; memberCount: number; channels: readonly Channel[]; roles: readonly Role[]; modules: readonly Module[] }
export interface GuildSummary { id: string; name: string; iconUrl: string | null; installed: boolean }
export interface GuildList { guilds: readonly GuildSummary[]; inviteUrl: string }
export interface Me { user: { id: string; name: string; avatarUrl: string }; csrfToken: string }
export interface Case { number: number; type: string; userId: string; userName: string; moderatorId: string; moderatorName: string; reason: string; createdAt: number; active: boolean }
export interface AuditPage { entries: readonly AuditEntry[]; nextBefore: number | null }
export interface CasePage { cases: readonly Case[]; nextBefore: number | null }
export interface AuditEntry { id: number; userId: string; userName: string; action: string; detail: string; createdAt: number }
