/** What v2 wrote into every new server config for fields that v3 has no use for. Only other values are worth reporting. */
export const UNUSED_DEFAULTS: Readonly<Record<string, unknown>> = {
  ai_enabled: true, ai_temperature: 0.7, ai_max_tokens: 1000, ai_model: 'DiscordBot',
  anti_raid_enabled: true, anti_spam_enabled: true, max_warnings: 3, warning_action: 'mute', bad_words_enabled: true, invite_link_protection: true,
  mass_mention_protection: true, caps_protection: true, emoji_spam_protection: true, economy_enabled: true, currency_name: 'coins', payday_amount: 100, payday_cooldown: 3_600_000,
  weekly_amount: 500, monthly_amount: 2000, level_up_notification: true,
  mod_logs_enabled: true, message_logs_enabled: false, message_delete_logs: true, message_edit_logs: true, voice_logs_enabled: false, voice_join_logs: true, voice_leave_logs: true,
  voice_move_logs: true, member_logs_enabled: true, member_join_logs: true, member_leave_logs: true, member_update_logs: true, role_logs_enabled: true, role_create_logs: true,
  role_delete_logs: true, role_update_logs: true, channel_logs_enabled: true, channel_create_logs: true, channel_delete_logs: true, channel_update_logs: true,
  max_mentions: 5, max_duplicate_messages: 5, max_emojis: 10, max_attachments: 5, max_caps_ratio: 0.7, raid_threshold: 5, raid_timeframe: 10_000,
  alt_account_check: false, min_account_age_days: 7, suspicious_join_action: 'log', nsfw_enabled: false, music_enabled: true, games_enabled: true, suggestions_enabled: true,
  reports_enabled: true, counting_enabled: false, ticket_system_enabled: false, ticket_counter: 0, verification_enabled: false, verification_type: 'button', verification_timeout: 300_000,
  auto_backup_enabled: false, backup_interval: 86_400_000, total_messages: 0, total_commands: 0, total_joins: 0, total_leaves: 0, total_tickets: 0,
};

const REASONS: Readonly<Record<string, string>> = {
  ai_channel: 'v2 never answered there. Set it in the AI settings if you want AI replies to every message',
  log_channel: 'v2 never wrote to it. Pick a channel per log type in the log settings',
  announcements_channel: 'v3 asks for the channel with each announcement',
  report_channel: 'v2 never used it',
  counting_channel: 'v2 never used it',
  guild_join_channel: 'v3 has no notices about servers the bot joins',
  guild_leave_channel: 'v3 has no notices about servers the bot leaves',
};
export const unusedReason = (key: string): string => REASONS[key] ?? (key in UNUSED_DEFAULTS ? 'v2 stored it but never used it' : 'v3 has no such setting');
