/**
 * Schema primitives the project's zod-compat shim does not provide
 * (SEC-07).
 *
 * IMPORTANT: this repo does NOT use the real `zod` package.
 * tsconfig maps `"zod"` to `src/lib/compat/zod.ts` — a small
 * self-contained shim with only `z.string/boolean/number/object/enum`
 * plus `.optional()` / `.refine()` / `.parse()` / `.safeParse()`.
 * There is no `.array()`, `.record()`, `.strict()`, `.passthrough()`,
 * `.default()`, `.trim()`, `.url()`, `.uuid()`, `.literal()`,
 * `.int()`, `.positive()`, `.nullable()`, or `.partial()`.
 *
 * The classes below subclass the shim's own `ZodType` (exported from
 * the same `"zod"` mapping), so they compose with `z.object()` shapes
 * exactly like built-in schemas. Anything the shim cannot express is
 * done here, in this module — the shim itself is NOT modified.
 *
 * Two behaviours callers must know:
 *  - Unknown keys are STRIPPED by the shim's ZodObject (the result
 *    only ever contains shape keys). There is no strict mode: a
 *    request with an unexpected field is accepted and the field is
 *    dropped — it can never reach a repository. (The earlier
 *    real-zod wording about `.strict()` admin schemas is therefore
 *    wrong for this codebase; the schemas below document stripping.)
 *  - `.optional()` in the shim also accepts `null` and `""` as
 *    "missing" (maps them to `undefined`). A field that is
 *    `.nullable().optional()` in real zod is just `.optional()` here.
 *  - There is no `.default()`: routes apply defaults with `??`
 *    after validation (see the call sites).
 *  - There is no `.trim()` / `.toLowerCase()`: routes normalise
 *    (trim/lowercase) after validation where the old code did.
 */

import { z, ZodError, ZodType, type SafeParseReturnType } from "zod";

/** Array of `item`, with optional length bounds. */
export class ZodArray<Item> extends ZodType<Item[], unknown> {
  constructor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private item: ZodType<Item, any>,
    private min?: number,
    private max?: number
  ) {
    super();
  }

  safeParse(
    data: unknown,
    path: (string | number)[] = []
  ): SafeParseReturnType<Item[]> {
    if (!Array.isArray(data)) {
      return {
        success: false,
        error: new ZodError([
          { path, message: "Expected array, received " + typeof data },
        ]),
      };
    }
    const issues: { path: (string | number)[]; message: string }[] = [];
    const out: Item[] = [];
    for (let i = 0; i < data.length; i++) {
      const result = this.item.safeParse(data[i], [...path, i]);
      if (!result.success) issues.push(...result.error.issues);
      else out.push(result.data);
    }
    if (this.min !== undefined && data.length < this.min) {
      issues.push({
        path,
        message: `Array must contain at least ${this.min} element(s)`,
      });
    }
    if (this.max !== undefined && data.length > this.max) {
      issues.push({
        path,
        message: `Array must contain at most ${this.max} element(s)`,
      });
    }
    if (issues.length > 0) {
      return { success: false, error: new ZodError(issues) };
    }
    return { success: true, data: out };
  }
}

export function zodArray<Item>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  item: ZodType<Item, any>,
  opts?: { min?: number; max?: number }
): ZodArray<Item> {
  return new ZodArray(item, opts?.min, opts?.max);
}

/**
 * Any non-array JSON object, passed through unchanged (keys are NOT
 * stripped). This is the `looseObjectSchema` gate and the
 * `custom_fields` / `config` / emit-`data` fields: the object shape
 * is open-ended, so the only honest schema is "an object".
 */
export class ZodRecord extends ZodType<Record<string, unknown>, unknown> {
  safeParse(
    data: unknown,
    path: (string | number)[] = []
  ): SafeParseReturnType<Record<string, unknown>> {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return {
        success: false,
        error: new ZodError([
          {
            path,
            message: "Expected object, received " + (Array.isArray(data) ? "array" : typeof data),
          },
        ]),
      };
    }
    return { success: true, data: data as Record<string, unknown> };
  }
}

export function zodRecord(): ZodRecord {
  return new ZodRecord();
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** String that must be a UUID (auth user / workspace ids are UUIDs). */
export function uuidString() {
  // The shim has no `.uuid()`; refine is the equivalent check.
  return z.string().refine((s) => UUID_RE.test(s), "must be a UUID");
}

/** String with a length cap that must contain non-whitespace text. */
export function nonEmptyString(max: number) {
  return z
    .string()
    .max(max)
    .refine((s) => s.trim().length > 0, "is required");
}

/** String that must parse as an http(s) URL. */
export function urlString(max = 2048) {
  return z
    .string()
    .max(max)
    .refine((s) => {
      try {
        const u = new URL(s);
        return u.protocol === "http:" || u.protocol === "https:";
      } catch {
        return false;
      }
    }, "must be a valid URL");
}

/** String that must match HH:MM (24-hour clock). */
export function hhmmString() {
  return z.string().refine(
    (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s),
    "must be HH:MM"
  );
}

/** Integer number within [min, max] (both ends optional). */
export function intNumber(min?: number, max?: number) {
  const bounds =
    min !== undefined && max !== undefined
      ? `must be an integer between ${min} and ${max}`
      : min !== undefined
        ? `must be an integer >= ${min}`
        : max !== undefined
          ? `must be an integer <= ${max}`
          : "must be an integer";
  return z.number().refine(
    (n) =>
      Number.isInteger(n) &&
      (min === undefined || n >= min) &&
      (max === undefined || n <= max),
    bounds
  );
}

/** Number that must be > 0. */
export function positiveNumber() {
  return z.number().refine((n) => n > 0, "must be positive");
}

/** Number that must be >= 0. */
export function nonNegativeNumber() {
  return z.number().refine((n) => n >= 0, "must be 0 or greater");
}
