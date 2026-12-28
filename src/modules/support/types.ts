export const TICKET_TYPES = ['support', 'staff', 'bug', 'reports'] as const;
export type TicketType = (typeof TICKET_TYPES)[number];
/** opening -> open -> closed -> open | deleted. Only opening and open tickets hold a slot. */
export type TicketStatus = 'opening' | 'open' | 'closed' | 'deleted';

export const TYPE_NAMES: Readonly<Record<TicketType, string>> = {
  support: 'Support', staff: 'Staff application', bug: 'Bug report', reports: 'User report',
};
export const isTicketType = (value: unknown): value is TicketType => TICKET_TYPES.includes(value as TicketType);

export interface Answer { question: string; answer: string }

export interface Ticket {
  id: number;
  guild_id: string;
  number: number;
  type: TicketType;
  user_id: string;
  user_name: string;
  channel_id: string | null;
  status: TicketStatus;
  slot: number | null;
  claimed_by: string | null;
  /** JSON of Answer[]. */
  answers: string;
  opened_at: number;
  last_activity_at: number;
  closed_at: number | null;
  /** Null when the bot closed it. */
  closed_by: string | null;
  close_reason: string | null;
}

export function readAnswers(ticket: Pick<Ticket, 'answers'>): Answer[] {
  try {
    const data = JSON.parse(ticket.answers) as unknown;
    if (!Array.isArray(data)) return [];
    return data.filter((a): a is Answer => typeof a?.question === 'string' && typeof a?.answer === 'string');
  } catch { return []; }
}
