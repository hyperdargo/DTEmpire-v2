import { z } from 'zod';

const SNOWFLAKE = /^\d{17,20}$/;
/** An optional channel or role id. The dashboard may send "" for "none"; it is stored as null. */
export const optionalId = z.string().regex(/^(\d{17,20})?$/, 'is not a valid choice').nullable().default(null).transform((v) => v || null);
export const idList = (max: number) => z.array(z.string().regex(SNOWFLAKE, 'contains an invalid choice')).max(max, `can have at most ${max} entries`).default([]).transform((v) => [...new Set(v)]);
