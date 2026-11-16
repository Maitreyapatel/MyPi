import { UserError } from '@mypi/shared';

type Body = Record<string, unknown>;
export function str(body: Body, key: string, max = 20_000): string {
  const value = body[key];
  if (typeof value !== 'string' || !value.trim())
    throw new UserError(`Missing "${key}".`, undefined, 'BAD_REQUEST');
  if (value.length > max) throw new UserError(`"${key}" is too long.`, undefined, 'BAD_REQUEST');
  return value;
}
export function optStr(body: Body, key: string, max = 20_000): string | undefined {
  return body[key] === undefined || body[key] === null || body[key] === ''
    ? undefined
    : str(body, key, max);
}
export function int(body: Body, key: string): number {
  const value = Number(body[key]);
  if (!Number.isInteger(value))
    throw new UserError(`"${key}" must be a whole number.`, undefined, 'BAD_REQUEST');
  return value;
}
export const bool = (body: Body, key: string) => body[key] === true;
export function strList(body: Body, key: string, max = 200): string[] {
  const value = body[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== 'string'))
    throw new UserError(`"${key}" must be a list of strings.`, undefined, 'BAD_REQUEST');
  return value as string[];
}
